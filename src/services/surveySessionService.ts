/*
  Survey sessions. A counsellor opens a short-lived survey link (1 hour by default)
  for a set number of students. Any device with the link can run the career survey
  without signing in: the student enters their name and email, answers the
  questions, and gets an email to set up their account and see their results.

  Safety:
  - Links close on their own, and the counsellor can end one early.
  - A session never takes more students than the counsellor set.
  - Emails that already have an AlignTraits account are turned away, so nobody can
    overwrite another student's results by typing their email.
  - The account is made only when the student finishes. If saving fails part way,
    the same email may try again, but only while that account has no password and
    no results, so there is still nothing to overwrite.
  - Students who were already answering when the link closed can still finish for
    a short while, so their answers are not lost.
  The table is created here if it is missing. Times are milliseconds (UTC).
*/
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { Roles } from '@prisma/client';
import { db } from '../config/db';
import { fail, ok } from './communityRules';
import { ensureRolesTables } from './rolesTables';
import { applySchoolSeat } from './schoolCodeService';
import { linkStudentToSchool } from './partnerSchoolService';
import { sendNotice, siteUrl } from './rolesMail';
import { saveSurveyAnswersForUser } from './careerPathService';
import { checkPersonality } from './careerReport/careerReportService';
import { saveEmailVerificationToken } from '../models/tokenModel';

type AnyUser = { id: string; role: string; email: string; firstname: string; lastname: string };

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
export const SESSION_MINUTES = [30, 60, 120, 180, 240];
export const DEFAULT_MINUTES = 60;
export const MAX_STUDENTS = 200;
const FINISH_GRACE_MS = 20 * MINUTE; // students already answering can still finish
const SETUP_LINK_DAYS = 7; // how long the "set up your account" link works
const CHECKS_PER_STUDENT = 6; // email checks allowed per student place, against guessing
const CLASS_LEVELS = ['SS1', 'SS2', 'SS3', 'Finished'];

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const cleanEmail = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const isEmail = (v: string) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const findUserByEmail = (email: string) => db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
const newToken = () => crypto.randomBytes(12).toString('base64url'); // 16 characters
const validToken = (t: unknown): t is string => typeof t === 'string' && /^[A-Za-z0-9_-]{16}$/.test(t);
export const sessionLink = (token: string) => `${siteUrl()}/survey/s/${token}`;

let ready: Promise<void> | null = null;
function ensureTable(): Promise<void> {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "survey_sessions" (
          "id" TEXT NOT NULL,
          "token" TEXT NOT NULL,
          "schoolId" TEXT NOT NULL,
          "createdById" TEXT NOT NULL,
          "maxStudents" INTEGER NOT NULL,
          "used" INTEGER NOT NULL DEFAULT 0,
          "checks" INTEGER NOT NULL DEFAULT 0,
          "createdAt" BIGINT NOT NULL,
          "expiresAt" BIGINT NOT NULL,
          "endedAt" BIGINT,
          CONSTRAINT "survey_sessions_pkey" PRIMARY KEY ("id"),
          CONSTRAINT "survey_sessions_token_key" UNIQUE ("token")
        )`
      )
      .then(() => db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "survey_sessions_school_idx" ON "survey_sessions" ("schoolId", "createdAt")`))
      .then(() => undefined)
      .catch((error) => {
        ready = null;
        console.error('Could not prepare the survey_sessions table:', error);
        throw error;
      });
  }
  return ready;
}

type Row = {
  id: string;
  token: string;
  schoolId: string;
  createdById: string;
  maxStudents: number;
  used: number;
  checks: number;
  createdAt: number;
  expiresAt: number;
  endedAt: number | null;
};
const num = (r: any): Row => ({
  ...r,
  maxStudents: Number(r.maxStudents),
  used: Number(r.used),
  checks: Number(r.checks),
  createdAt: Number(r.createdAt),
  expiresAt: Number(r.expiresAt),
  endedAt: r.endedAt === null || r.endedAt === undefined ? null : Number(r.endedAt),
});

