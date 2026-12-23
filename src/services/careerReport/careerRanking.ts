import { db } from '../../config/db';
import { CAREER_PERSONALITY_DATA } from '../../types/careerPersonalityData';
import type { TraitScores } from './personality';

/*
  Choosing the four careers on a new report (23 Dec 2026). New reports only: reports already
  made keep their careers.

  Each career AlignTraits has courses for is ranked by:
    1. Subjects, when the student's JAMB subjects or predicted results are known: careers where
       they qualify for at least one course on subjects come before careers where they qualify
       for none. A career is never removed, only moved down.
    2. How many of their career answers pointed to it.
    3. How well it fits their personality scores (ties used to go to whichever career came
       first in the answer list, which favoured Engineering).
  Order: careers their answers point to that their subjects fit; then careers close to those that
  their subjects fit; then careers their answers point to that their subjects don't fit yet. The
  career their answers point to most always stays on the report. The top four go on the report.
  With Ally on, Ally sees the same three facts for every career.
*/

type CourseLite = { id: string; title: string; programLevel: string | null; category: { name: string } | null; [k: string]: any };

let cache: { at: number; rows: CourseLite[] } | null = null;
const CACHE_MS = 10 * 60 * 1000;

/** Every course, read once every 10 minutes, for the subject check. */
async function allCourses(): Promise<CourseLite[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { EXAM_FIELDS_SELECT } = require('../studentInsights');
  const rows = (await db.course.findMany({
    select: { id: true, title: true, programLevel: true, category: { select: { name: true } }, ...EXAM_FIELDS_SELECT },
    take: 20000,
  })) as unknown as CourseLite[];
  cache = { at: Date.now(), rows };
  return rows;
}

/** Personality fit, 0 to 100: the student's trait scores weighted by what the career leans on. */
export function personalityFit(career: string, scores: TraitScores | null | undefined): number {
  const d: any = (CAREER_PERSONALITY_DATA as any)[career];
  if (!d || !scores) return 0;
  const w = { curiosity: d.openness || 0, organisation: d.conscientiousness || 0, social: d.extraversion || 0, cooperation: d.agreeableness || 0, calm: d.neuroticism || 0 };
  const total = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  return Math.round((Object.entries(w) as [keyof TraitScores, number][]).reduce((a, [k, v]) => a + v * Number(scores[k] || 0), 0) / total);
}

/**
 * How many undergraduate courses the student qualifies for on subjects (JAMB subjects and
 * O'level), per career. Null when no results or predicted results are saved yet.
 */
export async function subjectFit(userId: string): Promise<Record<string, number> | null> {
  // Loaded here: courseMatchService imports the career report service.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cm = require('../admission/courseMatchService');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { checkCourse, courseRequirements } = require('../admission/admissionRules');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { getPredicted, predictedExamsFor } = require('../admission/predictedResults');
  const exams = await cm.realExams(userId);
  const predicted = cm.hasJamb(exams) ? null : await getPredicted(userId);
  if (!cm.hasJamb(exams) && !predicted) return null;
  const rows = await allCourses();
  const careers: Record<string, string[]> = cm.CAREER_COURSES;
  const out: Record<string, number> = {};
  const ok = new Map<string, boolean>();
  const qualifies = (c: CourseLite) => {
    if (ok.has(c.id)) return ok.get(c.id)!;
    const req = courseRequirements(c);
    let yes = false;
    if (req.utme.length) {
      const e = predicted ? predictedExamsFor({ requirements: req.utme[0].requirements }, predicted).exams : exams;
      const r = checkCourse(c, e);
      yes = !!(r.subjectsOk && r.olevelOk);
    }
    ok.set(c.id, yes);
    return yes;
  };
  for (const [career, words] of Object.entries(careers)) {
    let n = 0;
    for (const c of rows) {
      const t = c.title.toLowerCase();
      const cat = (c.category?.name || '').toLowerCase();
      if (!words.some((w) => t.includes(w) || cat.includes(w))) continue;
      if (!cm.fitsCareer(career, c)) continue;
      if (qualifies(c)) n++;
    }
    out[career] = n;
  }
  return out;
}

export type CareerFacts = { key: string; answers: number; personality: number; coursesYouQualifyFor: number | null };

/** All careers with the three facts, best first. */
export function rankCareers(allowed: string[], answers: Record<string, number>, scores: TraitScores | null, subjects: Record<string, number> | null): CareerFacts[] {
  const facts = allowed.map((key) => ({
    key,
    answers: Number(answers[key] || 0),
    personality: personalityFit(key, scores),
    coursesYouQualifyFor: subjects ? Number(subjects[key] || 0) : null,
  }));
  // Enough courses to choose from: at least 3 they qualify for on subjects (or subjects not known).
  const fits = (f: CareerFacts) => f.coursesYouQualifyFor === null || f.coursesYouQualifyFor >= MIN_COURSES;
  const byAnswers = (a: CareerFacts, b: CareerFacts) => b.answers - a.answers || b.personality - a.personality || a.key.localeCompare(b.key);
  const byFit = (a: CareerFacts, b: CareerFacts) => b.personality - a.personality || b.answers - a.answers || a.key.localeCompare(b.key);
  // 1. Careers their answers point to and their subjects fit.
  const first = facts.filter((f) => f.answers > 0 && fits(f)).sort(byAnswers);
  // 2. Careers close to those (RELATED_CAREERS) that their subjects fit, best personality fit first.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RELATED_CAREERS } = require('../admission/courseMatchService');
  const near = new Set<string>(first.flatMap((f) => (RELATED_CAREERS[f.key] || []) as string[]));
  const second = facts.filter((f) => !first.includes(f) && near.has(f.key) && fits(f)).sort(byFit);
  // 3. Careers their answers point to but their subjects don't fit yet.
  const third = facts.filter((f) => f.answers > 0 && !fits(f)).sort(byAnswers);
  // 4. Everything else their subjects fit, then the rest.
  const used = new Set([...first, ...second, ...third]);
  const fourth = facts.filter((f) => !used.has(f) && fits(f)).sort(byFit);
  const fifth = facts.filter((f) => !used.has(f) && !fits(f)).sort(byFit);
  const sorted = [...first, ...second, ...third, ...fourth, ...fifth];
  // The career their answers point to most stays on the report, fourth, even when their subjects
  // don't fit it yet: they should see it, and its course page shows the routes in.
  const favourite = facts.slice().sort(byAnswers)[0];
  const top = sorted.slice(0, 4);
  if (favourite && favourite.answers > 0 && !top.includes(favourite) && favourite.answers > (top[0]?.answers ?? 0)) {
    const rest = sorted.filter((f) => f !== favourite);
    return [...rest.slice(0, 3), favourite, ...rest.slice(3)];
  }
  return sorted;
}
export const MIN_COURSES = 3;
