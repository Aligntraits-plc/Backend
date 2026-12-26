import cron from 'node-cron';
import { db } from '../../config/db';
import { closingDates, courseBefore, realChanges, type CourseRow } from '../admission/courseChangePage';
import { courseSelect } from '../admission/coursePageService';
import { CLOSING_DATE, ensureCourseChangeTables } from '../automation/courseChanges';
import { displayName } from '../communityRules';
import { ensureCommunityTables } from '../communityTables';
import { daysLeft } from '../planReminders';
import { ensureRolesTables } from '../rolesTables';
import { sendDueBackups } from './backup';
import { eventKey, lagosDay, longDay } from './events';
import { nudgeRun, nudgeStudents } from './nudges';
import { ensurePhoneTables, practiceReminders, sweepPhones } from './phone';
import { claimRun, KEEP_DAYS, notify, notifyEveryStudent, on, stamp, undoRun } from './store';

/*
  The timed notifications. One tick every 5 minutes does whatever is due, and each job is claimed
  in the database, so it happens once even if the server restarts at that moment.

    any time   saved courses that changed (at least 5 minutes ago, so a bulk upload is one notice)
    9 a.m.     national dates 7 days and 1 day ahead, plans that end, and on Mondays a shortlist
               with an empty tier
    5 p.m.     a nudge to practise for students who have been away (./nudges.ts)
    6 p.m.     one summary of new channel posts
    every 5    phone alerts that waited, practice reminders, and emails for alerts nobody opened
  Times are Lagos times. NOTIFICATIONS=off stops everything.
*/

const DAY = 24 * 60 * 60 * 1000;
const TZ = 'Africa/Lagos';
const hourOf = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(d)) % 24;
const isMonday = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long' }).format(d) === 'Monday';

/** Runs a job once. When it fails it is tried again on the next tick. */
async function once(run: string, now: Date, job: () => Promise<unknown>) {
  if (!(await claimRun(run, now))) return;
  try {
    await job();
  } catch (e) {
    await undoRun(run);
    throw e;
  }
}

/* ---------------- Dates ---------------- */

/** Deadlines everyone cares about: "7 days left", then "Last day tomorrow" or "Last day today". */
export async function dateNotices(now = new Date()) {
  await ensureCommunityTables();
  const events = (await db.$queryRawUnsafe(
    `SELECT "id", "title", "kind"::text AS "kind", to_char("startsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt" FROM "community_events"
     WHERE "kind"::text = 'DEADLINE' AND "status"::text = 'SCHEDULED' AND "startsAt" > $1::text::timestamp AND "startsAt" < $2::text::timestamp ORDER BY "startsAt" LIMIT 50`,
    stamp(new Date(now.getTime() - DAY)),
    stamp(new Date(now.getTime() + 8 * DAY)),
  )) as { id: string; title: string; kind: string; startsAt: string }[];
  let n = 0;
  for (const row of events) {
    const e = { ...row, startsAt: new Date(row.startsAt) };
    const left = daysLeft(e.startsAt, now);
    if (left > 7) continue;
    const opens = /\bopens?\b/i.test(e.title); // "UTME registration opens" is told on the day only
    // It can open at midnight, so earlier today counts. A closing time that has passed does not.
    if (opens ? left !== 0 : e.startsAt <= now) continue;
    const stage = opens ? 'open' : left <= 1 ? 'last' : 'week';
    n += await notifyEveryStudent(
      {
        kind: 'deadline', group: 'dates', link: { to: 'event', id: e.id }, key: eventKey(e, stage),
        title: opens ? 'Open today' : left === 0 ? 'Last day today' : left === 1 ? 'Last day tomorrow' : `${left} days left`,
        body: opens ? `${e.title}.` : `${e.title}, ${longDay(e.startsAt)}.`,
      },
      now,
    );
  }
  return n;
}

/* ---------------- Plans ---------------- */

