import crypto from 'crypto';
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';

/*
  The bell (approved design, 24 Dec 2026; built 25 Dec 2026).

  Every notification is tied to something real: a date, a course, a parent, a message or a payment.
  Everything shows in the app. The phone comes first (./phone.ts), and for students who get phone
  alerts, email is the backup when one is missed (./backup.ts).

  - One row per thing. `key` says which thing: a second notice about it updates the row (chats,
    channel posts) or is ignored (dates, payments), so nothing stacks up.
  - A student can turn a group off for the phone, for email, or both. It still shows in the app.
    Payments and security (group "account") are always on.
  - 26 Dec 2026: saved courses are always on, with no switch. Messages and an opened report are never
    emailed. So only dates and practice still have an email choice.
  - Rows are kept for 60 days. They go with the account when it is deleted (column "userId").

  Tables (made here when missing): notifications, notification_settings, notification_runs,
  known_sign_ins, channel_pauses. Phones and waiting emails have their own files.
*/

export const GROUPS = ['dates', 'courses', 'family', 'messages', 'practice', 'account'] as const;
export type Group = (typeof GROUPS)[number];
/** The groups a student can turn off. */
export const OPTIONAL_GROUPS: Group[] = ['dates', 'courses', 'family', 'messages', 'practice'];
export const KEEP_DAYS = 60;
const DAY = 24 * 60 * 60 * 1000;

/** Where a tap goes. The app decides how to open it. */
export type Link =
  | { to: 'event'; id: string }
  | { to: 'course-change'; courseId: string; since: string }
  | { to: 'channel'; slug: string }
  | { to: 'chat'; id: string }
  | { to: 'practice' }
  | { to: 'financing' | 'my-courses' | 'applications' | 'share' | 'billing' | 'security' | 'team' | 'classmates' | 'community' };

export type Notice = {
  kind: string;
  group: Group;
  title: string;
  body: string;
  link?: Link;
  /** Which thing this is about. The same key never makes a second row for the student. */
  key: string;
  /** true: a new notice about the same thing brings the row back to the top as unread. */
  again?: boolean;
};