/** When new students stop being let in: the end time, or when the counsellor ended it. */
const closesAt = (r: Row) => (r.endedAt !== null ? Math.min(r.endedAt, r.expiresAt) : r.expiresAt);
const statusOf = (r: Row, now = Date.now()) =>
  r.endedAt !== null && r.endedAt <= r.expiresAt ? 'ended' : now >= r.expiresAt ? 'expired' : r.used >= r.maxStudents ? 'full' : 'open';

function present(r: Row) {
  const status = statusOf(r);
  return {
    id: r.id,
    link: sessionLink(r.token),
    maxStudents: r.maxStudents,
    done: r.used,
    placesLeft: Math.max(0, r.maxStudents - r.used),
    createdAt: new Date(r.createdAt).toISOString(),
    endsAt: new Date(closesAt(r)).toISOString(),
    status,
    minutesLeft: status === 'open' ? Math.max(1, Math.ceil((r.expiresAt - Date.now()) / MINUTE)) : 0,
  };
}

async function byToken(token: string): Promise<Row | null> {
  await ensureTable();
  const rows = await db.$queryRawUnsafe<any[]>(`SELECT * FROM "survey_sessions" WHERE "token" = $1`, token);
  return rows[0] ? num(rows[0]) : null;
}

/** An account a failed earlier attempt left behind: from a survey link at this school,
    with no password and no results yet. The same student may try again with it. */
async function retryableAccount(email: string, schoolId: string) {
  const user = await findUserByEmail(email);
  if (!user) return { user: null, blocked: false };
  const [link, result] = await Promise.all([
    db.partnerSchoolStudent.findUnique({ where: { userId: user.id } }),
    db.careerResult.findUnique({ where: { userId: user.id }, select: { id: true } }),
  ]);
  const retry = !user.password && user.role === 'USER' && !result && link?.schoolId === schoolId && link.source === 'session' && !link.removedAt;
  return { user: retry ? user : null, blocked: !retry };
}

async function portalSchool(user: AnyUser) {
  const staff = await db.partnerSchoolStaff.findUnique({ where: { userId: user.id }, include: { school: true } });
  return staff?.school ?? null;
}
const NO_SCHOOL = () => fail(403, 'This account is not linked to a partner school. Please contact AlignTraits.');

/* ----------------------------- Counsellor ----------------------------- */