/** Every student with a paid plan, also when a parent paid (the parent gets the email). */
export async function planNotices(now = new Date()) {
  const due = (await db.$queryRawUnsafe(
    `SELECT "id", to_char("payment_plan_expires_at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "ends" FROM "User"
     WHERE "payment_plan"::text IN ('QUARTERLY', 'YEARLY') AND "payment_plan_expires_at" > $1::text::timestamp AND "payment_plan_expires_at" < $2::text::timestamp`,
    stamp(now),
    stamp(new Date(now.getTime() + 8 * DAY)),
  )) as { id: string; ends: string }[];
  let n = 0;
  for (const u of due) {
    const ends = new Date(u.ends);
    const left = daysLeft(ends, now);
    if (left > 7) continue;
    const added = await notify(
      u.id,
      {
        kind: 'plan-ends', group: 'account', link: { to: 'billing' }, key: `plan:${lagosDay(ends)}:${left <= 1 ? 'last' : 'week'}`,
        title: `Your plan ends ${left <= 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`}`,
        body: 'It does not renew by itself. New time is added to what is left.',
      },
      now,
    );
    if (added) n += 1;
  }
  return n;
}

/* ---------------- Shortlist ---------------- */

const TIERS = [['safety', 'Safety net'], ['realistic', 'Realistic match'], ['reach', 'Reach']] as const;

/** Students with a plan who saved one or two of the three tiers. Not repeated while unread or once removed. */
export async function shortlistNotices(now = new Date()) {
  await ensureRolesTables();
  const rows = (await db.$queryRawUnsafe(
    `SELECT i."userId", STRING_AGG(DISTINCT i."tier", ',') AS "tiers" FROM "shortlist_items" i JOIN "User" u ON u."id" = i."userId"
     WHERE u."role"::text = 'USER' AND u."payment_plan" IS NOT NULL AND u."payment_plan_expires_at" > $1::text::timestamp
       AND NOT EXISTS (SELECT 1 FROM "notifications" n WHERE n."userId" = i."userId" AND n."key" = 'shortlist' AND (n."readAt" IS NULL OR n."hiddenAt" IS NOT NULL))
     GROUP BY i."userId" HAVING COUNT(DISTINCT i."tier") BETWEEN 1 AND 2`,
    stamp(now),
  )) as { userId: string; tiers: string }[];
  for (const r of rows) {
    const has = r.tiers.split(',');
    const missing = TIERS.find(([t]) => !has.includes(t));
    if (!missing) continue;
    await notify(r.userId, { kind: 'shortlist', group: 'courses', title: `Your shortlist has no ${missing[1]}`, body: 'See the courses that fit, so you have one of each.', link: { to: 'my-courses' }, key: 'shortlist', again: true }, now);
  }
  return rows.length;
}

/* ---------------- Channel posts ---------------- */

/** One line for the day, however many channels have new posts. */
export async function postNotices(now = new Date()) {
  await ensureCommunityTables();
  const rows = (await db.$queryRawUnsafe(
    `SELECT m."userId", c."slug", c."name", COUNT(*)::int AS "n", ARRAY_AGG(DISTINCT p."userId") AS "by"
     FROM "community_memberships" m
     JOIN "community_channels" c ON c."id" = m."channelId" AND c."archived" = false
     JOIN "community_messages" p ON p."channelId" = m."channelId" AND p."userId" <> m."userId" AND p."deletedAt" IS NULL AND p."hidden" = false
       AND p."createdAt" > m."lastReadAt" AND p."createdAt" > $1::text::timestamp AND p."createdAt" <= $2::text::timestamp
     WHERE NOT EXISTS (SELECT 1 FROM "notification_settings" s WHERE s."userId" = m."userId" AND s."posts" = false)
       AND NOT EXISTS (SELECT 1 FROM "channel_pauses" z WHERE z."userId" = m."userId" AND z."slug" = c."slug" AND z."until" > $2::text::timestamp)
     GROUP BY m."userId", c."slug", c."name"`,
    stamp(new Date(now.getTime() - DAY)),
    stamp(now),
  )) as { userId: string; slug: string; name: string; n: number; by: string[] }[];
  if (!rows.length) return 0;
  const people = (await db.$queryRawUnsafe(`SELECT "id", "firstname", "lastname" FROM "User" WHERE "id" = ANY($1::text[])`, [...new Set(rows.flatMap((r) => r.by))])) as { id: string; firstname: string; lastname: string }[];
  const nameOf = new Map(people.map((p) => [p.id, displayName(p)]));
  const byUser = new Map<string, typeof rows>();
  for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) || []), r]);
  for (const [userId, list] of byUser) {
    list.sort((a, b) => b.n - a.n);
    const total = list.reduce((a, r) => a + Number(r.n), 0);
    const count = `${total} new ${total === 1 ? 'post' : 'posts'}`;
    const one = list.length === 1;
    const names = one ? list[0].by.map((id) => nameOf.get(id)).filter(Boolean) : [];
    const more = names.length - 2;
    await notify(
      userId,
      {
        kind: 'posts', group: 'messages', key: 'posts', again: true,
        title: one ? `${count} in #${list[0].slug}` : `${count} in your channels`,
        body: one ? (more > 0 ? `${names.slice(0, 2).join(', ')} and ${more} ${more === 1 ? 'other' : 'others'}` : names.join(' and ')) : list.slice(0, 3).map((r) => `#${r.slug}`).join(', '),
        link: one ? { to: 'channel', slug: list[0].slug } : { to: 'community' },
      },
      now,
    );
  }
  return byUser.size;
}

