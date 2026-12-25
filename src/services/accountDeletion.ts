import { deletePhotoFile, photoFileOf } from './profilePhotoService';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { db } from '../config/db';
import { fail, ok } from './communityRules';
import { isAdmin, isSuperAdmin } from './roles';
import { sendNotice, siteUrl } from './rolesMail';
import { noteActivity, staffStudentIds } from './teamActivity';
import { accountClosing } from './notifications/events';
import { markSeen } from './notifications/store';

/*
  Deleting an account (22 Dec 2026).

  A student deletes their own account in Settings, Password and security. It is deleted
  3 days later unless they tap Keep my account; until then everything works as usual and a
  banner shows on every page. Two emails: "will be deleted" and "has been deleted".

  Admins see a pending deletion on the student's profile and can cancel it (for example
  when a parent calls). Super admins can delete a student's account straight away, with a
  reason and the student's email typed to confirm. Both show in Team, Activity.

  What deleting does:
  - Payment records are kept, without the name or email: they move to one shared
    "Deleted student" account. So do referral records that partners are paid for.
  - Community posts stay and show as "Deleted student" (the same shared account).
  - Everything else that belongs to the student is deleted: results, reports, matches,
    saved courses, applications, profile, guardians, school link, private chats and
    Team messages. Parent report links stop working because the report is gone.
  - The deletion record keeps only the account id, dates, who asked and the reason.

  Only student accounts can be deleted this way. Staff who are also students must be
  removed from the team first.
*/

export const GRACE_DAYS = 3;
const DAY = 24 * 60 * 60 * 1000;
export const DELETED_ID = 'deleted-student';
const DELETED_EMAIL = 'deleted-student@aligntraits.invalid';
const PROTECTED = new Set([DELETED_ID, 'ally-aligntraits']);
export const DELETE_REASONS = ['Asked by the student', 'Asked by a parent', 'Duplicate account', 'Test account', 'Broke the Community rules', 'Other'] as const;

/** Records kept after a deletion, moved to the shared "Deleted student" account. */
const KEEP: [string, string][] = [
  ['Transaction', 'userId'],
  ['partner_referrals', 'userId'],
  ['ambassador_referrals', 'userId'],
  ['community_messages', 'userId'],
];
/** Rows found by email instead of account id. */
const BY_EMAIL: [string, string][] = [
  ['login_attempts', 'email'],
  ['financial_interests', 'email'],
  ['email_optouts', 'email'],
  ['ambassador_invites', 'email'],
  ['WaitList', 'email'],
];
const USER_COLUMNS = ['userId', 'user_id', 'studentId', 'ambassadorId'];

const PLAN_LABEL: Record<string, string> = {
  YEARLY: 'Full Year',
  QUARTERLY: 'Quarterly',
  SCHOOL_PARTNER: 'Covered by their school',
  LOCAL_MONTHLY: 'Monthly',
  GLOBAL_MONTHLY: 'Monthly',
  BASIC_ONETIME: 'Basic',
};

type Person = { id: string; role: string; firstname?: string | null; lastname?: string | null; email?: string | null; password?: string | null };
type DeletionRow = {
  id: string;
  userId: string;
  status: string;
  requestedBy: string;
  requestedAt: Date;
  scheduledFor: Date;
  reason: string | null;
};

/* ----------------------------- tables ----------------------------- */

