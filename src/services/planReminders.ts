import cron from 'node-cron';
import jwt from 'jsonwebtoken';
import { db } from '../config/db';
import { ensureFinanceTables } from './finance/paystackData';
import { sendMail } from './mailServices';
import { mailFor } from './notifications/backup';
import { siteUrl } from './rolesMail';

/*
  "Your plan ends in 7 days" (approved design, 23 Dec 2026). Plans do not renew by themselves.

  - Two emails: when 7 days or fewer are left, and on the day before (or the last day).
  - The email goes to whoever paid. When a parent paid, the parent gets it with a link to extend the
    plan on the shared report, and the student sees the notice on the dashboard only.
  - Students on a school code get none: their school handles the plan.
  - Each email is claimed in the database first, so it goes out once. A failed one is tried again.
*/

const DAY = 24 * 60 * 60 * 1000;
const TZ = 'Africa/Lagos';
const PER_DAY = Math.max(0, Number(process.env.PLAN_REMINDERS_PER_DAY ?? 80) || 0);
const lagosDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d); // YYYY-MM-DD
const longDay = (d: Date, year = true) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', ...(year ? { year: 'numeric' as const } : {}) }).format(d).replace(',', '');
/** Days left by the calendar in Lagos: 0 on the last day. */
export const daysLeft = (ends: Date, now = new Date()) => Math.round((Date.parse(lagosDay(ends)) - Date.parse(lagosDay(now))) / DAY);
const inDays = (n: number) => (n <= 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);

let ready: Promise<void> | null = null;
export function ensureReminderTable() {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "plan_reminders" (
          "userId" TEXT NOT NULL, "endsOn" TEXT NOT NULL, "stage" TEXT NOT NULL, "to" TEXT NOT NULL,
          "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "plan_reminders_pkey" PRIMARY KEY ("userId", "endsOn", "stage"))`,
      )
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

/** The parent's email when a parent made the student's last payment, else null. */
async function parentWhoPaid(userId: string): Promise<string | null> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT f."paidBy", f."email" FROM "Transaction" t LEFT JOIN "finance_payments" f ON f."reference" = t."reference"
     WHERE t."userId" = $1 AND t."status"::text = 'SUCCESS' AND t."paymentPlan"::text IN ('QUARTERLY', 'YEARLY') ORDER BY t."createdAt" DESC LIMIT 1`,
    userId,
  )) as { paidBy: string | null; email: string | null }[];
  return rows[0]?.paidBy === 'parent' && rows[0].email ? rows[0].email : null;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = false;

export async function runPlanReminders(now = new Date(), gapMs = 600) {
  if (running || !PER_DAY) return 0;
  running = true;
  let sent = 0;
  try {
    await Promise.all([ensureReminderTable(), ensureFinanceTables()]);
    const today = ((await db.$queryRawUnsafe(`SELECT COUNT(*)::int AS "n" FROM "plan_reminders" WHERE "sentAt" > CURRENT_TIMESTAMP - INTERVAL '24 hours'`)) as { n: number }[])[0].n;
    const due = await db.user.findMany({
      // Old monthly plans are left out: no one has one, and Paystack renewed those by itself.
      where: { payment_plan: { in: ['QUARTERLY', 'YEARLY'] as any }, payment_plan_expires_at: { gt: now, lt: new Date(now.getTime() + 8 * DAY) } },
      orderBy: { payment_plan_expires_at: 'asc' },
      take: 1000,
      select: { id: true, firstname: true, email: true, payment_plan_expires_at: true },
    });
    const leaving = new Set(((await db.$queryRawUnsafe(`SELECT "userId" FROM "account_deletions" WHERE "status" = 'pending'`).catch(() => [])) as { userId: string }[]).map((r) => r.userId));
    for (const u of due) {
      if (today + sent >= PER_DAY) break;
      const ends = u.payment_plan_expires_at as Date;
      const left = daysLeft(ends, now);
      if (left > 7 || leaving.has(u.id)) continue;
      const parent = await parentWhoPaid(u.id);
      const to = parent || u.email;
      if (!to) continue;
      const key = [u.id, lagosDay(ends), left <= 1 ? 'last' : 'week'];
      const claimed = await db.$executeRawUnsafe(`INSERT INTO "plan_reminders" ("userId", "endsOn", "stage", "to") VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, ...key, to);
      if (!claimed) continue;
      let good = false;
      try {
        const r: any = parent
          ? await sendMail(forParent(to, u, ends, left))
          : await mailFor({ userId: u.id, group: 'account', key: `plan:${lagosDay(ends)}:${left <= 1 ? 'last' : 'week'}`, by: ends })(forStudent(to, u, ends, left));
        good = !!r?.ok;
      } catch (e) {
        console.error('Plan reminder failed:', e);
      }
      if (good) sent += 1;
      else await db.$executeRawUnsafe(`DELETE FROM "plan_reminders" WHERE "userId" = $1 AND "endsOn" = $2 AND "stage" = $3`, ...key);
      await pause(gapMs);
    }
  } finally {
    running = false;
  }
  return sent;
}