/* ---------------- Saved courses that changed ---------------- */

const TITLE: Record<string, string> = {
  cutOff: 'A saved course has a new cut-off', price: 'A saved course has a new fee', acceptanceFee: 'A saved course has a new acceptance fee',
  utmeSubjects: 'A saved course has new UTME subjects', olevel: "A saved course has new O'level requirements", [CLOSING_DATE]: 'A saved course has a new closing date',
};
const NEXT: Record<string, string> = { cutOff: 'See what it does to your chance.', utmeSubjects: 'See what it does to your chance.', olevel: 'See what it does to your chance.' };

/** Told to students who saved the course or track it, when that was before the change. */
export async function courseChangeNotices(now = new Date()) {
  await ensureCourseChangeTables();
  const waiting = (await db.$queryRawUnsafe(
    `SELECT "id", "courseId", "before", to_char("changedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at" FROM "course_changes"
     WHERE "toldAt" IS NULL AND "before" IS NOT NULL AND "changedAt" > $1::text::timestamp ORDER BY "changedAt" DESC LIMIT 5000`,
    stamp(new Date(now.getTime() - 3 * DAY)),
  )) as { id: string; courseId: string; before: string; at: string }[];
  // Wait until the course has been quiet for 5 minutes: several edits in a row are one change.
  const busy = new Set(waiting.filter((w) => new Date(w.at).getTime() > now.getTime() - 5 * 60 * 1000).map((w) => w.courseId));
  const rows = waiting.filter((w) => !busy.has(w.courseId));
  if (!rows.length) return 0;
  await ensureRolesTables();
  const byCourse = new Map<string, typeof rows>();
  for (const r of rows) byCourse.set(r.courseId, [...(byCourse.get(r.courseId) || []), r]);
  const ids = [...byCourse.keys()];
  const saved = (await db.$queryRawUnsafe(
    `SELECT "userId", "courseId", to_char(MIN("since"), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "since" FROM (
       SELECT "userId", "courseId", "createdAt" AS "since" FROM "shortlist_items" WHERE "courseId" = ANY($1::text[])
       UNION ALL SELECT "userId", "courseId", "createdAt" FROM "student_applications" WHERE "courseId" = ANY($1::text[])
     ) x GROUP BY "userId", "courseId"`,
    ids,
  )) as { userId: string; courseId: string; since: string }[];
  const wanted = [...new Set(saved.map((s) => s.courseId))];
  const [courses, closing] = await Promise.all([wanted.length ? db.course.findMany({ where: { id: { in: wanted } }, select: courseSelect }) : [], closingDates(wanted)]);
  const facts = new Map<string, { title: string; school: string; changed: string[]; first: string }>();
  for (const c of courses as CourseRow[]) {
    const list = byCourse.get(c.id)!; // newest first
    const live = { ...c, closesOn: closing.get(c.id) ?? null };
    const changed = realChanges(courseBefore(live, list), live);
    if (changed.length) facts.set(c.id, { title: c.title, school: c.university.name, changed, first: list[list.length - 1].at });
  }
  const byUser = new Map<string, string[]>();
  for (const s of saved) if (facts.has(s.courseId) && s.since < facts.get(s.courseId)!.first) byUser.set(s.userId, [...(byUser.get(s.userId) || []), s.courseId]);
  for (const [userId, list] of byUser) {
    if (list.length > 2) {
      await notify(userId, { kind: 'course-change', group: 'courses', title: `${list.length} of your saved courses changed`, body: 'Cut-offs, fees or requirements. See your courses again.', link: { to: 'my-courses' }, key: `changes:${rows[0].id}` }, now);
      continue;
    }
    for (const id of list) {
      const f = facts.get(id)!;
      const single = f.changed.length === 1 ? f.changed[0] : f.changed.includes('cutOff') ? 'cutOff' : '';
      await notify(
        userId,
        {
          kind: 'course-change', group: 'courses', key: `change:${id}`, again: true, link: { to: 'course-change', courseId: id, since: await firstUnseen(userId, id, f.first) },
          title: single ? TITLE[single] : 'A saved course has changed', body: `${f.title}, ${f.school}. ${NEXT[single] || 'See what is new.'}`,
        },
        now,
      );
    }
  }
  await db.$executeRawUnsafe(`UPDATE "course_changes" SET "toldAt" = $2::text::timestamp WHERE "id" = ANY($1::text[])`, rows.map((r) => r.id), stamp(now));
  return byUser.size;
}