let ready: Promise<void> | null = null;
export function ensureDeletionTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "account_deletions" (
        "id" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "requestedBy" TEXT NOT NULL,
        "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "scheduledFor" TIMESTAMP(3) NOT NULL,
        "reason" TEXT,
        "cancelledBy" TEXT,
        "cancelledAt" TIMESTAMP(3),
        "doneBy" TEXT,
        "doneAt" TIMESTAMP(3),
        "note" TEXT,
        CONSTRAINT "account_deletions_pkey" PRIMARY KEY ("id")
      )`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "account_deletions_due" ON "account_deletions" ("status", "scheduledFor")`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "account_deletions_user" ON "account_deletions" ("userId")`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

let placeholder: Promise<void> | null = null;
/** The one shared account that kept payments and Community posts point to. It can never sign in. */
export function ensureDeletedPlaceholder() {
  if (!placeholder) {
    placeholder = (async () => {
      const found = await db.user.findUnique({ where: { id: DELETED_ID }, select: { id: true } });
      if (found) return;
      const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      await db.user.create({ data: { id: DELETED_ID, firstname: 'Deleted student', lastname: '', email: DELETED_EMAIL, password, role: 'USER' as any } });
    })().catch((e) => {
      placeholder = null;
      throw e;
    });
  }
  return placeholder;
}

/* ----------------------------- helpers ----------------------------- */

/** "Friday 25 December at 6:11 a.m." in Lagos time. */
export function whenText(d: Date) {
  const day = d.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long' });
  const time = d
    .toLocaleTimeString('en-US', { timeZone: 'Africa/Lagos', hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(/\s?AM$/i, ' a.m.')
    .replace(/\s?PM$/i, ' p.m.');
  const [weekday, ...rest] = day.replace(',', '').split(' ');
  return `${weekday} ${rest.join(' ')} at ${time}`;
}
const shortDay = (d: Date) =>
  `${d.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric' })} ${d.toLocaleDateString('en-US', { timeZone: 'Africa/Lagos', month: 'short' })}`; // "25 Dec", never "Sept"
const fullName = (u: { firstname?: string | null; lastname?: string | null }) => [u.firstname, u.lastname].map((s) => (s || '').trim()).filter(Boolean).join(' ') || 'this student';

async function pendingFor(userId: string): Promise<DeletionRow | null> {
  await ensureDeletionTable();
  const rows = (await db.$queryRawUnsafe(
    `SELECT "id", "userId", "status", "requestedBy", "requestedAt", "scheduledFor", "reason" FROM "account_deletions"
     WHERE "userId" = $1 AND "status" = 'pending' ORDER BY "requestedAt" DESC LIMIT 1`,
    userId,
  )) as DeletionRow[];
  return rows[0] ?? null;
}

const present = (r: DeletionRow | null) =>
  r ? { requestedAt: r.requestedAt, scheduledFor: r.scheduledFor, when: whenText(new Date(r.scheduledFor)), day: shortDay(new Date(r.scheduledFor)), requestedBy: r.requestedBy === 'student' ? 'student' : 'admin' } : null;

/** userId -> the day the account will be deleted, for the Students list. */
export async function pendingDeletions(): Promise<Map<string, Date>> {
  try {
    await ensureDeletionTable();
    const rows = (await db.$queryRawUnsafe(`SELECT "userId", "scheduledFor" FROM "account_deletions" WHERE "status" = 'pending'`)) as { userId: string; scheduledFor: Date }[];
    return new Map(rows.map((r) => [r.userId, new Date(r.scheduledFor)]));
  } catch {
    return new Map();
  }
}

/* ----------------------------- the student ----------------------------- */

export async function myDeletionService(me: Person) {
  return ok({ pending: present(await pendingFor(me.id)), graceDays: GRACE_DAYS });
}

export async function requestDeletionService(me: Person, body: Record<string, unknown>) {
  if (me.role !== 'USER' || PROTECTED.has(me.id)) {
    return fail(403, (await staffStudentIds()).has(me.id) || me.role !== 'USER' ? 'Team accounts are deleted by a super admin. Ask them to remove you from the team first.' : 'This account cannot be deleted here.');
  }
  const existing = await pendingFor(me.id);
  if (existing) return ok({ pending: present(existing) }, 'Your account is already set to be deleted.');

  const user = await db.user.findUnique({ where: { id: me.id }, select: { id: true, password: true, email: true, firstname: true } });
  if (!user) return fail(404, 'Account not found.');
  if (user.password) {
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password) return fail(400, 'Enter your password to confirm.');
    if (!(await bcrypt.compare(password, user.password))) return fail(400, 'That password is not right. Try again.');
  } else if (String(body?.confirm || '').trim().toUpperCase() !== 'DELETE') {
    return fail(400, 'Type DELETE to confirm.');
  }

  const now = new Date();
  const scheduledFor = new Date(now.getTime() + GRACE_DAYS * DAY);
  await db.$executeRawUnsafe(
    `INSERT INTO "account_deletions" ("id", "userId", "status", "requestedBy", "requestedAt", "scheduledFor") VALUES ($1, $2, 'pending', 'student', $3, $4)`,
    crypto.randomUUID(),
    me.id,
    now,
    scheduledFor,
  );
  const when = whenText(scheduledFor);
  accountClosing(me.id, when);
  await sendNotice({
    to: user.email,
    subject: `Your AlignTraits account will be deleted on ${scheduledFor.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'long' })}`,
    name: user.firstname || 'there',
    headline: 'Your account will be deleted',
    lines: [
      `You asked us to delete your AlignTraits account. It will be deleted on ${when}`.replace(/\.?$/, '.'),
      'Changed your mind? Sign in and tap Keep my account before then. Everything stays as it is.',
      "Didn't ask for this? Sign in and keep your account, then change your password.",
    ],
    ctaUrl: `${siteUrl()}/dashboard/settings/security`,
    ctaLabel: 'Keep my account',
    footer: 'Questions? Write to support@aligntraits.com.',
  });
  return ok({ pending: present(await pendingFor(me.id)) }, `Your account will be deleted on ${when}`.replace(/\.?$/, '.'));
}