type Student = { id: string; firstname: string | null };
const TEMPLATE = 'planReminder';

function forStudent(to: string, u: Student, ends: Date, left: number) {
  return {
    recipients: [to] as [string],
    subject: `Your AlignTraits plan ends on ${longDay(ends, false)}`,
    templateName: TEMPLATE,
    templateInfo: {
      preview: 'Your results and saved courses stay on your account.',
      headline: `Your plan ends ${inDays(left)}`,
      name: (u.firstname || '').trim() || 'there',
      intro: 'Your plan ends on',
      day: longDay(ends),
      keep: 'your results, personality report, careers and saved courses.',
      keepLabel: 'You keep:',
      lose: 'your chances of admission, full course matches and practice exams, until you have a plan again.',
      loseLabel: 'You lose access to:',
      more: 'To carry on without a break, extend your plan. The new time is added to what you have left.',
      url: `${siteUrl()}/dashboard/settings/subscription?tab=plans`,
      button: 'Extend my plan',
      footer: 'You get this because you have a plan on AlignTraits. Questions? support@aligntraits.com',
    },
  };
}

function forParent(to: string, u: Student, ends: Date, left: number) {
  const first = (u.firstname || '').trim().split(/\s+/)[0] || 'Your child';
  const token = jwt.sign({ sub: u.id, purpose: 'parent_report' }, process.env.JWT_SECRET as string, { expiresIn: '30d' });
  return {
    recipients: [to] as [string],
    subject: `${first}'s AlignTraits plan ends on ${longDay(ends, false)}`,
    templateName: TEMPLATE,
    templateInfo: {
      preview: `${first}'s results and saved courses stay on the account.`,
      headline: `${first}'s plan ends ${inDays(left)}`,
      name: '',
      intro: `The plan you paid for ${first} ends on`,
      day: longDay(ends),
      keep: 'the results, personality report, careers and saved courses.',
      keepLabel: `${first} keeps:`,
      lose: 'chances of admission, full course matches and practice exams, until there is a plan again.',
      loseLabel: `${first} loses access to:`,
      more: 'To carry on without a break, extend the plan. The new time is added to what is left.',
      url: `${siteUrl()}/report/${token}?extend=1`,
      button: 'Extend the plan',
      footer: `You get this because you paid for ${first}'s plan on AlignTraits. Questions? support@aligntraits.com`,
    },
  };
}

/** Every hour from 9 a.m. to 6 p.m. in Lagos. PLAN_REMINDERS=off stops these emails. */
export function startPlanReminders() {
  if (process.env.PLAN_REMINDERS === 'off') return;
  ensureReminderTable().catch((e) => console.error('[plan reminders] table:', e));
  cron.schedule(
    '10 9-18 * * *',
    () => {
      runPlanReminders()
        .then((n) => n && console.log(`Plan reminders sent: ${n}`))
        .catch((e) => console.error('[plan reminders]', e));
    },
    { timezone: TZ },
  );
}