/** An unread notice about the same course starts from its own first change, so nothing is skipped. */
async function firstUnseen(userId: string, courseId: string, first: string) {
  const old = ((await db.$queryRawUnsafe(`SELECT "link" FROM "notifications" WHERE "userId" = $1 AND "key" = $2 AND "readAt" IS NULL AND "hiddenAt" IS NULL`, userId, `change:${courseId}`)) as { link: string | null }[])[0];
  try {
    const since = old?.link ? String(JSON.parse(old.link).since || '') : '';
    return since && since < first ? since : first;
  } catch {
    return first;
  }
}

/* ---------------- The clock ---------------- */

async function tidy(now: Date) {
  await db.$executeRawUnsafe(`DELETE FROM "notifications" WHERE "at" < $1::text::timestamp`, stamp(new Date(now.getTime() - KEEP_DAYS * DAY)));
  await db.$executeRawUnsafe(`DELETE FROM "channel_pauses" WHERE "until" < $1::text::timestamp`, stamp(now));
  await db.$executeRawUnsafe(`DELETE FROM "phone_days" WHERE "day" < $1`, lagosDay(new Date(now.getTime() - 3 * DAY)));
  await db.$executeRawUnsafe(`DELETE FROM "phone_devices" WHERE "seenAt" < $1::text::timestamp`, stamp(new Date(now.getTime() - KEEP_DAYS * DAY)));
  await db.$executeRawUnsafe(`DELETE FROM "notification_runs" WHERE "at" < $1::text::timestamp`, stamp(new Date(now.getTime() - 90 * DAY)));
}

let running = false;
export async function notificationTick(now = new Date()) {
  if (running || !on()) return;
  running = true;
  const safely = (what: string, job: Promise<unknown>) => job.catch((e) => console.error(`[notifications] ${what}:`, e));
  try {
    await ensurePhoneTables();
    const day = lagosDay(now);
    const hour = hourOf(now);
    await safely('course changes', courseChangeNotices(now));
    if (hour >= 9 && hour < 21) {
      await safely('dates', once(`dates:${day}`, now, () => dateNotices(now)));
      await safely('plans', once(`plans:${day}`, now, () => planNotices(now)));
      if (isMonday(now)) await safely('shortlist', once(`shortlist:${day}`, now, () => shortlistNotices(now)));
    }
    if (hour >= 17 && hour < 21) await safely('nudges', once(nudgeRun(now), now, () => nudgeStudents(now)));
    if (hour >= 18 && hour < 21) await safely('posts', once(`posts:${day}`, now, () => postNotices(now)));
    // After the jobs above, so everything found at 9 a.m. is one alert.
    await safely('phones', sweepPhones(now));
    await safely('practice', practiceReminders(now));
    await safely('emails', sendDueBackups(now));
    await safely('tidy', once(`tidy:${day}`, now, () => tidy(now)));
  } finally {
    running = false;
  }
}

export function startNotifications() {
  if (!on()) return;
  ensurePhoneTables().catch((e) => console.error('[notifications] tables:', e));
  cron.schedule('*/5 * * * *', () => {
    notificationTick().catch((e) => console.error('[notifications]', e));
  });
}
