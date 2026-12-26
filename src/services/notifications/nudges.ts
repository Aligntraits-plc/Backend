import jwt from 'jsonwebtoken';
import { db } from '../../config/db';
import { ensureGrowthTables } from '../growthTables';
import { sendMail } from '../mailServices';
import { siteUrl } from '../rolesMail';
import { lagosDay, longDay } from './events';
import { ensurePhoneTables, phoneReaches } from './phone';
import { notify, saveNotificationSettingsService, settingsOf, stamp } from './store';

/*
  Bringing students back to practise (approved design, 26 Dec 2026). Once a day, at 5 p.m. in Lagos.

  - Phone alerts on: one alert after 7 days away, once a week at most.
  - Phone alerts off, or no app: one email after 14 days away, once every 2 weeks at most. It lists
    unread messages and the next closing date, because messages have no email of their own.
  - Three in a row with no visit and it stops, until the student comes back by themselves.
  - Someone away for more than 45 days is left alone. So the first run never writes to old accounts.
  - "Workshops and practice" in Notification settings switches either one off, and the email has a link.

  NUDGES=off stops all of it. NUDGE_EMAILS_PER_DAY (80 when not set) keeps the email cost known.
  Table (made here when missing): student_nudges. "inRow" starts again after each visit.
*/

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const IN_ROW = 3;
const PHONE_AFTER = 7;
const EMAIL_AFTER = 14;
const GONE_AFTER = 45;
const perDay = () => Math.max(0, Number(process.env.NUDGE_EMAILS_PER_DAY ?? 80) || 0);
export const nudgesOn = () => process.env.NUDGES !== 'off';

