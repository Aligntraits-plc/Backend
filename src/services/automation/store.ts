import { db } from '../../config/db';

/*
  Automate with Claude (21 Dec 2026): where settings, runs and drafts live.

  Three small tables, created on first use so no migration is needed:
  - automation_settings: one JSON value per key ("automation" for the switches, "state" for
    bookkeeping such as which school was checked last).
  - automation_runs: one row per feature run, with the tokens, searches and dollars it used.
    Spend is counted from Claude's own usage figures, so it is exact.
  - automation_drafts: everything Claude prepares that changes what students see. A draft waits
    for review unless Auto approve is on for its feature; anything that went live can be undone
    for 30 days.
  Plus email_optouts, for the "Stop these emails" link in the parent weekly email.
*/

export const FEATURE_KEYS = [
  'dataCheck',
  'keyDates',
  'news',
  'digest',
  'unanswered',
  'scholarships',
  'allyChannels',
  'parentWeekly',
  'practiceCheck',
  'allyTeam',
  'allyReports',
] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

/** parts: the separate switches inside a feature (Ally on reports: report, careers, courses). */
export type FeatureSwitch = { on: boolean; auto: boolean; parts?: Record<string, boolean> };
export type AutomationSettings = {
  enabled: boolean;
  enabledBy: string | null;
  enabledAt: string | null;
  budgetUsd: number;
  creditAddedUsd: number;
  creditAddedAt: string | null;
  stoppedReason: 'credit' | 'budget' | 'key' | null;
  stoppedAt: string | null;
  features: Record<FeatureKey, FeatureSwitch>;
};

/* Course data changes what students see about chances and costs, so it starts with review on.
   Every feature starts switched on; nothing runs until Automate itself is switched on. */
export const DEFAULT_SETTINGS: AutomationSettings = {
  enabled: false,
  enabledBy: null,
  enabledAt: null,
  budgetUsd: 20,
  creditAddedUsd: 0,
  creditAddedAt: null,
  stoppedReason: null,
  stoppedAt: null,
  features: Object.fromEntries(FEATURE_KEYS.map((k) => [k, { on: k !== 'practiceCheck', auto: false }])) as Record<FeatureKey, FeatureSwitch>,
};

let ready: Promise<void> | null = null;
export const ensureAutomationTables = () => {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "automation_settings" (
        "key" TEXT NOT NULL,
        "value" JSONB NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "automation_settings_pkey" PRIMARY KEY ("key")
      )`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "automation_runs" (
        "id" TEXT NOT NULL,
        "feature" TEXT NOT NULL,
        "manual" BOOLEAN NOT NULL DEFAULT false,
        "mode" TEXT NOT NULL DEFAULT 'claude',
        "status" TEXT NOT NULL DEFAULT 'running',
        "items" INTEGER NOT NULL DEFAULT 0,
        "inputTokens" INTEGER NOT NULL DEFAULT 0,
        "outputTokens" INTEGER NOT NULL DEFAULT 0,
        "searches" INTEGER NOT NULL DEFAULT 0,
        "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
        "error" TEXT,
        "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "finishedAt" TIMESTAMP(3),
        CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
      )`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "automation_runs_started" ON "automation_runs" ("startedAt")`);
      await db.$executeRawUnsafe(`ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "note" TEXT`);
      await db.$executeRawUnsafe(`ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "answerSample" TEXT`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "automation_drafts" (
        "id" TEXT NOT NULL,
        "feature" TEXT NOT NULL,
        "title" TEXT NOT NULL,
        "detail" TEXT NOT NULL DEFAULT '',
        "payload" JSONB NOT NULL,
        "sourceUrl" TEXT,
        "sourceQuote" TEXT,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "applied" JSONB,
        "decidedBy" TEXT,
        "decidedByName" TEXT,
        "decidedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "automation_drafts_pkey" PRIMARY KEY ("id")
      )`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "automation_drafts_status" ON "automation_drafts" ("status", "createdAt")`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "email_optouts" (
        "email" TEXT NOT NULL,
        "list" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "email_optouts_pkey" PRIMARY KEY ("email", "list")
      )`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
};

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

async function readKey<T>(key: string): Promise<T | null> {
  await ensureAutomationTables();
  const rows = (await db.$queryRawUnsafe(`SELECT "value" FROM "automation_settings" WHERE "key" = $1`, key)) as { value: T }[];
  return rows[0]?.value ?? null;
}
async function writeKey(key: string, value: unknown) {
  await ensureAutomationTables();
  await db.$executeRawUnsafe(
    `INSERT INTO "automation_settings" ("key", "value", "updatedAt") VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
     ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = CURRENT_TIMESTAMP`,
    key,
    JSON.stringify(value),
  );
}

