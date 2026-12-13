import { db } from '../config/db';

/*
  Tables for the 3 December 2026 features: referral partners, education news, practice
  exams, ambassador flags, last seen times and one-time jobs. Same idea as rolesTables.ts:
  the deploy does not run `prisma db push`, so the server creates what is missing. Safe to
  run again; it never changes or drops anything. Matches the models at the end of
  prisma/schema.prisma. Edit both together.
*/
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "referral_partners" (
    "id" TEXT NOT NULL, "name" TEXT NOT NULL, "slug" TEXT NOT NULL, "email" TEXT NOT NULL,
    "userId" TEXT, "active" BOOLEAN NOT NULL DEFAULT true, "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referral_partners_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "referral_partners_slug_key" ON "referral_partners"("slug")`,
  `CREATE INDEX IF NOT EXISTS "referral_partners_email_idx" ON "referral_partners"("email")`,

  `CREATE TABLE IF NOT EXISTS "partner_referrals" (
    "id" TEXT NOT NULL, "partnerId" TEXT NOT NULL, "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "partner_referrals_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "partner_referrals_userId_key" ON "partner_referrals"("userId")`,
  `CREATE INDEX IF NOT EXISTS "partner_referrals_partnerId_idx" ON "partner_referrals"("partnerId")`,

  `CREATE TABLE IF NOT EXISTS "partner_payouts" (
    "id" TEXT NOT NULL, "partnerId" TEXT NOT NULL, "amount" INTEGER NOT NULL, "paidOn" TIMESTAMP(3) NOT NULL,
    "reference" TEXT, "recordedById" TEXT, "recordedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "partner_payouts_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "partner_payouts_partnerId_idx" ON "partner_payouts"("partnerId")`,

  `CREATE TABLE IF NOT EXISTS "news_sources" (
    "id" TEXT NOT NULL, "name" TEXT NOT NULL, "feedUrl" TEXT NOT NULL, "topic" TEXT NOT NULL DEFAULT 'education',
    "active" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "news_sources_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "news_sources_feedUrl_key" ON "news_sources"("feedUrl")`,
  `ALTER TABLE "news_sources" ADD COLUMN IF NOT EXISTS "lastFetchedAt" TIMESTAMP(3)`,
  `ALTER TABLE "news_sources" ADD COLUMN IF NOT EXISTS "lastError" TEXT`,

  `CREATE TABLE IF NOT EXISTS "news_items" (
    "id" TEXT NOT NULL, "sourceName" TEXT NOT NULL, "url" TEXT NOT NULL, "title" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL DEFAULT '', "summary" TEXT NOT NULL DEFAULT '', "action" TEXT NOT NULL DEFAULT '',
    "topic" TEXT NOT NULL DEFAULT 'education', "publishedAt" TIMESTAMP(3), "status" TEXT NOT NULL DEFAULT 'pending',
    "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "news_items_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "news_items_url_key" ON "news_items"("url")`,
  `CREATE INDEX IF NOT EXISTS "news_items_status_approvedAt_idx" ON "news_items"("status", "approvedAt")`,

  `CREATE TABLE IF NOT EXISTS "exam_questions" (
    "id" TEXT NOT NULL, "exam" TEXT NOT NULL, "subject" TEXT NOT NULL, "topic" TEXT NOT NULL, "year" INTEGER,
    "difficulty" INTEGER NOT NULL DEFAULT 2, "stem" TEXT NOT NULL, "options" TEXT[], "answer" INTEGER NOT NULL,
    "explanation" TEXT NOT NULL DEFAULT '', "oftenTested" BOOLEAN NOT NULL DEFAULT false, "source" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true, "timesAnswered" INTEGER NOT NULL DEFAULT 0, "timesCorrect" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "exam_questions_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "exam_questions_exam_subject_active_idx" ON "exam_questions"("exam", "subject", "active")`,

  `CREATE TABLE IF NOT EXISTS "exam_attempts" (
    "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "exam" TEXT NOT NULL, "subjects" TEXT[], "mode" TEXT NOT NULL,
    "questionIds" TEXT[], "optionOrder" JSONB NOT NULL, "answers" JSONB NOT NULL DEFAULT '{}', "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "endsAt" TIMESTAMP(3), "finishedAt" TIMESTAMP(3),
    "score" INTEGER, "total" INTEGER NOT NULL, "result" JSONB,
    CONSTRAINT "exam_attempts_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "exam_attempts_userId_startedAt_idx" ON "exam_attempts"("userId", "startedAt")`,

  `CREATE TABLE IF NOT EXISTS "exam_seen" (
    "userId" TEXT NOT NULL, "questionId" TEXT NOT NULL, "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "exam_seen_pkey" PRIMARY KEY ("userId", "questionId"))`,

  // Quiz bank and repeat rules (13 December 2026)
  `ALTER TABLE "exam_questions" ADD COLUMN IF NOT EXISTS "code" TEXT`,
  `ALTER TABLE "exam_questions" ADD COLUMN IF NOT EXISTS "section" TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE "exam_questions" ADD COLUMN IF NOT EXISTS "objective" TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE "exam_questions" ADD COLUMN IF NOT EXISTS "trap" TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE "exam_questions" ADD COLUMN IF NOT EXISTS "passage" TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE "exam_questions" ADD COLUMN IF NOT EXISTS "picks" INTEGER[] NOT NULL DEFAULT ARRAY[0,0,0,0]`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "exam_questions_code_key" ON "exam_questions"("code")`,
  `CREATE INDEX IF NOT EXISTS "exam_questions_subject_active_idx" ON "exam_questions"("subject", "active")`,
  `ALTER TABLE "exam_attempts" ADD COLUMN IF NOT EXISTS "repeats" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`,
  `ALTER TABLE "exam_attempts" ADD COLUMN IF NOT EXISTS "plan" JSONB`,
  `ALTER TABLE "exam_seen" ADD COLUMN IF NOT EXISTS "missed" BOOLEAN NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS "exam_reports" (
    "id" TEXT NOT NULL, "questionId" TEXT NOT NULL, "userId" TEXT NOT NULL, "attemptId" TEXT,
    "reason" TEXT NOT NULL, "note" TEXT NOT NULL DEFAULT '', "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "closedAt" TIMESTAMP(3), "closedById" TEXT,
    CONSTRAINT "exam_reports_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "exam_reports_status_createdAt_idx" ON "exam_reports"("status", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "exam_reports_questionId_status_idx" ON "exam_reports"("questionId", "status")`,

  `CREATE TABLE IF NOT EXISTS "school_flags" (
    "id" TEXT NOT NULL, "schoolId" TEXT NOT NULL, "userId" TEXT NOT NULL, "flaggedById" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '', "status" TEXT NOT NULL DEFAULT 'open', "resolvedById" TEXT, "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "school_flags_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "school_flags_schoolId_status_idx" ON "school_flags"("schoolId", "status")`,

  `CREATE TABLE IF NOT EXISTS "user_last_seen" (
    "userId" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "user_last_seen_pkey" PRIMARY KEY ("userId"))`,

  `CREATE TABLE IF NOT EXISTS "app_flags" (
    "key" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "app_flags_pkey" PRIMARY KEY ("key"))`,
];

let ready: Promise<void> | null = null;
export function ensureGrowthTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      for (const sql of STATEMENTS) await db.$executeRawUnsafe(sql);
    })().catch((error) => {
      ready = null;
      console.error('Could not prepare the growth tables:', error);
      throw error;
    });
  }
  return ready;
}

/** Runs `job` once ever (per database), remembered in app_flags under `key`. */
export async function runOnce(key: string, job: () => Promise<void>): Promise<boolean> {
  await ensureGrowthTables();
  const done = await db.appFlag.findUnique({ where: { key } });
  if (done) return false;
  await job();
  await db.appFlag.create({ data: { key } }).catch(() => undefined);
  return true;
}

/* Last seen: written at most once an hour per account, never blocking the request. */
const lastWrite = new Map<string, number>();
export function noteSeen(userId: string) {
  const now = Date.now();
  if (now - (lastWrite.get(userId) ?? 0) < 60 * 60 * 1000) return;
  lastWrite.set(userId, now);
  if (lastWrite.size > 20000) lastWrite.clear();
  ensureGrowthTables()
    .then(() => db.userLastSeen.upsert({ where: { userId }, update: { at: new Date(now) }, create: { userId, at: new Date(now) } }))
    .catch(() => undefined);
}
