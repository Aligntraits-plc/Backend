import { randomUUID } from 'crypto';
import { db } from '../config/db';

/*
  One results record per student.

  A student's exams (JAMB, WAEC, NECO...) live in one academic_records row, in ten numbered
  slots (ExamType1 to ExamType10, each with Subjects and SubGrades as JSON text). Some students
  ended up with two or more rows, because older pages created a new row each time. The
  Academic records page then edited one row while the courses read another, so changes to
  WAEC English and Mathematics seemed not to save.

  The student can always edit their results; nothing here locks them.

  What this file does:
    myRecord(userId)          the student's one row, merging any duplicates first
    saveExamsMerged(...)      saves exams into that row: an exam of the same type replaces the
                              old one, other exams are kept (used when an older page "creates")
    ensureOneRecordPerStudent at server start: merges every duplicate, then adds a unique rule
                              on userId so a second row can never be created again

  Merging never loses data silently: every row is copied into academic_records_merged (as
  JSON, with the time) before it is changed or deleted, so a merge can be checked or undone.
  When two rows hold the same exam type, the one with more grades filled in wins; on a tie,
  the newer row wins (ids are cuids, which sort by creation time).

  The unique rule is added with SQL, not in prisma/schema.prisma, because Prisma would then
  require the User model's academicRecords list to become a single field, which other code
  reads as a list. If you run `prisma db push`, it may drop this index; the server adds it
  again at the next start.
*/

const SLOTS = 10;

type Row = Record<string, any> & { id: string; userId: string };
export type SlotExam = { country: string | null; type: string; subjects: string | null; grades: string | null };

/** JAMB and UTME are the same exam; other exam names are compared without case or spaces. */
const examKey = (type: string) => {
  const t = type.trim().toUpperCase();
  return t === 'UTME' ? 'JAMB' : t;
};

const parse = (v: unknown): unknown[] => {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v.trim()) return [];
  try {
    const out = JSON.parse(v);
    return Array.isArray(out) ? out : [];
  } catch {
    return [];
  }
};
const filled = (e: SlotExam) => parse(e.grades).filter((g) => String(g ?? '').trim() !== '').length;

/** The exams held in a row, in slot order. Empty slots are skipped. */
export function examsOf(row: Record<string, any> | null | undefined): SlotExam[] {
  if (!row) return [];
  const out: SlotExam[] = [];
  for (let i = 1; i <= SLOTS; i++) {
    const type = String(row[`ExamType${i}`] ?? '').trim();
    if (!type) continue;
    const json = (v: unknown) => (Array.isArray(v) ? JSON.stringify(v) : v == null || v === '' ? null : String(v));
    out.push({ country: row[`ExamCountry${i}`] ?? null, type, subjects: json(row[`ExamType${i}Subjects`]), grades: json(row[`ExamType${i}SubGrades`]) });
  }
  return out;
}

/** All ten slots as column values: the given exams first, the rest cleared. */
export function slotsFor(exams: SlotExam[]): Record<string, string | null> {
  const data: Record<string, string | null> = {};
  for (let i = 0; i < SLOTS; i++) {
    const e = exams[i];
    data[`ExamCountry${i + 1}`] = e ? e.country : null;
    data[`ExamType${i + 1}`] = e ? e.type : null;
    data[`ExamType${i + 1}Subjects`] = e ? e.subjects : null;
    data[`ExamType${i + 1}SubGrades`] = e ? e.grades : null;
  }
  return data;
}

/** Merges lists of exams, oldest list first. One exam per type; see the header for who wins. */
export function mergeExamLists(lists: SlotExam[][], incomingWins = false): SlotExam[] {
  const byKey = new Map<string, SlotExam>();
  lists.forEach((list, li) => {
    const last = li === lists.length - 1;
    for (const e of list) {
      const key = examKey(e.type);
      const had = byKey.get(key);
      if (!had || (incomingWins && last) || filled(e) >= filled(had)) byKey.set(key, e);
    }
  });
  return [...byKey.values()].slice(0, SLOTS);
}

/* ---------- Archive of rows before a merge ---------- */

let archiveReady: Promise<void> | null = null;
function ensureArchive() {
  if (!archiveReady) {
    archiveReady = db
      .$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "academic_records_merged" (
          "id" TEXT NOT NULL,
          "userId" TEXT NOT NULL,
          "recordId" TEXT NOT NULL,
          "data" JSONB NOT NULL,
          "mergedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "academic_records_merged_pkey" PRIMARY KEY ("id")
        )`
      )
      .then(() => undefined)
      .catch((error) => {
        archiveReady = null;
        throw error;
      });
  }
  return archiveReady;
}

/** Folds a student's rows into the newest one. Returns that row (or null if none). */
async function mergeRows(userId: string): Promise<Row | null> {
  const rows = (await db.academicRecord.findMany({ where: { userId }, orderBy: { id: 'asc' } })) as Row[];
  if (rows.length <= 1) return rows[0] ?? null;

  await ensureArchive();
  const keep = rows[rows.length - 1];
  const others = rows.slice(0, -1);
  const merged = slotsFor(mergeExamLists(rows.map(examsOf)));

  const saved = await db.$transaction(async (tx) => {
    for (const r of rows) {
      await tx.$executeRaw`INSERT INTO "academic_records_merged" ("id", "userId", "recordId", "data") VALUES (${randomUUID()}, ${userId}, ${r.id}, ${JSON.stringify(r)}::jsonb)`;
    }
    await tx.academicRecord.deleteMany({ where: { id: { in: others.map((r) => r.id) } } });
    return tx.academicRecord.update({ where: { id: keep.id }, data: merged as any });
  });
  console.log(`Results: merged ${rows.length} records into one for user ${userId}`);
  return saved as Row;
}

/** The student's one results row, or null. Duplicates are merged first. */
export async function myRecord(userId: string): Promise<Row | null> {
  return mergeRows(userId);
}

/**
 * Saves exams into the student's row, keeping the exams not mentioned.
 * Used when an older page posts a "new" record: it now updates the one row instead.
 */
export async function saveExamsMerged(userId: string, incoming: SlotExam[]): Promise<Row> {
  const current = await myRecord(userId);
  if (!current) {
    try {
      return (await db.academicRecord.create({ data: { userId, ...(slotsFor(mergeExamLists([incoming])) as any) } })) as Row;
    } catch (error: any) {
      // Two saves at the same moment: the unique rule stopped the second row. Save into the first.
      if (error?.code !== 'P2002') throw error;
      return saveExamsMerged(userId, incoming);
    }
  }
  const data = slotsFor(mergeExamLists([examsOf(current), incoming], true));
  return (await db.academicRecord.update({ where: { id: current.id }, data: data as any })) as Row;
}

/** Server start: merge every student's duplicates, then forbid new ones. Safe to run again. */
export async function ensureOneRecordPerStudent(): Promise<void> {
  try {
    const dupes = await db.$queryRaw<{ userId: string }[]>`SELECT "userId" FROM "academic_records" GROUP BY "userId" HAVING COUNT(*) > 1`;
    let failed = 0;
    for (const { userId } of dupes) {
      try {
        await mergeRows(userId);
      } catch (error) {
        failed++;
        console.error(`Results: could not merge records for user ${userId}:`, error);
      }
    }
    if (dupes.length) console.log(`Results: ${dupes.length} students had more than one record; ${dupes.length - failed} merged.`);
    if (failed) return; // the unique rule would fail; try again at the next start
    await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "academic_records_userId_key" ON "academic_records"("userId")`);
  } catch (error) {
    console.error('Results: one record per student check failed:', error);
  }
}
