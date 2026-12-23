import crypto from 'crypto';
import cron from 'node-cron';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../config/db';
import { fail, ok } from './communityRules';
import { HealthKind, onSignal, signal } from './healthSignals';
import { sendMail } from './mailServices';
import { siteUrl } from './rolesMail';
import { skipActivity } from './teamActivity';

/*
  System: what is working and what needs a super admin (approved design, 23 Dec 2026).

  - Requests that end in a server error, emails that are refused, Claude errors and a slow or silent
    database are noted. A few in 15 minutes open a problem; one person's bad luck does not.
  - Opening a problem emails the super admins who want it, once per kind of problem in 24 hours, and
    once more when it is fixed. When email itself is down there is no point emailing, so the admin
    panel shows a red notice instead.
  - A problem is fixed when things work again for 10 minutes, or when an hour passes with no failure.
  - Nothing here changes a payment, an email or an account. It only watches.
*/

type Text = { open: string; past: string; preview: string; see: string; todo: string[]; label?: string };
const WHO = 'If that looks fine, send this email to whoever looks after the website.';
export const KINDS: Record<HealthKind, Text> = {
  payments: { label: 'Payments', open: 'Payments are not going through', past: 'Payments did not go through', preview: 'could not pay', see: 'The payment page does not open', todo: ['Open your Paystack dashboard and look for a notice or a problem with your account.', WHO] },
  emails: { label: 'Emails', open: 'Emails are not going out', past: 'Emails did not go out', preview: 'did not get an email', see: 'They wait for an email that does not come', todo: ['Open Resend and check your account, your domain and today\'s limit.', WHO] },
  signin: { label: 'Sign in and sign up', open: 'People cannot sign in or sign up', past: 'People could not sign in or sign up', preview: 'could not sign in or sign up', see: '"Something went wrong on our side. Please try again."', todo: ['Open Railway and check that the backend and the database are both running.', WHO] },
  ally: { label: 'Ally', open: 'Ally is not answering', past: 'Ally did not answer', preview: 'did not get an answer from Ally', see: 'Standard wording in place of Ally\'s. Messages wait for the team', todo: ['Open Admin, Website, Automate and look at the last runs.', 'Check your credit in the Claude Console.', WHO] },
  database: { label: 'Database', open: 'The database is slow or not answering', past: 'The database was slow or not answering', preview: '', see: 'Pages load slowly or show an error', todo: ['Open Railway and check that Postgres is running and its storage is not full.', WHO] },
  photos: { label: 'Photo uploads', open: 'Photos are not saving', past: 'Photos did not save', preview: 'could not save a photo', see: 'A message that the photo could not be saved', todo: ['Open Cloudinary and check your account and its limits.', WHO] },
  server: { open: 'Some pages are showing errors', past: 'Some pages showed errors', preview: 'saw an error', see: '"Something went wrong on our side. Please try again."', todo: ['Open Railway and look at the backend\'s latest logs.', 'Send this email to whoever looks after the website.'] },
};
const SHOWN: HealthKind[] = ['payments', 'emails', 'signin', 'ally', 'database', 'photos'];

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const WINDOW = 15 * MIN;
// How many failures in 15 minutes open a problem, and from how many different people.
const NEED: Record<HealthKind, { fails: number; people: number }> = {
  payments: { fails: 2, people: 1 },
  emails: { fails: 3, people: 1 },
  signin: { fails: 3, people: 2 },
  ally: { fails: 3, people: 1 },
  database: { fails: 2, people: 0 },
  photos: { fails: 3, people: 1 },
  server: { fails: 5, people: 2 },
};
const SLOW_MS = 3000;

let clock = () => Date.now();
export const setClock = (f: (() => number) | null) => {
  clock = f || (() => Date.now());
};

