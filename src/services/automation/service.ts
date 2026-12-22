import cron from 'node-cron';
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { ensureAlly } from './ally';
import { AutomationStopped, hasApiKey, MODEL } from './claude';
import { FEATURES, featureOf } from './features';
import { checkSchoolsNow, dataCheckInfo } from './dataCheck';
import { allyReportsInfo } from './allyReports';
import {
  createDraft,
  DraftRow,
  ensureAutomationTables,
  expireOldDrafts,
  FEATURE_KEYS,
  FeatureKey,
  finishRun,
  getDraft,
  getSettings,
  listDrafts,
  monthStart,
  nextMonthStart,
  optOut,
  saveSettings,
  runNote,
  spendSince,
  startRun,
  updateDraft,
} from './store';
import { readUnsubscribeToken } from './features';

/*
  Automate with Claude: running features, the admin page and the review queue (21 Dec 2026).
  Routes: see routes/automationRoutes.ts. Every admin route is behind adminLoginRequired.
*/

type Admin = { id: string; firstname?: string | null; lastname?: string | null };
const adminName = (a: Admin | null) => (a ? `${a.firstname || ''} ${a.lastname ? `${a.lastname[0]}.` : ''}`.trim() || 'An admin' : 'Auto approve');

/* ----------------------------- Running ----------------------------- */

const running = new Set<FeatureKey>();

/** Checks the named universities now, as a data check run (after a new university is approved). */
export async function runSchoolsNow(schoolIds: string[]) {
  const s = await getSettings();
  if (!s.enabled) return;
  const run = await startRun('dataCheck', true, 'claude');
  try {
    await checkSchoolsNow(
      {
        run,
        mode: 'claude',
        manual: true,
        addDraft: async (d) => {
          const id = await createDraft(d);
          run.items++;
          return id;
        },
      },
      schoolIds,
    );
    await finishRun(run, 'done');
  } catch (e: any) {
    await finishRun(run, e instanceof AutomationStopped ? 'stopped' : 'failed', String(e?.message || e));
  }
}

/** Runs one feature now. Scheduled runs skip a switched off feature; "Run now" works when it is on or off. */
export async function runFeature(key: FeatureKey, manual = false): Promise<{ ran: boolean; reason?: string; runId?: string }> {
  const f = featureOf(key);
  if (!f) return { ran: false, reason: 'Unknown feature.' };
  const s = await getSettings();
  if (!manual && !s.features[key]?.on) return { ran: false, reason: 'Switched off.' };
  const mode = s.enabled ? 'claude' : 'default';
  if (mode === 'default' && !f.hasDefault) return { ran: false, reason: 'Automate is off, and this feature has no default mode.' };
  if (running.has(key)) return { ran: false, reason: 'Already running.' };
  running.add(key);
  const run = await startRun(key, manual, mode);
  try {
    await f.run({
      run,
      mode,
      manual,
      addDraft: async (d) => {
        const id = await createDraft(d);
        run.items++;
        const now = await getSettings();
        // Some drafts always need a person (data check requirements, cut-offs, new courses and universities).
        if (now.features[key]?.auto && !d.payload?.needsPerson) await approveDraft(id, null).catch((e) => console.error('Auto approve failed:', e));
        return id;
      },
    });
    await finishRun(run, 'done');
    // One line in the server log (Railway, Deploy logs) for every run, and the start of
    // Claude's answer when a run that asked Claude made nothing, so it can be checked.
    console.log(`[automate] ${key} done: ${run.items} kept, $${run.costUsd.toFixed(4)}. ${runNote(run) || ''}`);
    if (!run.items && run.sample && run.found === 0) console.log(`[automate] ${key} answer started: ${run.sample.slice(0, 600).replace(/\s+/g, ' ')}`);
  } catch (e: any) {
    if (e instanceof AutomationStopped) await finishRun(run, 'stopped', e.message);
    else {
      console.error(`Automate ${key} failed:`, e);
      await finishRun(run, 'failed', String(e?.message || e));
    }
  } finally {
    running.delete(key);
  }
  return { ran: true, runId: run.id };
}