let ready: Promise<void> | null = null;
function ensureTable() {
  if (!ready) {
    ready = (async () => {
      await ensurePhoneTables();
      await ensureGrowthTables(); // user_last_seen and exam_attempts
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "student_nudges" (
        "userId" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL, "how" TEXT NOT NULL, "inRow" INTEGER NOT NULL, CONSTRAINT "student_nudges_pkey" PRIMARY KEY ("userId"))`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

type Away = { id: string; email: string; firstname: string | null; verified: boolean; seen: string; nudged: string | null; inRow: number };

/** Runs once a day. Returns how many went to phones and how many by email. */
export async function nudgeStudents(now = new Date(), gapMs = 550) {
  const out = { phone: 0, email: 0 };
  if (!nudgesOn()) return out;
  await ensureTable();
  // A few hours of room, so "a week" does not slip to eight days because of the minute it ran.
  const days = (n: number) => stamp(new Date(now.getTime() - n * DAY + 6 * HOUR));
  const rows = (await db.$queryRawUnsafe(
    `SELECT u."id", u."email", u."firstname", (u."emailVerified" IS NOT NULL) AS "verified",
       to_char(l."at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "seen", to_char(n."at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "nudged", COALESCE(n."inRow", 0)::int AS "inRow"
     FROM "User" u JOIN "user_last_seen" l ON l."userId" = u."id" LEFT JOIN "student_nudges" n ON n."userId" = u."id"
     WHERE u."role"::text = 'USER' AND l."at" <= $1::text::timestamp AND l."at" > $2::text::timestamp AND (n."at" IS NULL OR n."at" <= $1::text::timestamp OR n."at" < l."at")
     ORDER BY l."at" LIMIT 5000`,
    days(PHONE_AFTER),
    days(GONE_AFTER),
  )) as Away[];
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const some = async (sql: string) => new Set(((await db.$queryRawUnsafe(sql, ids).catch(() => [])) as { userId: string }[]).map((r) => r.userId));
  const practised = await some(`SELECT DISTINCT "userId" FROM "exam_attempts" WHERE "userId" = ANY($1::text[]) AND "finishedAt" IS NOT NULL`);
  const leaving = await some(`SELECT "userId" FROM "account_deletions" WHERE "userId" = ANY($1::text[]) AND "status" = 'pending'`);

  for (const r of rows) {
    if (leaving.has(r.id)) continue;
    const back = !r.nudged || new Date(r.seen) > new Date(r.nudged); // they came back since the last one
    const inRow = back ? 0 : Number(r.inRow);
    if (inRow >= IN_ROW) continue;
    try {
      const s = await settingsOf(r.id);
      const words = practised.has(r.id)
        ? { title: 'Your weak topics are waiting', body: '15 questions, about 10 minutes. Come and practise.' }
        : { title: 'Try a practice exam today', body: 'JAMB style questions, timed like the real exam.' };

      if (await phoneReaches(r.id, 'practice', s, now)) {
        if (s.practice.on) continue; // they already get a reminder every day, at the time they chose
        await remember(r.id, 'phone', inRow + 1, now);
        if (await notify(r.id, { kind: 'nudge', group: 'practice', ...words, link: { to: 'practice' }, key: 'nudge', again: true }, now)) out.phone += 1;
        continue;
      }
      const away = Math.floor((now.getTime() - new Date(r.seen).getTime()) / DAY + 0.25);
      const last = r.nudged && !back ? (now.getTime() - new Date(r.nudged).getTime()) / DAY + 0.25 : EMAIL_AFTER;
      if (!r.verified || !r.email || !s.email.practice || away < EMAIL_AFTER || last < EMAIL_AFTER || out.email >= perDay()) continue;
      // Written down first: a crash in between must not send it twice.
      await remember(r.id, 'email', inRow + 1, now);
      const sent = await sendMail(await comeBack(r, practised.has(r.id), away, now));
      if (sent?.ok) out.email += 1;
      if (gapMs) await new Promise((done) => setTimeout(done, gapMs)); // stay under the email provider's rate limit
    } catch (e) {
      console.error('[nudges]', e);
    }
  }
  return out;
}

const remember = (userId: string, how: string, inRow: number, now: Date) =>
  db.$executeRawUnsafe(
    `INSERT INTO "student_nudges" ("userId", "at", "how", "inRow") VALUES ($1, $2::text::timestamp, $3, $4::text::int)
     ON CONFLICT ("userId") DO UPDATE SET "at" = EXCLUDED."at", "how" = EXCLUDED."how", "inRow" = EXCLUDED."inRow"`, userId, stamp(now), how, String(inRow));

/* ----------------------------- the email ----------------------------- */

const NUMBERS: Record<number, string> = { 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six' };

export async function comeBack(u: { id: string; email: string; firstname: string | null }, practised: boolean, away: number, now: Date) {
  const waiting = (await db.$queryRawUnsafe(
    `SELECT "kind", COUNT(*)::int AS "n" FROM "notifications" WHERE "userId" = $1 AND "grp" = 'messages' AND "kind" IN ('team', 'chat') AND "readAt" IS NULL AND "hiddenAt" IS NULL GROUP BY "kind"`, u.id)) as { kind: string; n: number }[];
  const has = (kind: string) => Number(waiting.find((w) => w.kind === kind)?.n || 0);
  const chats = has('chat');
  const from = [has('team') ? 'the AlignTraits team' : '', chats ? `${chats} ${chats === 1 ? 'classmate' : 'classmates'}` : ''].filter(Boolean);
  const next = ((await db.$queryRawUnsafe(
    `SELECT "title", to_char("startsAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at" FROM "community_events"
     WHERE "kind"::text = 'DEADLINE' AND "status"::text = 'SCHEDULED' AND "startsAt" > $1::text::timestamp AND "startsAt" < $2::text::timestamp ORDER BY "startsAt" LIMIT 1`,
    stamp(now), stamp(new Date(now.getTime() + 21 * DAY))).catch(() => [])) as { title: string; at: string }[])[0];
  const weeks = Math.floor(away / 7);
  return {
    recipients: [u.email] as [string],
    subject: practised ? '10 minutes of practice today?' : 'Try a JAMB style practice exam',
    templateName: 'communityNotice',
    templateInfo: {
      label: 'Practice exams',
      name: (u.firstname || '').trim() || 'there',
      headline: practised ? 'Your weak topics are waiting' : 'Your first practice exam is ready',
      lines: [
        `It has been ${NUMBERS[weeks] || weeks} weeks since your last visit. ${practised ? 'Pick one subject and answer 15 questions. It takes about 10 minutes.' : 'Pick one subject and see where you stand. Questions are written in the JAMB style and timed like the real exam.'}`,
      ],
      details: [
        ...(from.length ? [{ label: 'Unread messages', value: `From ${from.join(' and ')}` }] : []),
        ...(next ? [{ label: 'Coming up', value: `${next.title}, ${longDay(new Date(next.at))}` }] : []),
      ],
      ctaLabel: 'Start practising',
      ctaUrl: `${siteUrl()}/dashboard/workshop/practice`,
      secondaryLabel: '',
      secondaryUrl: '',
      footer: 'You get this at most once every two weeks, only when you have been away.',
      footerLinkUrl: `${(process.env.API_URL || 'https://api.aligntraits.com/api/v1').replace(/\/+$/, '')}/notifications/stop-emails?t=${encodeURIComponent(jwt.sign({ sub: u.id, stop: 'practice' }, process.env.JWT_SECRET as string))}`,
      footerLinkLabel: 'Stop these emails',
    },
  };
}

const page = (h: string, p: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h}</title></head><body style="margin:0;padding:40px 20px;background:#f2f5f9;font-family:Arial,Helvetica,sans-serif;color:#002650"><div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #dbe4ee;border-radius:12px;padding:28px"><h1 style="margin:0 0 12px;font-size:22px;color:#004085">${h}</h1><p style="margin:0;font-size:15px;line-height:24px">${p}</p></div></body></html>`;

/** GET /notifications/stop-emails?t= : "Stop these emails", without signing in. */
export async function stopEmailsPage(t: unknown): Promise<{ status: number; html: string }> {
  let id = '';
  try {
    const p = jwt.verify(String(t || ''), process.env.JWT_SECRET as string) as { sub?: string; stop?: string };
    if (p.stop === 'practice' && p.sub) id = p.sub;
  } catch {
    // told below
  }
  if (!id) return { status: 400, html: page('This link is not valid', 'Please email support@aligntraits.com and we will stop the emails for you.') };
  await saveNotificationSettingsService({ id }, { email: { practice: false } });
  return { status: 200, html: page('You will not get these emails any more', 'You can switch them on again in the AlignTraits app, under Notifications in Profile and settings.') };
}

/** The day this is about, for the run's name. */
export const nudgeRun = (now: Date) => `nudges:${lagosDay(now)}`;
