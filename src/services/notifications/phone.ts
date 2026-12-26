import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { sendBackupsNow } from './backup';
import { firebaseReady, sendToPhone, type Alert } from './firebase';
import { ensureNotificationTables, on, onNewNotice, settingsOf, stamp, type Group, type Settings } from './store';

/*
  Phone alerts (approved design, 24 Dec 2026).

  - Quiet from 9 p.m. to 7 a.m., or the student's own times. Then one morning summary, not a pile.
    Only a security notice comes through at night.
  - At most two alerts a day for dates, courses and practice together. Anything over that waits in the
    app, and its email goes at once instead of tomorrow.
  - One buzz per chat until it is opened.
  - Several things in the same moment are one alert.
  - A lock screen can be seen by anyone, so alerts never show a score, a chance, an amount or a course.

  Tables (made here when missing): phone_devices, phone_days.
*/

const DAY = 24 * 60 * 60 * 1000;
const PER_DAY = 2;
const LIMITED: Group[] = ['dates', 'courses', 'practice'];

let ready: Promise<void> | null = null;
export function ensurePhoneTables() {
  if (!ready) {
    ready = (async () => {
      await ensureNotificationTables();
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "phone_devices" (
        "fid" TEXT NOT NULL, "userId" TEXT NOT NULL, "loginAt" INTEGER, "createdAt" TIMESTAMP(3) NOT NULL, "seenAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "phone_devices_pkey" PRIMARY KEY ("fid"))`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "phone_devices_user" ON "phone_devices" ("userId")`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "phone_days" ("userId" TEXT NOT NULL, "day" TEXT NOT NULL, "n" INTEGER NOT NULL, CONSTRAINT "phone_days_pkey" PRIMARY KEY ("userId", "day"))`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

// Lagos is one hour ahead of UTC all year.
const lagos = (d: Date) => new Date(d.getTime() + 60 * 60 * 1000);
const dayOf = (d: Date) => lagos(d).toISOString().slice(0, 10);
const minuteOf = (d: Date) => lagos(d).getUTCHours() * 60 + lagos(d).getUTCMinutes();
export const inQuiet = (minute: number, q: Settings['quiet']) => q.on && (q.from < q.to ? minute >= q.from && minute < q.to : minute >= q.from || minute < q.to);

/* ----------------------------- phones ----------------------------- */

const fidOf = (v: unknown) => (typeof v === 'string' && /^[\w-]{10,200}$/.test(v) ? v : null);

/** POST /notifications/device { fid }: this phone may show alerts for the signed-in student. */
export async function addPhoneService(me: { id: string }, body: Record<string, unknown>, loginAt?: number) {
  const fid = fidOf(body?.fid);
  if (!fid) return fail(400, 'This phone could not be added.');
  await ensurePhoneTables();
  const now = stamp(new Date());
  // A phone shows alerts for one student: whoever signed in last. "createdAt" starts again for a new
  // student, so nothing from before reaches them.
  await db.$executeRawUnsafe(
    `INSERT INTO "phone_devices" ("fid", "userId", "loginAt", "createdAt", "seenAt") VALUES ($1, $2, $3::text::int, $4::text::timestamp, $4::text::timestamp)
     ON CONFLICT ("fid") DO UPDATE SET "loginAt" = EXCLUDED."loginAt", "seenAt" = EXCLUDED."seenAt", "userId" = EXCLUDED."userId",
       "createdAt" = CASE WHEN "phone_devices"."userId" = EXCLUDED."userId" THEN "phone_devices"."createdAt" ELSE EXCLUDED."createdAt" END`,
    fid,
    me.id,
    loginAt ? String(loginAt) : null,
    now,
  );
  await db.$executeRawUnsafe(`DELETE FROM "phone_devices" WHERE "userId" = $1 AND "fid" NOT IN (SELECT "fid" FROM "phone_devices" WHERE "userId" = $1 ORDER BY "seenAt" DESC LIMIT 5)`, me.id);
  return ok({ on: firebaseReady() });
}

/** DELETE /notifications/device { fid }: signed out, or alerts turned off in the phone's settings. */
export async function removePhoneService(me: { id: string }, body: Record<string, unknown>) {
  const fid = fidOf(body?.fid);
  await ensurePhoneTables();
  if (fid) await db.$executeRawUnsafe(`DELETE FROM "phone_devices" WHERE "fid" = $1 AND "userId" = $2`, fid, me.id);
  return ok({ on: false });
}

type Device = { fid: string; createdAt: string };
// A sign in lasts 30 days. After that the phone has to stop on its own.
const devicesOf = async (userId: string, now: Date) =>
  (await db.$queryRawUnsafe(
    `SELECT "fid", to_char("createdAt", 'YYYY-MM-DD HH24:MI:SS.MS') AS "createdAt" FROM "phone_devices" WHERE "userId" = $1 AND ("loginAt" IS NULL OR "loginAt" > $2::text::int)`,
    userId,
    String(Math.floor(now.getTime() / 1000) - 30 * 24 * 3600),
  )) as Device[];

let testWait = 8000;
export const setTestWait = (ms: number) => void (testWait = ms); // for tests
const tested = new Map<string, number>();
/**
 * POST /notifications/test: "Send me a test alert". Firebase checks it first, so the student hears at
 * once when something is wrong. The alert itself comes a few seconds later: time to close the app.
 */
export async function testAlertService(me: { id: string }, now = new Date()) {
  if (!on() || !firebaseReady()) return { ...fail(503, 'Alerts are not switched on at AlignTraits yet. Please try again later.'), code: 'ALERTS_OFF' };
  if (now.getTime() - (tested.get(me.id) ?? 0) < 15 * 1000) return fail(429, 'One is on its way. Wait a few seconds before you try again.');
  await ensurePhoneTables();
  const devices = await devicesOf(me.id, now);
  if (!devices.length) return { ...fail(409, 'This phone is not connected for alerts yet. Close the app, open it again and try once more.'), code: 'NO_PHONE' };
  const alert: Alert = { title: 'Alerts are working', body: 'This is the test you asked for.', tag: 'test', channel: 'messages', data: { to: 'bell', title: 'Alerts are working' } };
  const good: Device[] = [];
  let gone = 0;
  for (const d of devices) {
    const r = await sendToPhone(d.fid, alert, true);
    if (r === 'sent') good.push(d);
    else if (r === 'gone') {
      gone += 1;
      await db.$executeRawUnsafe(`DELETE FROM "phone_devices" WHERE "fid" = $1`, d.fid);
    }
  }
  if (!good.length && gone) return { ...fail(409, 'This phone is not connected for alerts yet. Close the app, open it again and try once more.'), code: 'NO_PHONE' };
  if (!good.length) return { ...fail(502, 'Google did not accept the alert. Please try again in a minute.'), code: 'GOOGLE' };
  tested.set(me.id, now.getTime());
  if (tested.size > 5000) tested.clear();
  setTimeout(() => void deliver(good, alert).catch((e) => console.error('[phone alerts] test:', e)), testWait).unref?.();
  return ok({ seconds: Math.round(testWait / 1000) }, 'On its way. Close the app now to see it arrive.');
}

/** Can this student get an alert about this group now or in the morning? */
export async function phoneReaches(userId: string, group: Group, s: Settings, now = new Date()) {
  if (!on() || !firebaseReady()) return false;
  await ensurePhoneTables();
  return (group === 'account' || s.phone[group] !== false) && (await devicesOf(userId, now)).length > 0;
}

/* ----------------------------- the words ----------------------------- */

type Row = { id: string; kind: string; grp: Group; title: string; body: string; link: string | null; key: string; at: string };

/** What the lock screen says. The full words are in the app. */
export function lockWords(r: Pick<Row, 'kind' | 'grp' | 'title' | 'body'>): { title: string; body: string } {
  switch (r.kind) {
    case 'course-change':
      return { title: r.title, body: 'See what is different.' };
    case 'application':
      return { title: r.title, body: 'Open My applications to see it.' };
    case 'scholarship':
      return { title: 'A scholarship you follow closes soon', body: 'Open Financing to see it.' };
    case 'payment':
      return { title: r.title, body: 'See it in Plan and billing.' };
    default:
      return { title: r.title, body: r.body };
  }
}

const ONE: Record<Group, [string, string]> = {
  dates: ['date', 'dates'], courses: ['course change', 'course changes'], family: ['family update', 'family updates'],
  messages: ['message', 'messages'], practice: ['practice update', 'practice updates'], account: ['account update', 'account updates'],
};
export function summary(rows: { grp: Group }[], overnight: boolean) {
  const parts = (Object.keys(ONE) as Group[]).map((g) => [rows.filter((r) => r.grp === g).length, ONE[g]] as const).filter(([n]) => n > 0).map(([n, w]) => `${n} ${w[n === 1 ? 0 : 1]}`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return { title: `${rows.length} updates for you`, body: overnight ? `${list} came in overnight.` : `${list}.` };
}

const channelOf = (g: Group): Alert['channel'] => (g === 'dates' || g === 'practice' ? 'dates' : g === 'courses' ? 'courses' : g === 'messages' ? 'messages' : 'account');

/* ----------------------------- sending ----------------------------- */

const mark = (ids: string[], what: string | null) => (ids.length ? db.$executeRawUnsafe(`UPDATE "notifications" SET "phone" = $2 WHERE "id" = ANY($1::text[])`, ids, what) : Promise.resolve(0));
const countToday = async (userId: string, day: string) => Number(((await db.$queryRawUnsafe(`SELECT "n" FROM "phone_days" WHERE "userId" = $1 AND "day" = $2`, userId, day)) as { n: number }[])[0]?.n || 0);
const addToday = (userId: string, day: string, by: 1 | -1) =>
  db.$executeRawUnsafe(`INSERT INTO "phone_days" ("userId", "day", "n") VALUES ($1, $2, GREATEST($3::text::int, 0)) ON CONFLICT ("userId", "day") DO UPDATE SET "n" = GREATEST("phone_days"."n" + $3::text::int, 0)`, userId, day, String(by));

async function deliver(devices: Device[], a: Alert): Promise<'sent' | 'gone' | 'later'> {
  let sent = false;
  let later = false;
  for (const d of devices) {
    const r = await sendToPhone(d.fid, a);
    if (r === 'sent') sent = true;
    else if (r === 'later') later = true;
    else await db.$executeRawUnsafe(`DELETE FROM "phone_devices" WHERE "fid" = $1`, d.fid);
  }
  return sent ? 'sent' : later ? 'later' : 'gone';
}

const busy = new Set<string>();
/** Sends whatever this student's phone should show now. Returns how many alerts went out. */
export async function pushFor(userId: string, now = new Date()): Promise<number> {
  if (!on() || !firebaseReady() || busy.has(userId)) return 0;
  busy.add(userId);
  try {
    await ensurePhoneTables();
    const devices = await devicesOf(userId, now);
    if (!devices.length) return 0;
    const first = devices.map((d) => d.createdAt).sort()[0];
    const rows = (await db.$queryRawUnsafe(
      `SELECT "id", "kind", "grp", "title", "body", "link", "key", to_char("at", 'YYYY-MM-DD HH24:MI:SS.MS') AS "at" FROM "notifications"
       WHERE "userId" = $1 AND "phone" IS NULL AND "readAt" IS NULL AND "hiddenAt" IS NULL AND "at" > $2::text::timestamp AND "at" >= $3::text::timestamp ORDER BY "at", "id" LIMIT 100`,
      userId,
      stamp(new Date(now.getTime() - DAY)),
      first,
    )) as Row[];
    if (!rows.length) return 0;
    const s = await settingsOf(userId);
    const off = rows.filter((r) => r.grp !== 'account' && s.phone[r.grp] === false);
    await mark(off.map((r) => r.id), 'off');
    let live = rows.filter((r) => !off.includes(r));
    const security = live.filter((r) => r.kind === 'security');
    live = inQuiet(minuteOf(now), s.quiet) ? [] : live.filter((r) => r.kind !== 'security');

    // Two a day. One place is kept for the practice reminder the student set, until it has gone.
    const day = dayOf(now);
    const limited = live.filter((r) => LIMITED.includes(r.grp));
    if (limited.length) {
      const keep = s.practice.on && s.practice.at > minuteOf(now) ? 1 : 0;
      if ((await countToday(userId, day)) >= PER_DAY - keep) {
        await mark(limited.map((r) => r.id), 'capped');
        await sendBackupsNow(userId, limited.map((r) => r.key));
        live = live.filter((r) => !limited.includes(r));
      }
    }

    let n = 0;
    for (const r of security) n += await sendRows(userId, devices, [r], s, day);
    if (live.length) n += await sendRows(userId, devices, live, s, day);
    return n;
  } finally {
    busy.delete(userId);
  }
}

async function sendRows(userId: string, devices: Device[], rows: Row[], s: Settings, day: string): Promise<number> {
  // Taken in the database first, so two servers never send the same alert.
  const mine = new Set(((await db.$queryRawUnsafe(`UPDATE "notifications" SET "phone" = 'sent' WHERE "id" = ANY($1::text[]) AND "phone" IS NULL RETURNING "id"`, rows.map((r) => r.id))) as { id: string }[]).map((r) => r.id));
  const go = rows.filter((r) => mine.has(r.id));
  if (!go.length) return 0;
  const last = go[go.length - 1];
  // A phone that was added after the notice does not need it: it may be the very sign in it warns about.
  const to = devices.filter((d) => d.createdAt <= last.at);
  if (!to.length) {
    await mark(go.map((r) => r.id), 'none');
    return 0;
  }
  const counts = go.some((r) => LIMITED.includes(r.grp));
  if (counts) await addToday(userId, day, 1);
  const overnight = inQuiet(minuteOf(new Date(`${go[0].at.replace(' ', 'T')}Z`)), s.quiet);
  const alert: Alert =
    go.length === 1
      ? { ...lockWords(last), tag: last.key.slice(0, 60), channel: channelOf(last.grp), data: { to: 'notice', id: last.id, kind: last.kind, group: last.grp, title: last.title, link: last.link || '' } }
      : { ...summary(go, overnight), tag: 'summary', channel: channelOf(go.every((r) => r.grp === go[0].grp) ? go[0].grp : 'dates'), data: { to: 'bell', title: `${go.length} updates for you` } };
  const how = await deliver(to, alert);
  if (how === 'sent') return 1;
  if (counts) await addToday(userId, day, -1);
  if (how === 'later') await mark(go.map((r) => r.id), null); // tried again in 5 minutes
  else {
    await mark(go.map((r) => r.id), 'none');
    await sendBackupsNow(userId, go.map((r) => r.key));
  }
  return 0;
}

/** Everyone with something waiting: held overnight, sent to every student, or not delivered last time. */
export async function sweepPhones(now = new Date()) {
  if (!on() || !firebaseReady()) return 0;
  await ensurePhoneTables();
  const rows = (await db.$queryRawUnsafe(
    `SELECT DISTINCT n."userId" FROM "notifications" n JOIN "phone_devices" d ON d."userId" = n."userId" AND d."createdAt" <= n."at"
     WHERE n."phone" IS NULL AND n."readAt" IS NULL AND n."hiddenAt" IS NULL AND n."at" > $1::text::timestamp LIMIT 20000`,
    stamp(new Date(now.getTime() - DAY)),
  )) as { userId: string }[];
  let sent = 0;
  // Ten students at a time.
  for (let i = 0; i < rows.length; i += 10) {
    const done = await Promise.all(rows.slice(i, i + 10).map((r) => pushFor(r.userId, now).catch((e) => (console.error('[phone alerts]', e), 0))));
    sent += done.reduce((a, b) => a + b, 0);
  }
  return sent;
}

/** The daily practice reminder, at the time the student chose. Not on a day they already practised. */
export async function practiceReminders(now = new Date()) {
  if (!on() || !firebaseReady()) return 0;
  await ensurePhoneTables();
  const day = dayOf(now);
  const due = (await db.$queryRawUnsafe(
    `UPDATE "notification_settings" s SET "practicedOn" = $1
     WHERE s."practice" = true AND s."practicedOn" IS DISTINCT FROM $1 AND $2::text::int - s."practiceAt" BETWEEN 0 AND 14
       AND EXISTS (SELECT 1 FROM "phone_devices" d WHERE d."userId" = s."userId") RETURNING s."userId"`,
    day,
    String(minuteOf(now)),
  )) as { userId: string }[];
  if (!due.length) return 0;
  const start = new Date(`${day}T00:00:00+01:00`);
  const done = new Set(
    ((await db.$queryRawUnsafe(`SELECT DISTINCT "userId" FROM "exam_attempts" WHERE "userId" = ANY($1::text[]) AND "finishedAt" >= $2::text::timestamp`, due.map((d) => d.userId), stamp(start)).catch(() => [])) as { userId: string }[]).map((r) => r.userId),
  );
  let n = 0;
  for (const { userId } of due) {
    if (done.has(userId) || (await countToday(userId, day)) >= PER_DAY) continue;
    const how = await deliver(await devicesOf(userId, now), { title: 'Time to practise', body: 'This is the reminder you set. Pick a subject and start.', tag: 'practice', channel: 'dates', data: { to: 'notice', kind: 'practice', group: 'practice', title: 'Time to practise', link: '{"to":"practice"}' } });
    if (how !== 'sent') continue;
    await addToday(userId, day, 1);
    n += 1;
  }
  return n;
}

/* ----------------------------- straight away ----------------------------- */

// Waits 4 seconds, so things that happen together are one alert.
const waiting = new Map<string, NodeJS.Timeout>();
let wait = 4000;
export const setPhoneWait = (ms: number) => void (wait = ms); // for tests
onNewNotice((userId) => {
  if (!firebaseReady() || waiting.has(userId)) return;
  const t = setTimeout(() => {
    waiting.delete(userId);
    pushFor(userId).catch((e) => console.error('[phone alerts]', e));
  }, wait);
  t.unref?.();
  waiting.set(userId, t);
});