type Fail = { at: number; who: string | null };
type Open = { id: string; startedAt: number; lastAt: number; events: number; people: Set<string>; before: number; emailed: boolean };
type State = { fails: Fail[]; okAt: number; failAt: number; open: Open | null };
const fresh = (): State => ({ fails: [], okAt: 0, failAt: 0, open: null });
const state = new Map<HealthKind, State>();
const of = (k: HealthKind) => {
  if (!state.has(k)) state.set(k, fresh());
  return state.get(k)!;
};
/** For tests. */
export const resetHealth = () => {
  state.clear();
  recipients = [];
};

/* ----------------------------- tables ----------------------------- */

let ready: Promise<void> | null = null;
export function ensureSystemTables() {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "system_problems" (
        "id" TEXT NOT NULL, "kind" TEXT NOT NULL, "startedAt" TIMESTAMP(3) NOT NULL, "lastAt" TIMESTAMP(3) NOT NULL,
        "fixedAt" TIMESTAMP(3), "events" INTEGER NOT NULL DEFAULT 0, "people" INTEGER NOT NULL DEFAULT 0, "emailedAt" TIMESTAMP(3),
        CONSTRAINT "system_problems_pkey" PRIMARY KEY ("id"))`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "system_problems_startedAt_idx" ON "system_problems" ("startedAt")`);
      // Only people who turned the emails off have a row.
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "system_alerts_off" ("userId" TEXT NOT NULL, CONSTRAINT "system_alerts_off_pkey" PRIMARY KEY ("userId"))`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

const iso = (ms: number) => new Date(ms).toISOString();
const T = (c: string) => `to_char("${c}", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "${c}"`;
type Row = { id: string; kind: HealthKind; startedAt: string; lastAt: string; fixedAt: string | null; events: number; people: number; emailedAt: string | null };
const COLS = `"id", "kind", ${T('startedAt')}, ${T('lastAt')}, ${T('fixedAt')}, "events", "people", ${T('emailedAt')}`;

/** Saves a problem. When the database is the problem this fails quietly and is tried again on the next check. */
async function save(kind: HealthKind, o: Open, fixedAt: number | null) {
  try {
    await ensureSystemTables();
    await db.$executeRawUnsafe(
      `INSERT INTO "system_problems" ("id", "kind", "startedAt", "lastAt", "fixedAt", "events", "people", "emailedAt")
       VALUES ($1, $2, $3::text::timestamp, $4::text::timestamp, $5::text::timestamp, $6::text::int, $7::text::int, CASE WHEN $8::boolean THEN CURRENT_TIMESTAMP END)
       ON CONFLICT ("id") DO UPDATE SET "lastAt" = EXCLUDED."lastAt", "fixedAt" = EXCLUDED."fixedAt", "events" = EXCLUDED."events", "people" = EXCLUDED."people",
         "emailedAt" = COALESCE("system_problems"."emailedAt", EXCLUDED."emailedAt")`,
      o.id,
      kind,
      iso(o.startedAt),
      iso(o.lastAt),
      fixedAt ? iso(fixedAt) : null,
      String(o.events),
      String(o.before + o.people.size),
      o.emailed,
    );
  } catch (e) {
    console.error('[system] could not save a problem:', (e as Error)?.message || e);
  }
}

/* ----------------------------- emails to super admins ----------------------------- */

type Admin = { id: string; email: string; firstname: string | null };
// Kept from the last check, so an alert can still go out when the database is what broke.
let recipients: Admin[] = [];
async function loadRecipients() {
  await ensureSystemTables();
  const off = new Set(((await db.$queryRawUnsafe(`SELECT "userId" FROM "system_alerts_off"`)) as { userId: string }[]).map((r) => r.userId));
  const admins = await db.user.findMany({ where: { role: 'SUPER_ADMIN' as any }, select: { id: true, email: true, firstname: true } });
  recipients = (admins as Admin[]).filter((a) => a.email && !off.has(a.id));
}

const TZ = 'Africa/Lagos';
const dayOf = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ms));
const timeOf = (ms: number) =>
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(ms)).replace(/\s?AM$/, ' a.m.').replace(/\s?PM$/, ' p.m.');
/** "today, 2:15 p.m." or "19 December, 9:02 a.m." */
export const whenText = (ms: number) =>
  `${dayOf(ms) === dayOf(clock()) ? 'today' : new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'long' }).format(new Date(ms))}, ${timeOf(ms)}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const lasted = (ms: number) => {
  const m = Math.max(1, Math.round(ms / MIN));
  if (m < 60) return count(m, 'minute', 'minutes');
  const h = Math.round(m / 60);
  return h < 48 ? count(h, 'hour', 'hours') : count(Math.round(h / 24), 'day', 'days');
};