export async function startSurveySessionService(user: AnyUser, input: Record<string, unknown>) {
  await ensureRolesTables();
  const school = await portalSchool(user);
  if (!school) return NO_SCHOOL();
  const minutes = Number(input?.minutes ?? DEFAULT_MINUTES);
  if (!SESSION_MINUTES.includes(minutes)) return fail(400, 'Pick how long the link stays open.');
  const maxStudents = Number(input?.maxStudents);
  if (!Number.isInteger(maxStudents) || maxStudents < 1 || maxStudents > MAX_STUDENTS) {
    return fail(400, `Enter how many students will take the survey, from 1 to ${MAX_STUDENTS}.`);
  }
  await ensureTable();
  const now = Date.now();
  const id = crypto.randomUUID();
  const token = newToken();
  await db.$executeRawUnsafe(
    `INSERT INTO "survey_sessions" ("id", "token", "schoolId", "createdById", "maxStudents", "createdAt", "expiresAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    id,
    token,
    school.id,
    user.id,
    maxStudents,
    now,
    now + minutes * MINUTE
  );
  const row = await byToken(token);
  return ok(present(row!), 'Survey link ready', 201);
}

export async function listSurveySessionsService(user: AnyUser) {
  await ensureRolesTables();
  const school = await portalSchool(user);
  if (!school) return NO_SCHOOL();
  await ensureTable();
  const rows = await db.$queryRawUnsafe<any[]>(
    `SELECT * FROM "survey_sessions" WHERE "schoolId" = $1 ORDER BY "createdAt" DESC LIMIT 20`,
    school.id
  );
  return ok(rows.map((r) => present(num(r))));
}

export async function endSurveySessionService(user: AnyUser, id: string) {
  await ensureRolesTables();
  const school = await portalSchool(user);
  if (!school) return NO_SCHOOL();
  await ensureTable();
  const rows = await db.$queryRawUnsafe<any[]>(
    `UPDATE "survey_sessions" SET "endedAt" = COALESCE("endedAt", $3)
     WHERE "id" = $1 AND "schoolId" = $2 RETURNING *`,
    String(id || ''),
    school.id,
    Date.now()
  );
  if (!rows[0]) return fail(404, 'Survey link not found.');
  return ok(present(num(rows[0])), 'Survey link closed. Students already answering can still finish.');
}

/* ----------------------------- Student (no sign in) ----------------------------- */

const CLOSED = 'This survey link has closed. Ask your counsellor for a new link.';
const FULL = 'This survey link has reached the number of students your counsellor set. Ask your counsellor for a new link.';
const GONE = 'This survey link is not valid. Check the link with your counsellor.';
const EXISTING =
  'This email already has an AlignTraits account. Sign in on aligntraits.com to take the survey there, or use a different email.';

export async function readSurveySessionService(token: unknown) {
  if (!validToken(token)) return fail(404, GONE, { code: 'SESSION_GONE' });
  const row = await byToken(token);
  if (!row) return fail(404, GONE, { code: 'SESSION_GONE' });
  const school = await db.partnerSchool.findUnique({ where: { id: row.schoolId }, select: { name: true } });
  const status = statusOf(row);
  return ok({
    schoolName: school?.name ?? 'your school',
    status,
    open: status === 'open',
    message: status === 'open' ? '' : status === 'full' ? FULL : CLOSED,
    endsAt: new Date(closesAt(row)).toISOString(),
    classLevels: CLASS_LEVELS,
  });
}

/** Checks an email before the student starts, so nobody answers 14 questions only to be turned away. */
export async function checkSurveyEmailService(token: unknown, input: Record<string, unknown>) {
  if (!validToken(token)) return fail(404, GONE, { code: 'SESSION_GONE' });
  const row = await byToken(token);
  if (!row) return fail(404, GONE, { code: 'SESSION_GONE' });
  const status = statusOf(row);
  if (status !== 'open') return fail(410, status === 'full' ? FULL : CLOSED, { code: 'SESSION_CLOSED' });
  // A limit per session, so a link cannot be used to test lots of emails.
  const counted = await db.$queryRawUnsafe<any[]>(
    `UPDATE "survey_sessions" SET "checks" = "checks" + 1 WHERE "id" = $1 AND "checks" < $2 RETURNING "id"`,
    row.id,
    row.maxStudents * CHECKS_PER_STUDENT
  );
  if (!counted[0]) return fail(429, 'This survey link has been used too many times. Ask your counsellor for a new link.', { code: 'SESSION_LIMIT' });
  const firstname = text(input?.firstname, 60);
  const lastname = text(input?.lastname, 60);
  const email = cleanEmail(input?.email);
  if (!firstname || !lastname) return fail(400, 'Enter your first name and last name.');
  if (!isEmail(email)) return fail(400, 'Enter your email address, or a parent’s. Your results are sent there.');
  if ((await retryableAccount(email, row.schoolId)).blocked) return fail(409, EXISTING, { code: 'EXISTING_ACCOUNT' });
  return ok({ email }, 'Ready');
}

function cleanAnswers(input: unknown) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 30) return null;
  const out: { question: string; answer: string }[] = [];
  for (const a of input) {
    const question = text(a?.question, 300);
    const answer = text(a?.answer, 300);
    if (!question || !answer) return null;
    out.push({ question, answer });
  }
  return out;
}

async function sendResultsInvitation(to: string, firstname: string, schoolName: string) {
  // A long code in the link, valid for 7 days, so the student can open it later.
  const code = crypto.randomBytes(24).toString('hex');
  const expires = new Date(Date.now() + SETUP_LINK_DAYS * DAY);
  await saveEmailVerificationToken({ id: '', otp: await bcrypt.hash(code, 10), email: to, expirationTime: expires });
  const url = new URL('/setup-password', siteUrl());
  url.searchParams.set('email', to);
  url.searchParams.set('token', code);
  return sendNotice({
    to,
    subject: 'Your AlignTraits career results are ready',
    name: firstname || 'there',
    label: 'Career survey',
    headline: `Your career results from ${schoolName} are ready`,
    lines: [
      `You just completed the AlignTraits career survey with ${schoolName}.`,
      'Set up your AlignTraits account to see your career results and the courses that fit them. It takes about a minute.',
    ],
    stepsTitle: 'Here is how:',
    steps: ['Click the button below.', 'Create your password.', 'You will go straight to your results.'],
    details: [
      {
        label: 'This link works until',
        value: expires.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'long', year: 'numeric' }),
      },
    ],
    ctaUrl: url.toString(),
    ctaLabel: 'Set up my account',
    footer: `You are getting this email because this address was entered during a career survey at ${schoolName}. If this was not you, you can ignore this email.`,
  });
}

export async function submitSurveyService(token: unknown, input: Record<string, unknown>) {
  if (!validToken(token)) return fail(404, GONE, { code: 'SESSION_GONE' });
  await ensureRolesTables();
  const row = await byToken(token);
  if (!row) return fail(404, GONE, { code: 'SESSION_GONE' });
  if (Date.now() > closesAt(row) + FINISH_GRACE_MS) return fail(410, CLOSED, { code: 'SESSION_CLOSED' });

  const firstname = text(input?.firstname, 60);
  const lastname = text(input?.lastname, 60);
  const email = cleanEmail(input?.email);
  const classLevel = CLASS_LEVELS.includes(String(input?.classLevel)) ? String(input.classLevel) : null;
  const answers = cleanAnswers(input?.answers);
  if (!firstname || !lastname) return fail(400, 'Enter your first name and last name.');
  if (!isEmail(email)) return fail(400, 'Enter your email address, or a parent’s. Your results are sent there.');
  if (!answers) return fail(400, 'Answer the questions, then press Finish.');
  const earlier = await retryableAccount(email, row.schoolId);
  if (earlier.blocked) return fail(409, EXISTING, { code: 'EXISTING_ACCOUNT' });

  // Part 1 (personality). Older pages without it still save the career answers.
  let personality: Awaited<ReturnType<typeof checkPersonality>>['result'];
  if (input?.personality !== undefined) {
    const checked = await checkPersonality(earlier.user?.id ?? null, input.personality);
    if (checked.error) return checked.error;
    personality = checked.result;
  }

  // Take a place first, so the session never goes over the number the counsellor set.
  const place = await db.$queryRawUnsafe<any[]>(
    `UPDATE "survey_sessions" SET "used" = "used" + 1 WHERE "id" = $1 AND "used" < "maxStudents" RETURNING "id"`,
    row.id
  );
  if (!place[0]) return fail(410, FULL, { code: 'SESSION_FULL' });

  try {
    const student = earlier.user
      ? await db.user.update({ where: { id: earlier.user.id }, data: { firstname, lastname } })
      : await db.user.create({ data: { firstname, lastname, email, password: '', emailVerified: null, role: Roles.USER } });
    await linkStudentToSchool(student.id, row.schoolId, 'session', { classLevel });
    await applySchoolSeat(row.schoolId, student.id);
    const saved = await saveSurveyAnswersForUser(student.id, answers, personality);
    if (!saved?.ok) throw new Error(saved?.message || 'Could not save the answers');
  } catch (error) {
    // Give the place back, so the student can press Finish again.
    await db.$executeRawUnsafe(`UPDATE "survey_sessions" SET "used" = GREATEST("used" - 1, 0) WHERE "id" = $1`, row.id).catch(() => undefined);
    console.error('Survey session submit failed:', error);
    return fail(500, 'We could not save your answers. Check the connection and press Finish again.');
  }

  const school = await db.partnerSchool.findUnique({ where: { id: row.schoolId }, select: { name: true } });
  const emailSent = await sendResultsInvitation(email, firstname, school?.name ?? 'your school').catch((error) => {
    console.error('Survey results invitation could not be sent:', error);
    return false;
  });
  return ok({ firstname, email, emailSent }, 'Answers saved', 201);
}