/** The switches, with any feature added later filled in from the defaults. */
export async function getSettings(): Promise<AutomationSettings> {
  const saved = (await readKey<Partial<AutomationSettings>>('automation')) || {};
  const features = { ...DEFAULT_SETTINGS.features };
  for (const k of FEATURE_KEYS) {
    const f = (saved.features as any)?.[k];
    if (f && typeof f.on === 'boolean') features[k] = { on: f.on, auto: !!f.auto, ...(f.parts && typeof f.parts === 'object' ? { parts: { ...f.parts } } : {}) };
  }
  return { ...DEFAULT_SETTINGS, ...saved, features };
}
export async function saveSettings(next: AutomationSettings) {
  await writeKey('automation', next);
}

/** Bookkeeping that features keep between runs. */
export async function getState(): Promise<Record<string, any>> {
  return (await readKey<Record<string, any>>('state')) || {};
}
export async function patchState(patch: Record<string, any>) {
  const s = await getState();
  await writeKey('state', { ...s, ...patch });
}

/* ----------------------------- Runs ----------------------------- */

export type Run = {
  id: string;
  feature: FeatureKey;
  inputTokens: number;
  outputTokens: number;
  searches: number;
  costUsd: number;
  items: number;
  mode: 'claude' | 'default';
  /** What Claude came back with, and why items were left out, for the run's note (22 Dec 2026). */
  found?: number;
  skips?: Record<string, number>;
  notes?: string[];
  /** The start of Claude's last answer, kept so an empty run can be checked. */
  sample?: string;
};

/** Counts something Claude returned that was not drafted, with the reason in plain words. */
export function skip(run: Run, reason: string) {
  run.skips = run.skips || {};
  run.skips[reason] = (run.skips[reason] || 0) + 1;
}
export function noteRun(run: Run, text: string) {
  run.notes = run.notes || [];
  if (!run.notes.includes(text)) run.notes.push(text);
}
/** One line for the admin and the server log: what was found, what was kept and why the rest was not. */
export function runNote(run: Run) {
  const parts: string[] = [];
  if (run.found !== undefined) parts.push(`Claude returned ${run.found} ${run.found === 1 ? 'item' : 'items'}, ${run.items} kept`);
  const skips = Object.entries(run.skips || {});
  if (skips.length) parts.push(`Left out: ${skips.map(([r, n]) => `${r} (${n})`).join(', ')}`);
  for (const n of run.notes || []) parts.push(n);
  return parts.join('. ').slice(0, 900) || null;
}

export async function startRun(feature: FeatureKey, manual: boolean, mode: 'claude' | 'default'): Promise<Run> {
  await ensureAutomationTables();
  const run: Run = { id: newId(), feature, inputTokens: 0, outputTokens: 0, searches: 0, costUsd: 0, items: 0, mode };
  await db.$executeRawUnsafe(
    `INSERT INTO "automation_runs" ("id", "feature", "manual", "mode") VALUES ($1, $2, $3, $4)`,
    run.id,
    feature,
    manual,
    mode,
  );
  return run;
}

export async function saveRunUsage(run: Run) {
  await db.$executeRawUnsafe(
    `UPDATE "automation_runs" SET "inputTokens" = $2, "outputTokens" = $3, "searches" = $4, "costUsd" = $5, "items" = $6 WHERE "id" = $1`,
    run.id,
    run.inputTokens,
    run.outputTokens,
    run.searches,
    run.costUsd,
    run.items,
  );
}

export async function finishRun(run: Run, status: 'done' | 'failed' | 'stopped', error?: string) {
  await db.$executeRawUnsafe(
    `UPDATE "automation_runs" SET "status" = $2, "error" = $3, "items" = $4, "inputTokens" = $5, "outputTokens" = $6,
       "searches" = $7, "costUsd" = $8, "note" = $9, "answerSample" = $10, "finishedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`,
    run.id,
    status,
    error ? error.slice(0, 500) : null,
    run.items,
    run.inputTokens,
    run.outputTokens,
    run.searches,
    run.costUsd,
    runNote(run),
    run.sample ? run.sample.slice(0, 4000) : null,
  );
}

/** The first moment of this month in Lagos (UTC+1, no daylight saving). */
export function monthStart(now = new Date()) {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000);
  return new Date(Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), 1) - 60 * 60 * 1000);
}
export function nextMonthStart(now = new Date()) {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000);
  return new Date(Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth() + 1, 1) - 60 * 60 * 1000);
}