async function emailAdmins(subject: string, info: Record<string, unknown>) {
  if (process.env.SYSTEM_ALERTS === 'off') return false;
  let sent = false;
  for (const a of recipients) {
    try {
      const r: any = await sendMail({
        recipients: [a.email],
        subject,
        templateName: 'systemAlert',
        templateInfo: { url: `${siteUrl()}/admin/system`, name: a.firstname || 'there', details: [], steps: [], lines: [], preview: '', bad: true, ...info },
      });
      sent = !!r?.ok || sent;
    } catch (e) {
      console.error('[system] alert email:', e);
    }
  }
  return sent;
}

async function emailedLately(kind: HealthKind) {
  try {
    await ensureSystemTables();
    const rows = (await db.$queryRawUnsafe(`SELECT 1 AS "x" FROM "system_problems" WHERE "kind" = $1 AND "emailedAt" > $2::text::timestamp LIMIT 1`, kind, iso(Date.now() - 24 * HOUR))) as unknown[];
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function announce(kind: HealthKind, o: Open) {
  await save(kind, o, null);
  if (kind === 'emails' || (await emailedLately(kind))) return;
  if (!recipients.length) await loadRecipients().catch(() => undefined);
  const t = KINDS[kind];
  const people = o.people.size;
  o.emailed = await emailAdmins(`Needs you: ${t.open.charAt(0).toLowerCase()}${t.open.slice(1)}`, {
    preview: people && t.preview ? `${count(people, 'person', 'people')} ${t.preview} since ${whenText(o.startedAt)}.` : `Since ${whenText(o.startedAt)}.`,
    headline: t.open,
    details: [
      { label: 'Started', value: cap(whenText(o.startedAt)) },
      ...(kind === 'database' ? [] : [{ label: 'How many', value: `${people ? `${count(people, 'person', 'people')}, ` : ''}${count(o.events, 'time', 'times')}` }]),
      { label: 'What people see', value: t.see },
    ],
    steps: t.todo,
    lines: ['You will get one more email when this is fixed. We will not repeat this one for the same problem today.'],
  });
  await save(kind, o, null);
}

async function close(kind: HealthKind, s: State) {
  const o = s.open!;
  s.open = null;
  s.fails = [];
  await save(kind, o, clock());
  if (!o.emailed || kind === 'emails') return;
  const t = KINDS[kind];
  await emailAdmins(`Fixed: ${t.past.charAt(0).toLowerCase()}${t.past.slice(1)}`, {
    headline: 'This is working again',
    bad: false,
    details: [
      { label: 'What happened', value: t.past },
      { label: 'Started', value: cap(whenText(o.startedAt)) },
      { label: 'Lasted', value: lasted(o.lastAt - o.startedAt) },
    ],
    lines: ['You do not need to do anything.'],
  });
}

/* ----------------------------- watching ----------------------------- */

let queue: Promise<unknown> = Promise.resolve();
const later = (f: () => Promise<unknown>) => {
  queue = queue.then(f).catch((e) => console.error('[system]', e));
};
/** For tests: everything started so far has finished. */
export const settled = async () => {
  let q;
  do {
    q = queue;
    await q;
  } while (q !== queue);
};

export function note(kind: HealthKind, good: boolean, who: string | null = null) {
  const s = of(kind);
  const now = clock();
  if (good) {
    s.okAt = now;
    return;
  }
  s.failAt = now;
  if (s.open) {
    s.open.lastAt = now;
    s.open.events += 1;
    if (who && s.open.people.size < 5000) s.open.people.add(who);
    return;
  }
  s.fails = s.fails.filter((f) => now - f.at < WINDOW);
  s.fails.push({ at: now, who });
  if (s.fails.length > 200) s.fails.shift();
  const people = new Set(s.fails.map((f) => f.who).filter((x): x is string => !!x));
  if (s.fails.length < NEED[kind].fails || people.size < NEED[kind].people) return;
  const o: Open = { id: crypto.randomUUID(), startedAt: s.fails[0].at, lastAt: now, events: s.fails.length, people, before: 0, emailed: false };
  s.open = o;
  later(() => announce(kind, o));
}

/** Every 5 minutes: checks the database, saves open problems and closes the ones that are over. */
export async function checkSystem() {
  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([db.$queryRawUnsafe('SELECT 1'), new Promise((_r, no) => (timer = setTimeout(() => no(new Error('no answer in 10 seconds')), 10000)))]);
    note('database', Date.now() - t0 < SLOW_MS);
    await loadRecipients().catch(() => undefined);
  } catch {
    note('database', false);
  } finally {
    clearTimeout(timer);
  }
  const now = clock();
  for (const [kind, s] of state) {
    if (!s.open) continue;
    const quiet = now - s.open.lastAt;
    if ((quiet >= 10 * MIN && s.okAt > s.open.lastAt) || quiet >= HOUR) later(() => close(kind, s));
    else {
      const o = s.open;
      later(() => save(kind, o, null));
    }
  }
  await settled();
}

/** After a restart, problems that were open carry on. */
async function resume() {
  await ensureSystemTables();
  const rows = (await db.$queryRawUnsafe(`SELECT ${COLS} FROM "system_problems" WHERE "fixedAt" IS NULL`)) as Row[];
  for (const r of rows) {
    if (!KINDS[r.kind]) continue;
    const s = of(r.kind);
    if (!s.open) s.open = { id: r.id, startedAt: Date.parse(r.startedAt), lastAt: Date.parse(r.lastAt), events: r.events, people: new Set(), before: r.people, emailed: !!r.emailedAt };
  }
  await loadRecipients();
}

const kindOf = (method: string, path: string): HealthKind => {
  if (/^\/(monthly\/payment|payment)(\/|$)|^\/reports\/parent\/[^/]+\/unlock/.test(path)) return 'payments';
  if (/^\/users\/(photo|picture)(\/|$)/.test(path)) return 'photos';
  if (/^\/(auth|google-auth)(\/|$)|^\/users\/lookup/.test(path)) return 'signin';
  return 'server';
};

/** Watches how each request ends. */
export function healthMiddleware(req: Request, res: Response, next: NextFunction) {
  const path = (req.originalUrl || '').split('?')[0].replace(/^\/api\/v1/, '');
  res.on('finish', () => {
    const kind = kindOf(req.method, path);
    if (res.statusCode < 500) {
      // A refused payment is no proof that payments work; a started one is.
      if (kind !== 'payments' || res.statusCode < 300) signal(kind, true);
      return;
    }
    const id = (req as any).user?.id || (req.ip ? crypto.createHash('sha256').update(req.ip).digest('hex').slice(0, 16) : null);
    signal(kind, false, kind === 'payments' && /\/webhook$/.test(path) ? null : id);
  });
  next();
}

export function startSystemWatch() {
  onSignal(note);
  resume().catch((e) => console.error('[system] start:', e?.message || e));
  let busy = false;
  cron.schedule('*/5 * * * *', async () => {
    if (busy) return;
    busy = true;
    await checkSystem().catch((e) => console.error('[system] check:', e));
    busy = false;
  });
}

/* ----------------------------- the page ----------------------------- */

const lastOf = async (sql: string): Promise<number | null> => {
  try {
    const rows = (await db.$queryRawUnsafe(sql)) as { at: string | null }[];
    return rows[0]?.at ? Date.parse(rows[0].at) : null;
  } catch {
    return null;
  }
};
const MAXAT = (col: string, from: string) => `SELECT to_char(MAX("${col}"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at" FROM ${from}`;

export async function systemService(user: { id: string }) {
  await ensureSystemTables();
  const [pay, signin, ally, photo, rows, off, auto] = await Promise.all([
    lastOf(MAXAT('updatedAt', `"Transaction" WHERE "status"::text = 'SUCCESS' AND "amount" > 0`)),
    lastOf(MAXAT('lastLoginAt', '"User"')),
    lastOf(MAXAT('finishedAt', `"automation_runs" WHERE "status" = 'done' AND "outputTokens" > 0`)),
    lastOf(MAXAT('updatedAt', '"profile_photos"')),
    db.$queryRawUnsafe(`SELECT ${COLS} FROM "system_problems" WHERE "startedAt" > $1::text::timestamp OR "fixedAt" IS NULL ORDER BY "startedAt" DESC LIMIT 50`, iso(Date.now() - 30 * 24 * HOUR)) as Promise<Row[]>,
    db.$queryRawUnsafe(`SELECT 1 AS "x" FROM "system_alerts_off" WHERE "userId" = $1`, user.id) as Promise<unknown[]>,
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    Promise.resolve().then(() => require('./automation/store').getSettings()).catch(() => null),
  ]);
  const last = (label: string, at: number | null, none: string) => (at ? `${label} ${whenText(at)}` : none);
  const good: Record<string, string> = {
    payments: last('Last payment', pay, 'No payment yet'),
    emails: last('Last email sent', of('emails').okAt || null, 'No email sent since the last update'),
    signin: last('Last sign in', signin && Math.max(signin, 0), 'No sign in yet'),
    ally: last('Last answer', Math.max(ally || 0, of('ally').okAt) || null, 'No answer yet'),
    database: 'Answering normally',
    photos: last('Last photo saved', photo, 'No photo saved yet'),
  };
  const checks = SHOWN.map((k) => {
    const o = of(k).open;
    if (o) {
      const n = o.before + o.people.size;
      return { key: k, label: KINDS[k].label, state: 'bad', text: n && KINDS[k].preview ? `${count(n, 'person', 'people')} ${KINDS[k].preview} since ${whenText(o.startedAt)}` : `Since ${whenText(o.startedAt)}` };
    }
    if (k === 'ally' && auto && !auto.enabled) return { key: k, label: KINDS[k].label, state: 'off', text: 'Turned off in Website, Automate' };
    return { key: k, label: KINDS[k].label, state: 'ok', text: good[k] };
  });
  const problems = rows
    .filter((r) => KINDS[r.kind])
    .map((r) => ({
      id: r.id,
      started: cap(whenText(Date.parse(r.startedAt))),
      what: r.fixedAt ? `${KINDS[r.kind].past} for ${lasted(Date.parse(r.lastAt) - Date.parse(r.startedAt))}` : KINDS[r.kind].open,
      people: r.kind === 'database' ? null : r.people,
      fixed: !!r.fixedAt,
    }));
  return ok({ checks, problems, alerts: off.length === 0 });
}

export async function setAlertsService(user: { id: string }, on: unknown) {
  if (typeof on !== 'boolean') return fail(400, 'Send on as true or false.');
  skipActivity(); // their own setting, not something done to the site
  await ensureSystemTables();
  if (on) await db.$executeRawUnsafe(`DELETE FROM "system_alerts_off" WHERE "userId" = $1`, user.id);
  else await db.$executeRawUnsafe(`INSERT INTO "system_alerts_off" ("userId") VALUES ($1) ON CONFLICT DO NOTHING`, user.id);
  await loadRecipients().catch(() => undefined);
  return ok({ alerts: on }, on ? 'We will email you when something breaks.' : 'We will not email you when something breaks.');
}

/** The red notice at the top of the admin panel, while emails are not going out. */
export async function systemNoticeService() {
  const o = of('emails').open;
  return ok(o ? { title: KINDS.emails.open, text: `Since ${whenText(o.startedAt)}. New students may not get their sign up code.` } : null);
}