const TABLES = [
  `CREATE TABLE IF NOT EXISTS "notifications" (
    "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "kind" TEXT NOT NULL, "grp" TEXT NOT NULL,
    "title" TEXT NOT NULL, "body" TEXT NOT NULL DEFAULT '', "link" TEXT, "key" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL, "readAt" TIMESTAMP(3), "hiddenAt" TIMESTAMP(3),
    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "notifications_user_key" ON "notifications" ("userId", "key")`,
  `CREATE INDEX IF NOT EXISTS "notifications_user_at" ON "notifications" ("userId", "at")`,
  `CREATE INDEX IF NOT EXISTS "notifications_at" ON "notifications" ("at")`,
  // "off" is a list with a comma on both sides (",dates,messages,"), so one group can be looked up in SQL.
  `CREATE TABLE IF NOT EXISTS "notification_settings" (
    "userId" TEXT NOT NULL, "off" TEXT NOT NULL DEFAULT ',', "posts" BOOLEAN NOT NULL DEFAULT true, "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("userId"))`,
  // Step 2 (25 Dec 2026). "off" was the one switch per group of step 1: it now stands for the phone
  // until the student changes something. Times are minutes after midnight in Lagos.
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "phoneOff" TEXT`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "emailOff" TEXT NOT NULL DEFAULT ',family,'`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "quiet" BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "quietFrom" INTEGER NOT NULL DEFAULT 1260`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "quietTo" INTEGER NOT NULL DEFAULT 420`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "practice" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "practiceAt" INTEGER NOT NULL DEFAULT 1080`,
  `ALTER TABLE "notification_settings" ADD COLUMN IF NOT EXISTS "practicedOn" TEXT`,
  // What happened on the phone: NULL is waiting, then sent, off, capped or none.
  `ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "phone" TEXT`,
  `CREATE TABLE IF NOT EXISTS "channel_pauses" ("userId" TEXT NOT NULL, "slug" TEXT NOT NULL, "until" TIMESTAMP(3) NOT NULL, CONSTRAINT "channel_pauses_pkey" PRIMARY KEY ("userId", "slug"))`,
  // Jobs that must happen once (for example "dates for 3 January"), whatever restarts in between.
  `CREATE TABLE IF NOT EXISTS "notification_runs" ("run" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL, CONSTRAINT "notification_runs_pkey" PRIMARY KEY ("run"))`,
  `CREATE TABLE IF NOT EXISTS "known_sign_ins" (
    "userId" TEXT NOT NULL, "device" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL, CONSTRAINT "known_sign_ins_pkey" PRIMARY KEY ("userId", "device"))`,
];

let ready: Promise<void> | null = null;
export function ensureNotificationTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      for (const sql of TABLES) await db.$executeRawUnsafe(sql);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

export const on = () => process.env.NOTIFICATIONS !== 'off';

const COLUMNS = `"id", "userId", "kind", "grp", "title", "body", "link", "key", "at", "phone"`;
const AGAIN = `DO UPDATE SET "kind" = EXCLUDED."kind", "title" = EXCLUDED."title", "body" = EXCLUDED."body", "link" = EXCLUDED."link", "at" = EXCLUDED."at", "readAt" = NULL, "hiddenAt" = NULL,
  "phone" = CASE WHEN EXCLUDED."grp" = 'messages' AND "notifications"."readAt" IS NULL AND "notifications"."hiddenAt" IS NULL THEN "notifications"."phone" ELSE EXCLUDED."phone" END`; // one buzz per chat, until it is opened

/** Shown in the app only, never on the phone. Receipts and school codes are here because they are emailed. */
const bellOnly = (n: Notice) => ['posts', 'shortlist', 'school-code'].includes(n.kind) || (n.kind === 'payment' && n.group === 'account');

let phoneSoon: (userId: string) => void = () => undefined;
/** ./phone.ts asks to hear about each new notification. */
export const onNewNotice = (fn: (userId: string) => void) => void (phoneSoon = fn);

/** Adds one notification. Never throws and never holds up what caused it. */
export async function notify(userId: string, n: Notice, now = new Date()): Promise<boolean> {
  if (!on() || !userId) return false;
  try {
    await ensureNotificationTables();
    const added = await db.$executeRawUnsafe(
      `INSERT INTO "notifications" (${COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::timestamp, $10)
       ON CONFLICT ("userId", "key") ${n.again ? AGAIN : 'DO NOTHING'}`,
      crypto.randomUUID(),
      userId,
      n.kind,
      n.group,
      n.title.slice(0, 160),
      n.body.slice(0, 400),
      n.link ? JSON.stringify(n.link) : null,
      n.key.slice(0, 200),
      stamp(now),
      bellOnly(n) ? 'none' : null,
    );
    if (Number(added) > 0) phoneSoon(userId);
    return Number(added) > 0;
  } catch (e) {
    console.error('[notifications] could not add', n.kind, e);
    return false;
  }
}

/** The same notification for every student with a verified email. Used for national dates only. */
export async function notifyEveryStudent(n: Notice, now = new Date()): Promise<number> {
  await ensureNotificationTables();
  return Number(
    await db.$executeRawUnsafe(
      `INSERT INTO "notifications" (${COLUMNS})
       SELECT gen_random_uuid()::text, u."id", $1, $2, $3, $4, $5, $6, $7::text::timestamp, NULL FROM "User" u
       WHERE u."role"::text = 'USER' AND u."emailVerified" IS NOT NULL
       ON CONFLICT ("userId", "key") DO NOTHING`,
      n.kind,
      n.group,
      n.title,
      n.body,
      n.link ? JSON.stringify(n.link) : null,
      n.key,
      stamp(now),
    ),
  );
}

/** Times are written and compared in UTC, whatever the database's own time zone. */
export const stamp = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '');

/** True the first time it is asked for `run`, false ever after. `undo` gives it back after a failure. */
export async function claimRun(run: string, now = new Date()): Promise<boolean> {
  await ensureNotificationTables();
  return Number(await db.$executeRawUnsafe(`INSERT INTO "notification_runs" ("run", "at") VALUES ($1, $2::text::timestamp) ON CONFLICT DO NOTHING`, run, stamp(now))) > 0;
}
export const undoRun = (run: string) => db.$executeRawUnsafe(`DELETE FROM "notification_runs" WHERE "run" = $1`, run).catch(() => 0);

/** The student opened the thing itself, for example the chat: its notification is read. Never throws. */
export async function markSeen(userId: string, key: string) {
  if (!on()) return;
  try {
    await ensureNotificationTables();
    await db.$executeRawUnsafe(`UPDATE "notifications" SET "readAt" = $3::text::timestamp WHERE "userId" = $1 AND "key" = $2 AND "readAt" IS NULL`, userId, key, stamp(new Date()));
  } catch (e) {
    console.error('[notifications] could not mark', e);
  }
}

/* ----------------------------- what the app asks for ----------------------------- */

type Me = { id: string };
type Row = { id: string; kind: string; grp: Group; title: string; body: string; link: string | null; at: string; read: boolean };
const PAGE = 40;

async function unreadOf(userId: string, now = new Date()) {
  const rows = (await db.$queryRawUnsafe(
    `SELECT "grp", COUNT(*)::int AS "n" FROM "notifications" WHERE "userId" = $1 AND "readAt" IS NULL AND "hiddenAt" IS NULL AND "at" > $2::text::timestamp GROUP BY "grp"`,
    userId,
    stamp(new Date(now.getTime() - KEEP_DAYS * DAY)),
  )) as { grp: string; n: number }[];
  const groups = Object.fromEntries(rows.map((r) => [r.grp, Number(r.n)]));
  return { unread: rows.reduce((a, r) => a + Number(r.n), 0), groups };
}

/** GET /notifications/count: the number on the bell, and the channels paused for now. */
export async function unreadCountService(me: Me) {
  await ensureNotificationTables();
  const paused = (await db.$queryRawUnsafe(`SELECT "slug", to_char("until", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "until" FROM "channel_pauses" WHERE "userId" = $1 AND "until" > $2::text::timestamp`, me.id, stamp(new Date()))) as { slug: string; until: string }[];
  return ok({ ...(await unreadOf(me.id)), paused: Object.fromEntries(paused.map((p) => [p.slug, p.until])) });
}

/** POST /notifications/pause { slug, on }: a channel stays out of the 6 p.m. summary for 8 hours. */
export async function pauseChannelService(me: Me, body: Record<string, unknown>) {
  const slug = typeof body?.slug === 'string' ? body.slug.slice(0, 80) : '';
  if (!/^[\w-]+$/.test(slug)) return fail(400, 'Choose a channel.');
  await ensureNotificationTables();
  if (body.on === false) {
    await db.$executeRawUnsafe(`DELETE FROM "channel_pauses" WHERE "userId" = $1 AND "slug" = $2`, me.id, slug);
    return ok({ slug, until: null }, 'This channel is on again.');
  }
  const until = new Date(Date.now() + 8 * 60 * 60 * 1000);
  await db.$executeRawUnsafe(
    `INSERT INTO "channel_pauses" ("userId", "slug", "until") VALUES ($1, $2, $3::text::timestamp) ON CONFLICT ("userId", "slug") DO UPDATE SET "until" = EXCLUDED."until"`, me.id, slug, stamp(until));
  return ok({ slug, until: until.toISOString() }, 'Paused for 8 hours.');
}

/** GET /notifications?group=dates&before=<id>: newest first, 40 at a time. */
export async function listNotificationsService(me: Me, query: { group?: unknown; before?: unknown } = {}) {
  await ensureNotificationTables();
  const group = GROUPS.includes(query.group as Group) ? (query.group as Group) : null;
  const before = typeof query.before === 'string' && /^[\w-]{1,64}$/.test(query.before) ? query.before : null;
  const rows = (await db.$queryRawUnsafe(
    `SELECT "id", "kind", "grp", "title", "body", "link", to_char("at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at", ("readAt" IS NOT NULL) AS "read"
     FROM "notifications" n
     WHERE "userId" = $1 AND "hiddenAt" IS NULL AND "at" > $2::text::timestamp AND ($3::text IS NULL OR "grp" = $3)
       AND ($4::text IS NULL OR ("at", "id") < (SELECT b."at", b."id" FROM "notifications" b WHERE b."id" = $4 AND b."userId" = $1))
     ORDER BY "at" DESC, "id" DESC LIMIT ${PAGE + 1}`,
    me.id,
    stamp(new Date(Date.now() - KEEP_DAYS * DAY)),
    group,
    before,
  )) as Row[];
  return ok({
    ...(await unreadOf(me.id)),
    items: rows.slice(0, PAGE).map((r) => ({ id: r.id, kind: r.kind, group: r.grp, title: r.title, body: r.body, link: linkOf(r.link), at: r.at, read: !!r.read })),
    more: rows.length > PAGE,
    keptDays: KEEP_DAYS,
  });
}

function linkOf(raw: string | null) {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const idsOf = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 64).slice(0, 100) : []);

/** POST /notifications/read { ids } or { all: true, group? } */
export async function readNotificationsService(me: Me, body: Record<string, unknown>) {
  await ensureNotificationTables();
  const now = stamp(new Date());
  if (body?.all === true) {
    const group = GROUPS.includes(body.group as Group) ? (body.group as Group) : null;
    await db.$executeRawUnsafe(
      `UPDATE "notifications" SET "readAt" = $2::text::timestamp WHERE "userId" = $1 AND "readAt" IS NULL AND ($3::text IS NULL OR "grp" = $3)`, me.id, now, group);
  } else {
    const ids = idsOf(body?.ids);
    if (!ids.length) return fail(400, 'Nothing to mark as read.');
    await db.$executeRawUnsafe(`UPDATE "notifications" SET "readAt" = $2::text::timestamp WHERE "userId" = $1 AND "readAt" IS NULL AND "id" = ANY($3::text[])`, me.id, now, ids);
  }
  return ok(await unreadOf(me.id));
}

/** DELETE /notifications/:id: off the student's list. The row stays hidden, so the same notice does not come back. */
export async function removeNotificationService(me: Me, id: string) {
  await ensureNotificationTables();
  const now = stamp(new Date());
  await db.$executeRawUnsafe(`UPDATE "notifications" SET "hiddenAt" = $3::text::timestamp, "readAt" = COALESCE("readAt", $3::text::timestamp) WHERE "userId" = $1 AND "id" = $2`, me.id, String(id), now);
  return ok(await unreadOf(me.id), 'Removed');
}

/* ----------------------------- settings ----------------------------- */

export type Settings = { phone: Record<string, boolean>; email: Record<string, boolean>; posts: boolean; quiet: { on: boolean; from: number; to: number }; practice: { on: boolean; at: number } };

export async function settingsOf(userId: string): Promise<Settings> {
  const r = ((await db.$queryRawUnsafe(
    `SELECT COALESCE("phoneOff", "off") AS "phoneOff", "emailOff", "posts", "quiet", "quietFrom", "quietTo", "practice", "practiceAt" FROM "notification_settings" WHERE "userId" = $1`, userId)) as any[])[0];
  const groups = (off: string) => Object.fromEntries(OPTIONAL_GROUPS.map((g) => [g, !off.split(',').includes(g)])) as Record<string, boolean>;
  const always = { courses: true }; // even for someone who had turned it off before 26 Dec 2026
  return {
    phone: { ...groups(r?.phoneOff || ','), ...always },
    email: { ...groups(r?.emailOff ?? ',family,'), ...always, messages: false, family: false },
    posts: r?.posts !== false,
    quiet: { on: r?.quiet !== false, from: Number(r?.quietFrom ?? 1260), to: Number(r?.quietTo ?? 420) },
    practice: { on: r?.practice === true, at: Number(r?.practiceAt ?? 1080) },
  };
}

// "groups" is what the first test version of the app reads and sends: its one switch per group.
const present = (s: Settings) => ({ ...s, groups: s.phone });

/** GET /notifications/settings */
export async function notificationSettingsService(me: Me) {
  await ensureNotificationTables();
  return ok(present(await settingsOf(me.id)));
}

/**
 * PUT /notifications/settings: only what is sent changes.
 * { phone: { dates: false }, email: { dates: true }, posts, quiet: { on, from, to }, practice: { on, at } }
 */
export async function saveNotificationSettingsService(me: Me, body: Record<string, any>) {
  await ensureNotificationTables();
  const now = await settingsOf(me.id);
  const part = (v: any) => (v && typeof v === 'object' ? v : {});
  const phone = { ...part(body?.groups), ...part(body?.phone) };
  const email = part(body?.email);
  if (phone.account === false || email.account === false) return fail(400, 'Payments and security notifications are always on, to protect your account.');
  const offOf = (sent: any, had: Record<string, boolean>) => `,${OPTIONAL_GROUPS.filter((g) => (typeof sent[g] === 'boolean' ? !sent[g] : !had[g])).map((g) => `${g},`).join('')}`;
  const time = (v: unknown, had: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1440 ? (v as number) : had);
  const yes = (v: unknown, had: boolean) => (typeof v === 'boolean' ? v : had);
  const quiet = part(body?.quiet);
  const practice = part(body?.practice);
  const from = time(quiet.from, now.quiet.from);
  const to = time(quiet.to, now.quiet.to);
  if (from === to) return fail(400, 'Quiet time needs a different start and end.');
  await db.$executeRawUnsafe(
    `INSERT INTO "notification_settings" ("userId", "phoneOff", "emailOff", "posts", "quiet", "quietFrom", "quietTo", "practice", "practiceAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6::text::int, $7::text::int, $8, $9::text::int, $10::text::timestamp)
     ON CONFLICT ("userId") DO UPDATE SET "phoneOff" = EXCLUDED."phoneOff", "emailOff" = EXCLUDED."emailOff", "posts" = EXCLUDED."posts", "quiet" = EXCLUDED."quiet",
       "quietFrom" = EXCLUDED."quietFrom", "quietTo" = EXCLUDED."quietTo", "practice" = EXCLUDED."practice", "practiceAt" = EXCLUDED."practiceAt", "updatedAt" = EXCLUDED."updatedAt"`,
    me.id,
    offOf(phone, now.phone),
    offOf(email, now.email),
    yes(body?.posts, now.posts),
    yes(quiet.on, now.quiet.on),
    String(from),
    String(to),
    yes(practice.on, now.practice.on),
    String(time(practice.at, now.practice.at)),
    stamp(new Date()),
  );
  return ok(present(await settingsOf(me.id)), 'Saved');
}
