/*
  "This course changed" (22 Dec 2026).

  Every time a course's fees, cut-off or requirements change, whether an admin approves a
  data check draft or edits the course by hand, a row is written to course_changes.

  A student follows a course when they saved it (shortlist) or it was suggested to them as
  one of their top picks (course_suggestions, written when their course matches are built).
  They see one note on the dashboard and on the course page when a course they follow
  changed after they started following it and after they last tapped "Re-check my matches"
  or "Not now". Nothing else about the course page changes.

  Tables (made here when missing):
    course_changes      id, courseId, fields (text, comma list), source, changedAt, before (the old
                        values, for the app's What changed page), toldAt (students notified)
    course_suggestions  userId, courseId, suggestedAt (one row per pair, kept fresh)
    course_change_seen  userId, seenAt
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { ok } from '../communityRules';

let ready: Promise<void> | null = null;
export function ensureCourseChangeTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "course_changes" (
        "id" TEXT NOT NULL,
        "courseId" TEXT NOT NULL,
        "fields" TEXT NOT NULL,
        "source" TEXT NOT NULL DEFAULT 'admin',
        "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "course_changes_pkey" PRIMARY KEY ("id")
      )`);
      await db.$executeRawUnsafe(`ALTER TABLE "course_changes" ADD COLUMN IF NOT EXISTS "before" TEXT`);
      await db.$executeRawUnsafe(`ALTER TABLE "course_changes" ADD COLUMN IF NOT EXISTS "toldAt" TIMESTAMP(3)`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "course_changes_course" ON "course_changes" ("courseId", "changedAt")`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "course_suggestions" (
        "userId" TEXT NOT NULL,
        "courseId" TEXT NOT NULL,
        "suggestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "course_suggestions_pkey" PRIMARY KEY ("userId", "courseId")
      )`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "course_suggestions_course" ON "course_suggestions" ("courseId")`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "course_change_seen" (
        "userId" TEXT NOT NULL,
        "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "course_change_seen_pkey" PRIMARY KEY ("userId")
      )`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

/** Fields whose change matters to a student who follows the course. */
export const WATCHED_FIELDS = ['price', 'acceptanceFee', 'cutOff', 'utmeSubjects', 'olevel'] as const;
export const CHANGE_LABEL: Record<string, string> = {
  price: 'tuition',
  acceptanceFee: 'acceptance fee',
  cutOff: 'cut-off',
  utmeSubjects: 'UTME subjects',
  olevel: "O'level requirements",
};

/** The closing date of a partner university's course. Kept apart, because the website's note does not mention it. */
export const CLOSING_DATE = 'closesOn';

/** The values of a course that a change can touch, to keep beside the change. */
export function valuesOf(course: Record<string, any>) {
  const out: Record<string, unknown> = {};
  for (const k of ['price', 'currency', 'acceptanceFee', 'acceptanceFeeCurrency', 'jambCutOffMark']) if (k in course) out[k] = course[k] ?? null;
  for (let i = 1; i <= 10; i++) for (const k of [`ExamType${i}`, `ExamType${i}Subjects`, `ExamType${i}SubGrades`]) if (k in course) out[k] = course[k] ?? null;
  return out;
}

/** Records a change, with the old values. Never throws: a failed note must not undo the course update. */
export async function recordCourseChange(courseId: string, fields: string[], source: 'automate' | 'admin', before?: Record<string, any>) {
  const watched = fields.filter((f) => f === CLOSING_DATE || (WATCHED_FIELDS as readonly string[]).includes(f));
  if (!watched.length) return;
  try {
    await ensureCourseChangeTables();
    await db.$executeRawUnsafe(
      `INSERT INTO "course_changes" ("id", "courseId", "fields", "source", "before") VALUES ($1, $2, $3, $4, $5)`,
      crypto.randomUUID(),
      courseId,
      watched.join(','),
      source,
      before ? JSON.stringify(fields.includes(CLOSING_DATE) ? before : valuesOf(before)) : null,
    );
  } catch (e) {
    console.error('[course-changes] could not record a change', e);
  }
}

/** Which watched fields differ between a course before and after an admin edit. */
export function changedFields(before: Record<string, any>, after: Record<string, any>) {
  const out = new Set<string>();
  const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');
  if (!same(before.price, after.price)) out.add('price');
  if (!same(before.acceptanceFee, after.acceptanceFee)) out.add('acceptanceFee');
  if (!same(before.jambCutOffMark, after.jambCutOffMark)) out.add('cutOff');
  for (let i = 1; i <= 10; i++) {
    const type = String(after[`ExamType${i}`] ?? before[`ExamType${i}`] ?? '').toUpperCase();
    const subj = !same(before[`ExamType${i}Subjects`], after[`ExamType${i}Subjects`]) || !same(before[`ExamType${i}`], after[`ExamType${i}`]);
    const grades = !same(before[`ExamType${i}SubGrades`], after[`ExamType${i}SubGrades`]);
    if (!subj && !grades) continue;
    if (type === 'JAMB' || type === 'UTME') {
      if (subj) out.add('utmeSubjects');
      if (grades) out.add('cutOff');
    } else out.add('olevel');
  }
  return [...out];
}