let started = false;
export function startAutomationSchedule() {
  if (started || process.env.AUTOMATE_SCHEDULE === 'off') return;
  started = true;
  for (const f of FEATURES) {
    if (f.event || !f.cron) continue;
    cron.schedule(f.cron, () => {
      runFeature(f.key).catch((e) => console.error(`Automate ${f.key} failed to start:`, e));
    }, { timezone: 'Africa/Lagos' });
  }
  cron.schedule('0 2 * * *', () => {
    expireOldDrafts().catch(() => undefined);
  }, { timezone: 'Africa/Lagos' });
  ensureAutomationTables().then(() => ensureAlly()).catch((e) => console.error('Automate tables:', e));
}

/* ----------------------------- Review queue ----------------------------- */

export async function approveDraft(id: string, admin: Admin | null, edits?: Record<string, unknown>) {
  const d = await getDraft(id);
  if (!d) return fail(404, 'Draft not found.');
  if (d.status !== 'pending') return fail(409, 'This draft has already been decided.');
  const f = featureOf(d.feature);
  if (!f?.apply) return fail(400, 'This draft cannot be approved.');
  let payload = d.payload;
  if (edits && Object.keys(edits).length) {
    const allowed = f.editable || [];
    payload = { ...payload };
    for (const [k, v] of Object.entries(edits)) {
      if (!allowed.includes(k)) return fail(400, `You cannot change ${k} here.`);
      payload[k] = typeof v === 'string' ? v.trim() : v;
    }
  }
  // Claim it first so two admins (or auto approve) cannot apply it twice.
  const claimed = (await db.$executeRawUnsafe(
    `UPDATE "automation_drafts" SET "status" = 'applying' WHERE "id" = $1 AND "status" = 'pending'`,
    id,
  )) as number;
  if (!claimed) return fail(409, 'This draft has already been decided.');
  try {
    const applied = await f.apply({ ...d, payload }, admin?.id || null);
    await updateDraft(id, {
      status: admin ? 'approved' : 'auto',
      payload,
      applied,
      decidedBy: admin?.id || null,
      decidedByName: adminName(admin),
      decidedAt: new Date(),
    });
    return ok({ id, status: admin ? 'approved' : 'auto' }, admin ? 'Approved and live' : 'Auto approved');
  } catch (e: any) {
    await updateDraft(id, { status: 'pending' });
    return fail(400, String(e?.message || 'Could not apply this draft.'));
  }
}

export async function rejectDraft(id: string, admin: Admin) {
  const d = await getDraft(id);
  if (!d) return fail(404, 'Draft not found.');
  if (d.status !== 'pending') return fail(409, 'This draft has already been decided.');
  await updateDraft(id, { status: 'rejected', decidedBy: admin.id, decidedByName: adminName(admin), decidedAt: new Date() });
  return ok({ id, status: 'rejected' }, 'Rejected');
}

export async function undoDraft(id: string, admin: Admin) {
  const d = await getDraft(id);
  if (!d) return fail(404, 'Draft not found.');
  if (d.status !== 'approved' && d.status !== 'auto') return fail(409, 'Only live drafts can be undone.');
  if (d.decidedAt && Date.now() - new Date(d.decidedAt).getTime() > 30 * 86400000) return fail(409, 'Drafts can be undone for 30 days.');
  const f = featureOf(d.feature);
  try {
    await f?.undo?.(d);
  } catch (e: any) {
    return fail(409, String(e?.message || 'Could not undo this draft.'));
  }
  await updateDraft(id, { status: 'undone', decidedBy: admin.id, decidedByName: adminName(admin), decidedAt: new Date() });
  return ok({ id, status: 'undone' }, 'Undone');
}