export async function cancelMyDeletionService(me: Person) {
  const row = await pendingFor(me.id);
  if (!row) return ok({ pending: null }, 'Your account is not set to be deleted.');
  await db.$executeRawUnsafe(`UPDATE "account_deletions" SET "status" = 'cancelled', "cancelledBy" = 'student', "cancelledAt" = $2 WHERE "id" = $1`, row.id, new Date());
  void markSeen(me.id, 'closing');
  return ok({ pending: null }, 'Your account stays. Nothing was deleted.');
}

/* ----------------------------- admins ----------------------------- */

export async function adminStudentAccountService(admin: Person, userId: string) {
  if (!isAdmin(admin)) return fail(403, 'Access denied, not an admin');
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, createdAt: true, payment_plan: true, payment_plan_expires_at: true, firstname: true, lastname: true },
  });
  if (!user || PROTECTED.has(user.id)) return fail(404, 'Student not found.');
  const [payments, school, pending, team] = await Promise.all([
    db.transaction.count({ where: { userId, status: 'SUCCESS' as any } }).catch(() => 0),
    db.$queryRawUnsafe(
      `SELECT ps."name" FROM "partner_school_students" pss JOIN "partner_schools" ps ON ps."id" = pss."schoolId" WHERE pss."userId" = $1 LIMIT 1`,
      userId,
    )
      .then((r: any) => (r?.[0]?.name as string) || null)
      .catch(() => null),
    pendingFor(userId),
    staffStudentIds(),
  ]);
  const planActive = !!user.payment_plan && (!user.payment_plan_expires_at || new Date(user.payment_plan_expires_at).getTime() > Date.now());
  const alsoStaff = user.role !== 'USER';
  return ok({
    id: user.id,
    joined: user.createdAt,
    plan: planActive ? user.payment_plan : null,
    planLabel: planActive ? PLAN_LABEL[String(user.payment_plan)] || 'Paid plan' : null,
    planUntil: planActive ? user.payment_plan_expires_at : null,
    payments,
    school,
    deletion: present(pending),
    alsoStaff,
    onTeam: team.has(user.id) || alsoStaff,
    canDelete: isSuperAdmin(admin) && user.role === 'USER',
    canCancel: !!pending,
  });
}

export async function adminCancelDeletionService(admin: Person, userId: string) {
  if (!isAdmin(admin)) return fail(403, 'Access denied, not an admin');
  const row = await pendingFor(userId);
  if (!row) return fail(404, 'This account is not set to be deleted.');
  await db.$executeRawUnsafe(`UPDATE "account_deletions" SET "status" = 'cancelled', "cancelledBy" = $2, "cancelledAt" = $3 WHERE "id" = $1`, row.id, admin.id, new Date());
  const u = await db.user.findUnique({ where: { id: userId }, select: { firstname: true, lastname: true } });
  noteActivity({ area: 'Students', summary: `cancelled the deletion of ${fullName(u || {})}'s account`, targetType: 'user', targetId: userId, link: `/admin/users?open=${userId}` });
  return ok({ deletion: null }, `${u?.firstname || 'The student'}'s account stays. The deletion was cancelled.`);
}