/** Remembers the top picks a student was shown, so they hear when one changes. */
export async function noteSuggested(userId: string, courseIds: string[]) {
  const ids = [...new Set(courseIds.filter(Boolean))];
  if (!ids.length) return;
  try {
    await ensureCourseChangeTables();
    for (const id of ids) {
      await db.$executeRawUnsafe(
        `INSERT INTO "course_suggestions" ("userId", "courseId") VALUES ($1, $2) ON CONFLICT ("userId", "courseId") DO NOTHING`,
        userId,
        id,
      );
    }
  } catch (e) {
    console.error('[course-changes] could not note suggestions', e);
  }
}

type ChangedRow = { courseId: string; changedAt: Date; firstAt: Date; fields: string };

/**
  Courses this student follows that changed after they started following them and after
  they last dismissed the note. One entry per course, latest change first.
*/
export async function changedForStudent(userId: string, onlyCourseId?: string) {
  await ensureCourseChangeTables();
  const rows = (await db.$queryRawUnsafe(
    `WITH follows AS (
       SELECT "courseId", MIN("since") AS "since" FROM (
         SELECT "courseId", "createdAt" AS "since" FROM "shortlist_items" WHERE "userId" = $1
         UNION ALL
         SELECT "courseId", "suggestedAt" AS "since" FROM "course_suggestions" WHERE "userId" = $1
       ) f GROUP BY "courseId"
     ),
     seen AS (SELECT COALESCE((SELECT "seenAt" FROM "course_change_seen" WHERE "userId" = $1), TIMESTAMP '1970-01-01') AS "seenAt")
     SELECT c."courseId", MAX(c."changedAt") AS "changedAt", MIN(c."changedAt") AS "firstAt", STRING_AGG(DISTINCT c."fields", ',') AS "fields"
       FROM "course_changes" c JOIN follows f ON f."courseId" = c."courseId", seen s
      WHERE c."fields" <> '${CLOSING_DATE}' AND c."changedAt" > f."since" AND c."changedAt" > s."seenAt" ${onlyCourseId ? 'AND c."courseId" = $2' : ''}
      GROUP BY c."courseId"
      ORDER BY MAX(c."changedAt") DESC`,
    ...(onlyCourseId ? [userId, onlyCourseId] : [userId]),
  )) as ChangedRow[];
  return rows.map((r) => ({
    courseId: r.courseId,
    changedAt: new Date(r.changedAt).toISOString(),
    since: new Date(r.firstAt).toISOString(), // where the app's What changed page starts
    fields: [...new Set(String(r.fields || '').split(',').filter(Boolean))],
  }));
}

/** GET /career/changes: the dashboard note. */
export async function myCourseChangesService(user: { id: string }) {
  const list = await changedForStudent(user.id);
  if (!list.length) return ok({ count: 0, courses: [] });
  const courses = await db.course.findMany({
    where: { id: { in: list.map((c) => c.courseId) } },
    select: { id: true, title: true, university: { select: { name: true } } },
  });
  const byId = new Map(courses.map((c) => [c.id, c]));
  const out = list
    .filter((c) => byId.has(c.courseId))
    .map((c) => ({ ...c, title: byId.get(c.courseId)!.title, school: byId.get(c.courseId)!.university.name, what: c.fields.map((f) => CHANGE_LABEL[f] || f) }));
  return ok({ count: out.length, courses: out });
}

/** POST /career/changes/seen: "Re-check my matches" or "Not now". */
export async function seenCourseChangesService(user: { id: string }) {
  await ensureCourseChangeTables();
  await db.$executeRawUnsafe(
    `INSERT INTO "course_change_seen" ("userId", "seenAt") VALUES ($1, CURRENT_TIMESTAMP)
     ON CONFLICT ("userId") DO UPDATE SET "seenAt" = CURRENT_TIMESTAMP`,
    user.id,
  );
  return ok({ seen: true });
}

/** How many students follow a course (saved it or were suggested it), for the review queue. */
export async function followersOf(courseId: string) {
  try {
    await ensureCourseChangeTables();
    const rows = (await db.$queryRawUnsafe(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT "userId" FROM "shortlist_items" WHERE "courseId" = $1
         UNION SELECT "userId" FROM "course_suggestions" WHERE "courseId" = $1
       ) u`,
      courseId,
    )) as { n: number }[];
    return Number(rows[0]?.n || 0);
  } catch {
    return 0;
  }
}