const presentDraft = (d: DraftRow) => ({
  id: d.id,
  feature: d.feature,
  featureLabel: featureOf(d.feature)?.label || d.feature,
  editable: featureOf(d.feature)?.editable || [],
  title: d.title,
  detail: d.detail,
  payload: d.payload,
  sourceUrl: d.sourceUrl,
  sourceQuote: d.sourceQuote,
  status: d.status,
  decidedByName: d.decidedByName,
  decidedAt: d.decidedAt,
  createdAt: d.createdAt,
});

const DATA_KINDS = ['change', 'newCourse', 'newSchool', 'ranking'];
export async function adminDraftsService(query: { view?: unknown; feature?: unknown; kind?: unknown }) {
  await ensureAutomationTables();
  const view = query.view === 'auto' ? 'auto' : 'pending';
  const feature = typeof query.feature === 'string' && (FEATURE_KEYS as readonly string[]).includes(query.feature) ? query.feature : undefined;
  // Data check drafts can be filtered by kind (22 Dec 2026): course data, new courses, new universities, rankings.
  const kind = feature === 'dataCheck' && typeof query.kind === 'string' && DATA_KINDS.includes(query.kind) ? query.kind : undefined;
  let rows =
    view === 'auto'
      ? await listDrafts({ status: ['auto', 'approved', 'undone'], feature, since: new Date(Date.now() - 30 * 86400000) }, 500)
      : await listDrafts({ status: ['pending'], feature }, kind ? 3000 : 300);
  if (kind) rows = rows.filter((d) => ((d.payload as any)?.kind || 'change') === kind).slice(0, 300);
  // Counted in the database, so a busy data check round never hides drafts from the counts.
  const grouped = (await db.$queryRawUnsafe(
    `SELECT "feature", COALESCE("payload"->>'kind', 'change') AS "kind", COUNT(*)::int AS n FROM "automation_drafts" WHERE "status" = 'pending' GROUP BY 1, 2`,
  )) as { feature: string; kind: string; n: number }[];
  const counts: Record<string, number> = {};
  const kinds: Record<string, number> = {};
  for (const g of grouped) {
    counts[g.feature] = (counts[g.feature] || 0) + Number(g.n);
    if (g.feature === 'dataCheck') kinds[g.kind] = (kinds[g.kind] || 0) + Number(g.n);
  }
  const total = grouped.reduce((n, g) => n + Number(g.n), 0);
  const autoCount = (await listDrafts({ status: ['auto'], since: new Date(Date.now() - 30 * 86400000) }, 500)).length;
  return ok({ view, drafts: rows.map(presentDraft), counts, kinds, total, autoCount });
}

/* ----------------------------- The Automate page ----------------------------- */

