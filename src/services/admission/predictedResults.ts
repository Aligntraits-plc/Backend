/*
  Predicted results, for SS2 students and anyone without WAEC or JAMB yet.

  The student gives five subjects (English and Mathematics fixed, three they pick)
  with a score out of 100 for each of their last two school terms.
    - Each subject's average over the two terms gives a predicted WAEC grade
      (WAEC bands: A1 75 to 100, B2 70 to 74, B3 65 to 69, C4 60 to 64, C5 55 to 59,
      C6 50 to 54, D7 45 to 49, E8 40 to 44, F9 below 40).
    - Predicted UTME: each JAMB subject's average x 0.85, over English and the three
      subjects that best fit the course, shown as a range of plus or minus 15.
    - Matches use the LOW end of the range, so a predicted Safety net is cautious.
  Schools mark differently and real UTME scores often come in lower than school
  averages, so the factor is conservative. When real results arrive we keep both,
  which is how the factor gets tuned later.

  Table: predicted_results (userId key, classLevel, terms, subjects, createdAt ms)
*/
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { normSubject, optionsOf, type StudentExam } from './admissionRules';

export const PREDICT_FACTOR = Math.min(1, Math.max(0.5, Number(process.env.PREDICTED_UTME_FACTOR ?? 0.85) || 0.85));
export const PREDICT_RANGE = 15;
const CLASSES = ['SS1', 'SS2', 'SS3', 'Finished'];