export async function adminDeleteNowService(admin: Person, userId: string, body: Record<string, unknown>) {
  if (!isSuperAdmin(admin)) return fail(403, 'Only super admins can delete an account.');
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!(DELETE_REASONS as readonly string[]).includes(reason)) return fail(400, 'Pick a reason.');
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, role: true, email: true, firstname: true, lastname: true } });
  if (!user || PROTECTED.has(user.id)) return fail(404, 'Student not found.');
  if (user.role !== 'USER') return fail(400, 'This person is on the team. Remove them from the team first, then delete the student account.');
  const typed = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!typed || typed !== user.email.trim().toLowerCase()) return fail(400, "The email doesn't match this student's email.");

  const name = fullName(user);
  await deleteAccountNow(user.id, { by: admin.id, reason, source: 'admin' });
  noteActivity({ area: 'Students', summary: `deleted the account of ${name}. Reason: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`, targetType: 'user', targetId: userId });
  return ok({ deleted: true }, `${name}'s account was deleted.`);
}

/* ----------------------------- deleting ----------------------------- */

type Tx = { $executeRawUnsafe: (sql: string, ...args: any[]) => Promise<number>; $queryRawUnsafe: (sql: string, ...args: any[]) => Promise<any> };

/**
 * Deletes a student's account now. Kept records move to the shared account; the rest is
 * deleted in one database transaction, so a failure leaves the account as it was.
 */
export async function deleteAccountNow(userId: string, opts: { by: string; reason?: string | null; source: 'admin' | 'student' }) {
  if (PROTECTED.has(userId)) throw new Error('This account cannot be deleted.');
  await ensureDeletionTable();
  await ensureDeletedPlaceholder();
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, role: true, email: true } });
  if (!user) throw new Error('Account not found.');
  if (user.role !== 'USER') throw new Error('Only student accounts can be deleted.');

  const columns = (await db.$queryRawUnsafe(
    `SELECT table_name AS "t", column_name AS "c" FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = ANY($1::text[])`,
    USER_COLUMNS,
  )) as { t: string; c: string }[];
  const tables = new Set(
    ((await db.$queryRawUnsafe(`SELECT table_name AS "t" FROM information_schema.tables WHERE table_schema = current_schema()`)) as { t: string }[]).map((r) => r.t),
  );
  const keep = new Set(KEEP.map(([t, c]) => `${t}.${c}`));
  const toDelete = columns.filter((x) => x.t !== 'User' && x.t !== 'account_deletions' && x.t !== 'team_activity' && !keep.has(`${x.t}.${x.c}`));
  const email = user.email;
  const photo = await photoFileOf(userId);

  await (db as any).$transaction(
    async (tx: Tx) => {
      const run = (sql: string, ...args: unknown[]) => tx.$executeRawUnsafe(sql, ...args);
      // Kept records lose the link to the person.
      for (const [t, c] of KEEP) if (tables.has(t)) await run(`UPDATE "${t}" SET "${c}" = $1 WHERE "${c}" = $2`, DELETED_ID, userId);
      // Private chats, both sides.
      if (tables.has('direct_threads')) {
        if (tables.has('direct_messages')) await run(`DELETE FROM "direct_messages" WHERE "threadId" IN (SELECT "id" FROM "direct_threads" WHERE "lowId" = $1 OR "highId" = $1)`, userId);
        await run(`DELETE FROM "direct_threads" WHERE "lowId" = $1 OR "highId" = $1`, userId);
      }
      // Team messages with the student.
      if (tables.has('community_team_threads') && tables.has('community_team_messages')) {
        await run(`DELETE FROM "community_team_messages" WHERE "threadId" IN (SELECT "id" FROM "community_team_threads" WHERE "userId" = $1)`, userId);
      }
      for (const [t, c] of BY_EMAIL) if (tables.has(t)) await run(`DELETE FROM "${t}" WHERE lower("${c}") = lower($1)`, email);

      // Everything else that points at the account. Some tables depend on others, so
      // delete in passes until nothing more can go; each try is undone on its own if it fails.
      let left = toDelete;
      for (let pass = 0; pass < 5 && left.length; pass++) {
        const failed: typeof left = [];
        for (const x of left) {
          await run(`SAVEPOINT del_step`);
          try {
            await run(`DELETE FROM "${x.t}" WHERE "${x.c}" = $1`, userId);
            await run(`RELEASE SAVEPOINT del_step`);
          } catch {
            await run(`ROLLBACK TO SAVEPOINT del_step`);
            failed.push(x);
          }
        }
        if (failed.length === left.length) break;
        left = failed;
      }
      await run(`DELETE FROM "User" WHERE "id" = $1`, userId);
      const now = new Date();
      const updated = await run(
        `UPDATE "account_deletions" SET "status" = 'done', "doneBy" = $2, "doneAt" = $3, "reason" = COALESCE($4, "reason") WHERE "userId" = $1 AND "status" = 'pending'`,
        userId,
        opts.by,
        now,
        opts.reason ?? null,
      );
      if (!updated) {
        await run(
          `INSERT INTO "account_deletions" ("id", "userId", "status", "requestedBy", "requestedAt", "scheduledFor", "reason", "doneBy", "doneAt") VALUES ($1, $2, 'done', $3, $4, $4, $5, $3, $4)`,
          crypto.randomUUID(),
          userId,
          opts.by,
          now,
          opts.reason ?? null,
        );
      }
    },
    { timeout: 60000, maxWait: 10000 },
  );
  deletePhotoFile(photo); // the picture itself, once the account is gone
}