export async function adminAutomationService() {
  await ensureAutomationTables();
  const s = await getSettings();
  const from = monthStart();
  const [spent, sinceCredit] = await Promise.all([spendSince(from), s.creditAddedAt ? spendSince(new Date(s.creditAddedAt)) : Promise.resolve(0)]);
  const runs = (await db.$queryRawUnsafe(
    `SELECT "feature", COUNT(*)::int AS "runs", COALESCE(SUM("costUsd"),0)::float AS "cost", COALESCE(SUM("items"),0)::int AS "items", MAX("startedAt") AS "last"
     FROM "automation_runs" WHERE "startedAt" >= $1 GROUP BY "feature"`,
    from,
  )) as { feature: string; runs: number; cost: number; items: number; last: Date }[];
  const lastRuns = (await db.$queryRawUnsafe(
    `SELECT DISTINCT ON ("feature") "feature", "status", "error", "startedAt", "mode", "items", "note" FROM "automation_runs" ORDER BY "feature", "startedAt" DESC`,
  )) as { feature: string; status: string; error: string | null; startedAt: Date; mode: string; items: number; note: string | null }[];
  const monthDrafts = await listDrafts({ since: from }, 500);
  const pending = await listDrafts({ status: ['pending'] }, 500);
  const waitingCount = Number(((await db.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "automation_drafts" WHERE "status" = 'pending'`)) as { n: number }[])[0]?.n || 0);
  const approved = monthDrafts.filter((d) => d.status === 'approved' || d.status === 'auto').length;
  const rejected = monthDrafts.filter((d) => d.status === 'rejected').length;
  const oldest = pending.reduce<Date | null>((o, d) => (!o || d.createdAt < o ? d.createdAt : o), null);
  const totalRuns = runs.filter((r) => r.feature !== 'allyReports').reduce((n, r) => n + r.runs, 0);
  const [roundInfo, reportsInfo] = await Promise.all([dataCheckInfo().catch(() => null), allyReportsInfo(from).catch(() => null)]);
  const parentEmails = runs.find((r) => r.feature === 'parentWeekly')?.items || 0;

  return ok({
    settings: s,
    hasKey: hasApiKey(),
    model: MODEL,
    credit: {
      spentThisMonth: spent,
      budget: s.budgetUsd,
      creditLeft: s.creditAddedAt ? Math.max(0, s.creditAddedUsd - sinceCredit) : null,
      creditAddedUsd: s.creditAddedUsd,
      creditAddedAt: s.creditAddedAt,
      resetsOn: nextMonthStart(),
    },
    analytics: {
      runs: totalRuns,
      drafts: monthDrafts.length,
      approved,
      rejected,
      waiting: waitingCount,
      oldestWaiting: oldest,
      parentEmails,
      approvalRate: approved + rejected ? approved / (approved + rejected) : null,
      costPerDraft: monthDrafts.length ? spent / monthDrafts.length : null,
    },
    features: FEATURES.map((f) => {
      const r = runs.find((x) => x.feature === f.key);
      const last = lastRuns.find((x) => x.feature === f.key);
      const made = monthDrafts.filter((d) => d.feature === f.key);
      return {
        key: f.key,
        label: f.label,
        cron: f.cron,
        when: f.when,
        what: f.what,
        whenOff: f.whenOff,
        drafts: f.drafts,
        event: !!f.event,
        hasDefault: f.hasDefault,
        on: s.features[f.key].on,
        auto: s.features[f.key].auto,
        month: {
          runs: r?.runs || 0,
          cost: r?.cost || 0,
          items: r?.items || 0,
          drafts: made.length,
          approved: made.filter((d) => d.status === 'approved' || d.status === 'auto').length,
          ...(f.key === 'allyTeam'
            ? {
                answered: made.filter((d) => (d.payload as any)?.action === 'answer').length,
                handedOver: made.filter((d) => (d.payload as any)?.action === 'handover').length,
              }
            : {}),
        },
        lastRun: last ? { at: last.startedAt, status: last.status, error: last.error, mode: last.mode, items: last.items, note: last.note ?? null } : null,
        ...(f.key === 'dataCheck' && roundInfo ? { round: roundInfo } : {}),
        ...(f.key === 'allyReports' && reportsInfo ? { reports: reportsInfo, parts: reportsInfo.parts } : {}),
        waiting: pending.filter((d) => d.feature === f.key).length,
      };
    }),
  });
}

export async function updateAutomationService(admin: Admin, body: Record<string, unknown>) {
  const s = await getSettings();
  const next = { ...s, features: { ...s.features } };
  if (body.budgetUsd !== undefined) {
    const b = Number(body.budgetUsd);
    if (!Number.isFinite(b) || b < 1 || b > 1000) return fail(400, 'Set a monthly budget between $1 and $1,000.');
    next.budgetUsd = Math.round(b * 100) / 100;
    if (next.stoppedReason === 'budget' && (await spendSince(monthStart())) < next.budgetUsd) next.stoppedReason = null;
  }
  if (body.creditAddedUsd !== undefined) {
    const c = Number(body.creditAddedUsd);
    if (!Number.isFinite(c) || c <= 0 || c > 10000) return fail(400, 'Enter the credit you added, in dollars.');
    next.creditAddedUsd = Math.round(c * 100) / 100;
    next.creditAddedAt = new Date().toISOString();
    if (next.stoppedReason === 'credit') next.stoppedReason = null;
  }
  if (body.features && typeof body.features === 'object') {
    for (const [k, v] of Object.entries(body.features as Record<string, any>)) {
      if (!(FEATURE_KEYS as readonly string[]).includes(k) || !v || typeof v !== 'object') return fail(400, 'Unknown feature.');
      const cur = next.features[k as FeatureKey];
      const parts = { ...(cur.parts || {}) };
      if (v.parts && typeof v.parts === 'object') {
        for (const [pk, pv] of Object.entries(v.parts as Record<string, unknown>)) {
          if (k !== 'allyReports' || !['report', 'careers', 'courses'].includes(pk) || typeof pv !== 'boolean') return fail(400, 'Unknown switch.');
          parts[pk] = pv;
        }
      }
      next.features[k as FeatureKey] = {
        on: typeof v.on === 'boolean' ? v.on : cur.on,
        auto: typeof v.auto === 'boolean' ? v.auto : cur.auto,
        ...(Object.keys(parts).length ? { parts } : {}),
      };
    }
  }
  if (typeof body.enabled === 'boolean') {
    if (body.enabled) {
      if (!hasApiKey()) return fail(400, 'Add ANTHROPIC_API_KEY on Railway first, then turn Automate on.');
      if (next.stoppedReason === 'credit') return fail(400, 'Add credit in the Claude Console and tap "I added credit" first.');
      if ((await spendSince(monthStart())) >= next.budgetUsd) return fail(400, "This month's budget is used up. Raise the budget first.");
      next.enabled = true;
      next.enabledBy = adminName(admin);
      next.enabledAt = new Date().toISOString();
      next.stoppedReason = null;
      next.stoppedAt = null;
    } else {
      next.enabled = false;
      next.stoppedReason = null;
      next.stoppedAt = new Date().toISOString();
    }
  }
  await saveSettings(next);
  return adminAutomationService();
}

export async function runNowService(key: unknown) {
  if (!(FEATURE_KEYS as readonly string[]).includes(String(key))) return fail(404, 'Unknown feature.');
  const s = await getSettings();
  const f = featureOf(String(key))!;
  if (f.event) return fail(400, 'This feature runs when a message arrives.');
  if (!s.enabled && !f.hasDefault) return fail(400, 'Turn Automate on to run this feature.');
  // Runs in the background; the page shows the result under "Last run".
  runFeature(f.key, true).catch((e) => console.error('Run now failed:', e));
  return ok({ key: f.key }, 'Started. It can take a few minutes.', 202);
}

/** Public: the "Stop these emails" link in the parent weekly email. Returns a small HTML page. */
export async function unsubscribePage(t: unknown) {
  const p = readUnsubscribeToken(t);
  if (!p) return { status: 400, html: page('This link is not valid', 'Please email support@aligntraits.com and we will stop the emails for you.') };
  await optOut(p.email, p.list);
  return { status: 200, html: page('You will not get these emails any more', `We have stopped the weekly AlignTraits update for ${p.email}. Questions? support@aligntraits.com`) };
}
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const page = (h: string, p: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(h)}</title></head><body style="margin:0;padding:40px 20px;background:#f2f5f9;font-family:Arial,Helvetica,sans-serif;color:#002650"><div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #dbe4ee;border-radius:12px;padding:28px"><h1 style="margin:0 0 12px;font-size:22px;color:#004085">${esc(h)}</h1><p style="margin:0;font-size:15px;line-height:24px">${esc(p)}</p></div></body></html>`;