export async function spendSince(from: Date | null): Promise<number> {
  await ensureAutomationTables();
  const rows = (await db.$queryRawUnsafe(
    `SELECT COALESCE(SUM("costUsd"), 0)::float AS "s" FROM "automation_runs" WHERE "startedAt" >= $1`,
    from || new Date(0),
  )) as { s: number }[];
  return Number(rows[0]?.s || 0);
}

/* ----------------------------- Drafts ----------------------------- */

export type DraftRow = {
  id: string;
  feature: FeatureKey;
  title: string;
  detail: string;
  payload: any;
  sourceUrl: string | null;
  sourceQuote: string | null;
  status: 'pending' | 'approved' | 'auto' | 'rejected' | 'undone' | 'failed';
  applied: any;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  createdAt: Date;
};

export async function createDraft(d: { feature: FeatureKey; title: string; detail?: string; payload: any; sourceUrl?: string | null; sourceQuote?: string | null }) {
  await ensureAutomationTables();
  const id = newId();
  await db.$executeRawUnsafe(
    `INSERT INTO "automation_drafts" ("id", "feature", "title", "detail", "payload", "sourceUrl", "sourceQuote")
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
    id,
    d.feature,
    d.title.slice(0, 300),
    (d.detail || '').slice(0, 2000),
    JSON.stringify(d.payload ?? {}),
    d.sourceUrl || null,
    d.sourceQuote ? d.sourceQuote.slice(0, 600) : null,
  );
  return id;
}

export async function getDraft(id: string): Promise<DraftRow | null> {
  await ensureAutomationTables();
  const rows = (await db.$queryRawUnsafe(`SELECT * FROM "automation_drafts" WHERE "id" = $1`, id)) as DraftRow[];
  return rows[0] || null;
}

export async function listDrafts(where: { status?: string[]; feature?: string; since?: Date }, limit = 200): Promise<DraftRow[]> {
  await ensureAutomationTables();
  const conds: string[] = [];
  const args: unknown[] = [];
  if (where.status?.length) {
    args.push(where.status);
    conds.push(`"status" = ANY($${args.length}::text[])`);
  }
  if (where.feature) {
    args.push(where.feature);
    conds.push(`"feature" = $${args.length}`);
  }
  if (where.since) {
    args.push(where.since);
    conds.push(`"createdAt" >= $${args.length}`);
  }
  const sql = `SELECT * FROM "automation_drafts" ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY "createdAt" DESC LIMIT ${Math.max(1, Math.min(500, limit))}`;
  return (await db.$queryRawUnsafe(sql, ...args)) as DraftRow[];
}

export async function updateDraft(id: string, patch: Partial<Pick<DraftRow, 'status' | 'applied' | 'payload' | 'title' | 'detail' | 'decidedBy' | 'decidedByName' | 'decidedAt'>>) {
  const sets: string[] = [];
  const args: unknown[] = [id];
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'payload' || k === 'applied') {
      args.push(v === null ? null : JSON.stringify(v));
      sets.push(`"${k}" = $${args.length}::jsonb`);
    } else {
      args.push(v);
      sets.push(`"${k}" = $${args.length}`);
    }
  }
  if (!sets.length) return;
  await db.$executeRawUnsafe(`UPDATE "automation_drafts" SET ${sets.join(', ')} WHERE "id" = $1`, ...args);
}

/** Drafts left waiting for 14 days are removed from the queue. */
export async function expireOldDrafts() {
  await ensureAutomationTables();
  await db.$executeRawUnsafe(
    `UPDATE "automation_drafts" SET "status" = 'rejected', "decidedByName" = 'Expired after 14 days', "decidedAt" = CURRENT_TIMESTAMP
     WHERE "status" = 'pending' AND (
       ("feature" <> 'dataCheck' AND "createdAt" < CURRENT_TIMESTAMP - INTERVAL '14 days')
       -- Data check drafts wait longer: a round finds many, and they are worth reviewing.
       OR ("feature" = 'dataCheck' AND "createdAt" < CURRENT_TIMESTAMP - INTERVAL '90 days'))`,
  );
}

/* ----------------------------- Email opt outs ----------------------------- */

export async function isOptedOut(email: string, list: string) {
  await ensureAutomationTables();
  const rows = (await db.$queryRawUnsafe(`SELECT 1 FROM "email_optouts" WHERE "email" = $1 AND "list" = $2`, email.toLowerCase(), list)) as unknown[];
  return rows.length > 0;
}
export async function optOut(email: string, list: string) {
  await ensureAutomationTables();
  await db.$executeRawUnsafe(
    `INSERT INTO "email_optouts" ("email", "list") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    email.toLowerCase(),
    list,
  );
}
