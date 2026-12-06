import { db } from '../../config/db';

/*
  Makes sure the database has what university partners need (5 December 2026), even when
  `prisma db push` has not run against the live database. Matches the models at the end of
  prisma/schema.prisma; safe to run again (only adds what is missing). Runs once per start.
*/
const STATEMENTS = [
  `ALTER TYPE "Roles" ADD VALUE IF NOT EXISTS 'UNIVERSITY'`,
  `ALTER TABLE "role_invites" ADD COLUMN IF NOT EXISTS "universityId" TEXT`,
  `ALTER TABLE "role_invites" ADD COLUMN IF NOT EXISTS "uniRole" TEXT`,

  `CREATE TABLE IF NOT EXISTS "partner_universities" (
    "id" TEXT NOT NULL, "name" TEXT NOT NULL, "schoolId" TEXT, "state" TEXT, "contactEmail" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE', "pausedReason" TEXT, "agreementAt" TIMESTAMP(3), "agreementById" TEXT,
    "createdById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "partner_universities_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "partner_universities_name_key" ON "partner_universities"("name")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "partner_universities_schoolId_key" ON "partner_universities"("schoolId")`,

  `CREATE TABLE IF NOT EXISTS "uni_staff" (
    "id" TEXT NOT NULL, "universityId" TEXT NOT NULL, "userId" TEXT NOT NULL, "role" TEXT NOT NULL DEFAULT 'OFFICER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_staff_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "uni_staff_userId_key" ON "uni_staff"("userId")`,
  `CREATE INDEX IF NOT EXISTS "uni_staff_universityId_idx" ON "uni_staff"("universityId")`,

  `CREATE TABLE IF NOT EXISTS "uni_plans" (
    "id" TEXT NOT NULL, "universityId" TEXT NOT NULL, "plan" TEXT NOT NULL, "quota" INTEGER NOT NULL, "priceNaira" INTEGER NOT NULL,
    "courseLimit" INTEGER, "status" TEXT NOT NULL DEFAULT 'REQUESTED', "startsAt" TIMESTAMP(3), "endsAt" TIMESTAMP(3),
    "reference" TEXT, "requestedById" TEXT, "activatedById" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_plans_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "uni_plans_universityId_idx" ON "uni_plans"("universityId")`,

  `CREATE TABLE IF NOT EXISTS "uni_courses" (
    "id" TEXT NOT NULL, "universityId" TEXT NOT NULL, "courseId" TEXT, "title" TEXT NOT NULL, "faculty" TEXT NOT NULL DEFAULT '',
    "lengthYears" INTEGER, "closesOn" TEXT, "cutOff" INTEGER, "jambSubjects" TEXT NOT NULL DEFAULT '[]', "olevelSubjects" TEXT NOT NULL DEFAULT '[]',
    "tuition" INTEGER, "otherFees" INTEGER, "hostel" INTEGER, "status" TEXT NOT NULL DEFAULT 'DRAFT', "reviewNote" TEXT,
    "submittedAt" TIMESTAMP(3), "reviewedAt" TIMESTAMP(3), "reviewedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_courses_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "uni_courses_universityId_idx" ON "uni_courses"("universityId")`,
  `CREATE INDEX IF NOT EXISTS "uni_courses_courseId_idx" ON "uni_courses"("courseId")`,
  `ALTER TABLE "uni_courses" ADD COLUMN IF NOT EXISTS "pending" BOOLEAN NOT NULL DEFAULT false`,

  `CREATE TABLE IF NOT EXISTS "uni_offers" (
    "userId" TEXT NOT NULL, "uniCourseId" TEXT NOT NULL, "tier" TEXT NOT NULL, "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_offers_pkey" PRIMARY KEY ("userId", "uniCourseId"))`,

  `CREATE TABLE IF NOT EXISTS "uni_recommendations" (
    "id" TEXT NOT NULL, "universityId" TEXT NOT NULL, "uniCourseId" TEXT NOT NULL, "planId" TEXT NOT NULL, "userId" TEXT NOT NULL,
    "tier" TEXT NOT NULL, "email" TEXT NOT NULL, "state" TEXT, "shownAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_recommendations_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "uni_recommendations_uniCourseId_userId_planId_key" ON "uni_recommendations"("uniCourseId", "userId", "planId")`,
  `CREATE INDEX IF NOT EXISTS "uni_recommendations_universityId_shownAt_idx" ON "uni_recommendations"("universityId", "shownAt")`,
  `ALTER TABLE "uni_recommendations" ADD COLUMN IF NOT EXISTS "score" INTEGER`,

  `CREATE TABLE IF NOT EXISTS "uni_course_opens" (
    "userId" TEXT NOT NULL, "uniCourseId" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_course_opens_pkey" PRIMARY KEY ("userId", "uniCourseId"))`,

  `CREATE TABLE IF NOT EXISTS "uni_applications" (
    "id" TEXT NOT NULL, "universityId" TEXT NOT NULL, "uniCourseId" TEXT NOT NULL, "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW', "snapshot" TEXT NOT NULL, "shareReport" BOOLEAN NOT NULL DEFAULT false,
    "consentAt" TIMESTAMP(3) NOT NULL, "notes" TEXT NOT NULL DEFAULT '', "firstOpenedAt" TIMESTAMP(3), "contactedAt" TIMESTAMP(3),
    "statusChangedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_applications_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "uni_applications_uniCourseId_userId_key" ON "uni_applications"("uniCourseId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "uni_applications_universityId_status_idx" ON "uni_applications"("universityId", "status")`,
  `CREATE INDEX IF NOT EXISTS "uni_applications_userId_idx" ON "uni_applications"("userId")`,

  `CREATE TABLE IF NOT EXISTS "uni_profile_views" (
    "id" TEXT NOT NULL, "applicationId" TEXT NOT NULL, "universityId" TEXT NOT NULL, "viewerId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "uni_profile_views_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "uni_profile_views_universityId_at_idx" ON "uni_profile_views"("universityId", "at")`,
  `CREATE INDEX IF NOT EXISTS "uni_profile_views_applicationId_idx" ON "uni_profile_views"("applicationId")`,
];

let ready: Promise<void> | null = null;
export function ensureUniversityTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      for (const sql of STATEMENTS) await db.$executeRawUnsafe(sql);
    })().catch((error) => {
      ready = null;
      console.error('Could not prepare the university tables:', error);
      throw error;
    });
  }
  return ready;
}