let ready: Promise<void> | null = null;
export function ensurePredictedTables(): Promise<void> {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "predicted_results" (
        "userId" TEXT NOT NULL,
        "classLevel" TEXT,
        "terms" TEXT NOT NULL,
        "subjects" TEXT NOT NULL,
        "createdAt" BIGINT NOT NULL,
        CONSTRAINT "predicted_results_pkey" PRIMARY KEY ("userId")
      )`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

export type PredictedSubject = { name: string; t1: number; t2: number; average: number; grade: string };
export type Predicted = { classLevel: string | null; terms: string[]; subjects: PredictedSubject[]; createdAt: number };

export function waecGrade(avg: number): string {
  if (avg >= 75) return 'A1';
  if (avg >= 70) return 'B2';
  if (avg >= 65) return 'B3';
  if (avg >= 60) return 'C4';
  if (avg >= 55) return 'C5';
  if (avg >= 50) return 'C6';
  if (avg >= 45) return 'D7';
  if (avg >= 40) return 'E8';
  return 'F9';
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export async function savePredictedService(user: { id: string }, input: Record<string, any>) {
  await ensurePredictedTables();
  const classLevel = CLASSES.includes(String(input?.classLevel)) ? String(input.classLevel) : null;
  const terms = Array.isArray(input?.terms) ? input.terms.map((t: unknown) => String(t).slice(0, 40)).slice(0, 2) : [];
  const raw = Array.isArray(input?.subjects) ? input.subjects : [];
  const subjects: PredictedSubject[] = [];
  const seen = new Set<string>();
  for (const s of raw) {
    const name = String(s?.name || '').trim().slice(0, 60);
    const t1 = Number(s?.t1);
    const t2 = Number(s?.t2);
    if (!name) continue;
    if (![t1, t2].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)) return fail(400, `Enter scores from 0 to 100 for ${name}.`);
    const key = normSubject(name);
    if (seen.has(key)) return fail(400, `${name} is listed twice. Pick five different subjects.`);
    seen.add(key);
    const average = round1((t1 + t2) / 2);
    subjects.push({ name, t1, t2, average, grade: waecGrade(average) });
  }
  if (subjects.length !== 5) return fail(400, 'Enter five subjects with a score for each term.');
  if (!seen.has('english') || !seen.has('mathematics')) return fail(400, 'English and Mathematics must be two of your five subjects.');
  const createdAt = Date.now();
  await db.$executeRawUnsafe(
    `INSERT INTO "predicted_results" ("userId","classLevel","terms","subjects","createdAt") VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT ("userId") DO UPDATE SET "classLevel" = EXCLUDED."classLevel", "terms" = EXCLUDED."terms", "subjects" = EXCLUDED."subjects", "createdAt" = EXCLUDED."createdAt"`,
    user.id, classLevel, JSON.stringify(terms), JSON.stringify(subjects), createdAt
  );
  const general = predictedUtmeGeneral(subjects);
  return ok({ classLevel, terms, subjects, createdAt, utme: general }, 'Predicted results saved', 201);
}

export async function getPredicted(userId: string): Promise<Predicted | null> {
  await ensurePredictedTables();
  const rows = await db.$queryRawUnsafe<any[]>(`SELECT * FROM "predicted_results" WHERE "userId" = $1`, userId);
  if (!rows[0]) return null;
  try {
    return { classLevel: rows[0].classLevel, terms: JSON.parse(rows[0].terms), subjects: JSON.parse(rows[0].subjects), createdAt: Number(rows[0].createdAt) };
  } catch {
    return null;
  }
}

/** Removes the student's predicted results (Settings, Academic records, 8 December 2026). */
export async function deletePredictedService(user: { id: string }) {
  await ensurePredictedTables();
  await db.$executeRawUnsafe(`DELETE FROM "predicted_results" WHERE "userId" = $1`, user.id);
  return ok(null, 'Predicted results removed.');
}

export async function myPredictedService(user: { id: string }) {
  const p = await getPredicted(user.id);
  return ok(p ? { ...p, utme: predictedUtmeGeneral(p.subjects) } : null);
}

const subjectScore = (avg: number) => Math.round(avg * PREDICT_FACTOR);

/** A general predicted UTME from English and the three strongest other subjects (for the form's preview). */
export function predictedUtmeGeneral(subjects: PredictedSubject[]) {
  const english = subjects.find((s) => normSubject(s.name) === 'english');
  const others = subjects.filter((s) => s !== english).sort((a, b) => b.average - a.average).slice(0, 3);
  const total = [english, ...others].filter(Boolean).reduce((a, s) => a + subjectScore(s!.average), 0);
  return { total, low: Math.max(0, total - PREDICT_RANGE), high: Math.min(400, total + PREDICT_RANGE), subjects: [english, ...others].filter(Boolean).map((s) => s!.name) };
}

/**
 * The student's exams as the course check expects them, built for one course:
 * WAEC from the predicted grades, and a JAMB made of English plus the three of their
 * subjects that best fit this course, scored at the LOW end of the range.
 */
export function predictedExamsFor(course: { requirements: string[][] } | null, p: Predicted): { exams: StudentExam[]; total: number; low: number; high: number } {
  const english = p.subjects.find((s) => normSubject(s.name) === 'english');
  const rest = p.subjects.filter((s) => s !== english);
  const wanted = (course?.requirements || []).filter((opts) => !opts.includes('english'));
  const chosen: PredictedSubject[] = [];
  for (const opts of wanted) {
    const hit = rest.find((s) => !chosen.includes(s) && opts.includes(normSubject(s.name)));
    if (hit) chosen.push(hit);
    if (chosen.length === 3) break;
  }
  for (const s of [...rest].sort((a, b) => b.average - a.average)) {
    if (chosen.length >= 3) break;
    if (!chosen.includes(s)) chosen.push(s);
  }
  const jambSubjects = [english, ...chosen].filter(Boolean) as PredictedSubject[];
  const scores = jambSubjects.map((s) => subjectScore(s.average));
  const total = scores.reduce((a, b) => a + b, 0);
  const low = Math.max(0, total - PREDICT_RANGE);
  // Spread the low end over the four subjects, so the check sees the cautious total.
  const share = jambSubjects.length ? (total - low) / jambSubjects.length : 0;
  return {
    exams: [
      { examType: 'JAMB', subjects: jambSubjects.map((s) => s.name), grades: scores.map((n) => String(Math.max(0, n - share))) },
      { examType: 'WAEC', subjects: p.subjects.map((s) => s.name), grades: p.subjects.map((s) => s.grade) },
    ],
    total,
    low,
    high: Math.min(400, total + PREDICT_RANGE),
  };
}

export { optionsOf };