/** Deletes accounts whose 3 days are over. Runs every 10 minutes. */
export async function runDueDeletions(now = new Date()) {
  await ensureDeletionTable();
  const due = (await db.$queryRawUnsafe(
    `SELECT "id", "userId" FROM "account_deletions" WHERE "status" = 'pending' AND "scheduledFor" <= $1 ORDER BY "scheduledFor" LIMIT 50`,
    now,
  )) as { id: string; userId: string }[];
  let done = 0;
  for (const d of due) {
    const user = await db.user.findUnique({ where: { id: d.userId }, select: { id: true, role: true, email: true, firstname: true } });
    if (!user) {
      await db.$executeRawUnsafe(`UPDATE "account_deletions" SET "status" = 'done', "doneBy" = 'system', "doneAt" = $2, "note" = 'already gone' WHERE "id" = $1`, d.id, now);
      continue;
    }
    if (user.role !== 'USER') {
      await db.$executeRawUnsafe(`UPDATE "account_deletions" SET "status" = 'cancelled', "cancelledBy" = 'system', "cancelledAt" = $2, "note" = 'joined the team' WHERE "id" = $1`, d.id, now);
      continue;
    }
    try {
      await deleteAccountNow(user.id, { by: 'student', source: 'student' });
      done++;
      await sendNotice({
        to: user.email,
        subject: 'Your AlignTraits account has been deleted',
        name: user.firstname || 'there',
        headline: 'Your account has been deleted',
        lines: [
          'Your AlignTraits account and your data have been deleted, as you asked. We keep payment records without your name or email, because the law requires it.',
          'You are welcome back any time. A new account starts fresh.',
        ],
        footer: 'Questions? Write to support@aligntraits.com.',
      });
    } catch (e) {
      console.error('[account-deletion] could not delete', d.userId, e);
      await db.$executeRawUnsafe(`UPDATE "account_deletions" SET "note" = $2 WHERE "id" = $1`, d.id, String((e as Error)?.message || e).slice(0, 300)).catch(() => undefined);
    }
  }
  return done;
}

export function startDeletionSchedule() {
  if (process.env.ACCOUNT_DELETION_SCHEDULE === 'off') return;
  const tick = () => runDueDeletions().catch((e) => console.error('[account-deletion]', e));
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 10 * 60 * 1000);
  // Team activity older than 12 months goes once a day.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { cleanOldActivity } = require('./teamActivity');
  setInterval(() => cleanOldActivity(), DAY);
}
