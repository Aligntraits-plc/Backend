/*
  Ally on reports (22 Dec 2026).

  An Automate feature with three parts, each with its own switch:
    report    Ally writes the personality report (hero line, the two "who you are"
              paragraphs, strengths and growth points) from the student's scores and answers.
    careers   Ally picks the 4 careers, from the careers AlignTraits has courses for, using the
              career answers, the rules' scores for each career and the trait scores, and writes
              one reason for each.
    courses   Ally chooses the Reach, Realistic match and Safety net picks for a career, only from
              the courses AlignTraits' rules say the student qualifies for or is within reach of
              in that tier, and writes one reason for each.

  The admission check, chances, costs and the tier labels always come from the rules. No name,
  email or phone number is sent: the report uses "{name}", filled in here.

  Each answer is kept: a report is written once (career_reports), and course picks are kept per
  student, career and set of candidate courses (ally_course_picks), so the page, the parent link
  and the printout always match. When Automate or this feature is off, the credit or budget runs
  out, or Ally takes too long (20 seconds for a report, 12 for picks), the rules decide, and that decision is kept too.

  Students see no AI label (Tosin, 22 Dec 2026).
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { TRAITS, rankTraits, type TraitKey, type TraitScores } from '../careerReport/personality';
import { careerLabel, type ReportWriting } from '../careerReport/reportWriter';
import { ALLY_RULES, askJson, hasApiKey } from './claude';
import { finishRun, getSettings, startRun } from './store';
import type { FeatureDef } from './features';

/* 23 Dec 2026: was 8 seconds for both. 3 of the first 4 answers were cut off or late. */
export const ALLY_TIMEOUT_MS = Math.max(1000, Number(process.env.ALLY_REPORT_TIMEOUT_MS || 20000));
export const ALLY_PICKS_TIMEOUT_MS = Math.min(ALLY_TIMEOUT_MS, 12000);
export type ReportPart = 'report' | 'careers' | 'courses';
export const REPORT_PARTS: ReportPart[] = ['report', 'careers', 'courses'];

/** Is this part on right now? (Automate on, the feature on, the part on, a key, not stopped.) */
export async function allyPartOn(part: ReportPart) {
  const s = await getSettings();
  const f: any = s.features.allyReports;
  return !!(s.enabled && !s.stoppedReason && hasApiKey() && f?.on && (f.parts?.[part] ?? true));
}

class TooSlow extends Error {}
async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new TooSlow('slow')), ms)))]);
  } finally {
    if (t) clearTimeout(t);
  }
}

/* ----------------------------- personality report and careers ----------------------------- */

const SYSTEM = `${ALLY_RULES}
You write AlignTraits career reports for Nigerian secondary school students and school leavers (mostly 14 to 19). Warm, specific and honest. No labels or diagnoses. Growth points are things to practise, never flaws. Never mention admission chances. Write "{name}" where the student's first name goes.`;

const clip = (v: unknown, min: number, max: number) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s.length >= min ? s.slice(0, max) : '';
};

export type AllyReport = { careers?: { key: string; reason: string }[]; writing?: Partial<Pick<ReportWriting, 'heroLine' | 'who' | 'strengths' | 'growth'>> };

/**
  Asks Ally for the parts that are on. Returns null when nothing is on, or Ally failed or was slow
  (the caller then keeps the rules' report).
*/
export async function allyReport(input: {
  scores: TraitScores;
  answers: { question: string; answer: string }[];
  ruleCareers: string[];
  careerScores: Record<string, number>;
  /** 23 Dec 2026: every career with its answers, personality fit and courses they qualify for on subjects. */
  facts?: { key: string; answers: number; personality: number; coursesYouQualifyFor: number | null }[];
}): Promise<AllyReport | null> {
  const doReport = await allyPartOn('report');
  const doCareers = await allyPartOn('careers');
  if (!doReport && !doCareers) return null;
  // Loaded here, not at the top: courseMatchService uses this file too.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { CAREER_COURSES } = require('../admission/courseMatchService') as { CAREER_COURSES: Record<string, string[]> };
  // "Mid-Level Mgmt" reads "Management" too, so it would show twice.
  const allowed = Object.keys(CAREER_COURSES).filter((k) => k !== 'Mid-Level Mgmt');
  const ranked = rankTraits(input.scores);
  const traits = ranked.map((k: TraitKey) => `${TRAITS[k].name}: ${input.scores[k]} out of 100`).join('; ');
  const candidates = input.facts?.length
    ? input.facts.filter((f) => allowed.includes(f.key)).map((f) => ({ key: f.key, label: careerLabel(f.key), answers: f.answers, personalityFit: f.personality, coursesYouQualifyFor: f.coursesYouQualifyFor }))
    : allowed.map((k) => ({ key: k, label: careerLabel(k), answers: Number(input.careerScores[k] || 0) })).sort((a, b) => b.answers - a.answers);
  const subjectsKnown = !!input.facts?.some((f) => f.coursesYouQualifyFor !== null);

  const tasks: string[] = [];
  if (doCareers)
    tasks.push(
      `Pick the 4 careers that fit this student best, best first, only from the list of careers (use the "key" exactly). "answers" counts how many of the student's career answers pointed to that career; "personalityFit" (0 to 100) is how well their trait scores fit it.${
        subjectsKnown
          ? ` "coursesYouQualifyFor" is how many university courses in that career their school subjects and grades already qualify them for. Prefer careers they qualify for; pick a career with 0 only when their answers point to it strongly, and never as the first career.`
          : ''
      } The four careers should make sense together for one student. For each, one reason in plain words under 160 characters that points to a specific answer or score of theirs.`,
    );
  else tasks.push(`Their careers are already chosen: ${JSON.stringify(input.ruleCareers)}. Leave "careers" empty.`);
  if (doReport)
    tasks.push(
      `Write the personality report: "heroLine" (one sentence under 140 characters), "who" (two paragraphs, each 60 to 120 words, about how they think, work and get on with people, using their real scores; the second paragraph ends by linking their traits to their first career), "strengths" (3 short sentences) and "growth" (3 short sentences, framed as things to practise). Make every strength and growth point personal to this student: each one names a specific answer they gave or a specific score of theirs, and says what it looks like in school or daily life. No line that could fit any student, and no two lines that say the same thing.`,
    );
  else tasks.push('Leave "heroLine", "who", "strengths" and "growth" empty.');

  const run = await startRun('allyReports', false, 'claude');
  try {
    const parsed = await withTimeout(
      askJson<any>(
        {
          run,
          system: SYSTEM,
          prompt: `Trait scores: ${traits}.
Career survey answers: ${JSON.stringify(input.answers.slice(0, 40))}
Careers AlignTraits has courses for: ${JSON.stringify(candidates)}

${tasks.join('\n')}`,
          maxTokens: 4000,
        },
        '{"careers":[{"key":"...","reason":"..."}],"heroLine":"...","who":["...","..."],"strengths":["...","...","..."],"growth":["...","...","..."]}',
      ),
      ALLY_TIMEOUT_MS,
    );
    const out: AllyReport = {};
    if (doCareers) {
      const seen = new Set<string>();
      const picks = (Array.isArray(parsed?.careers) ? parsed.careers : [])
        .map((c: any) => ({ key: String(c?.key || ''), reason: clip(c?.reason, 10, 200) }))
        .filter((c: { key: string; reason: string }) => allowed.includes(c.key) && c.reason && !seen.has(c.key) && (seen.add(c.key), true))
        .slice(0, 4);
      // Ally's usable picks come first; the rules fill any place left, with their own reason.
      if (picks.length) {
        const rest = [...input.ruleCareers, ...candidates.map((c) => c.key)].filter((k) => allowed.includes(k) && !seen.has(k) && (seen.add(k), true));
        out.careers = [...picks, ...rest.map((key) => ({ key, reason: '' }))].slice(0, 4);
      }
    }
    if (doReport) {
      const who = Array.isArray(parsed?.who) ? parsed.who.map((p: unknown) => clip(p, 80, 1200)) : [];
      const strengths = (Array.isArray(parsed?.strengths) ? parsed.strengths : []).map((x: unknown) => clip(x, 10, 220)).filter(Boolean).slice(0, 3);
      const growth = (Array.isArray(parsed?.growth) ? parsed.growth : []).map((x: unknown) => clip(x, 10, 220)).filter(Boolean).slice(0, 3);
      const heroLine = clip(parsed?.heroLine, 10, 180);
      // Keep every part that is usable; the rules write only the parts that are not.
      const writing: NonNullable<AllyReport['writing']> = {};
      if (heroLine) writing.heroLine = heroLine;
      if (who[0] && who[1]) writing.who = [who[0], who[1]];
      if (strengths.length === 3) writing.strengths = strengths;
      if (growth.length === 3) writing.growth = growth;
      if (Object.keys(writing).length) out.writing = writing;
    }
    run.items = (out.careers ? 1 : 0) + (out.writing ? 1 : 0);
    await finishRun(run, run.items ? 'done' : 'failed', run.items ? undefined : "Ally's answer could not be used, so the rules wrote the report");
    return run.items ? out : null;
  } catch (e: any) {
    await finishRun(run, 'failed', e instanceof TooSlow ? `Ally took longer than ${ALLY_TIMEOUT_MS / 1000} seconds, so the rules wrote the report` : String(e?.message || e)).catch(() => undefined);
    return null;
  }
}

/** Puts the student's first name where Ally wrote {name}. */
export function fillName(text: string, name: string) {
  return text.replace(/\{name\}/g, name || 'You');
}

/* ----------------------------- course picks ----------------------------- */

let ready: Promise<void> | null = null;
function ensurePicksTable() {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ally_course_picks" (
        "userId" TEXT NOT NULL,
        "career" TEXT NOT NULL,
        "key" TEXT NOT NULL,
        "picks" JSONB NOT NULL,
        "by" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "ally_course_picks_pkey" PRIMARY KEY ("userId", "career", "key")
      )`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

type Tier = 'reach' | 'realistic' | 'safety';
type Candidate = { courseId: string; title: string; school: string; schoolId: string; region: string | null; tier: Tier; chance: number; yearOneCost: number | null; ranking: { label: string; source: string } | null; fromCareer: string | null };
export type CoursePicks = Partial<Record<Tier, { courseId: string; reason: string }>>;

/**
  Ally's Reach, Realistic match and Safety net picks for one career. Only courses the rules put in
  that tier can be picked, each at a different university. Returns null when the rules should pick
  (part off, nothing to choose from, or Ally failed); the caller keeps its own picks.
  `cacheOnly` (the parent link) never asks Ally.
*/
export async function allyCoursePicks(input: {
  userId: string;
  career: string;
  careerLabel: string;
  candidates: Candidate[];
  scores: TraitScores | null;
  region: string | null;
  cacheOnly?: boolean;
}): Promise<CoursePicks | null> {
  const pool: Record<Tier, Candidate[]> = { reach: [], realistic: [], safety: [] };
  for (const c of input.candidates) if (pool[c.tier] && pool[c.tier].length < 12) pool[c.tier].push(c);
  const all = [...pool.reach, ...pool.realistic, ...pool.safety];
  if (!all.length) return null;
  const key = crypto
    .createHash('sha1')
    .update(all.map((c) => `${c.courseId}:${c.tier}`).sort().join('|'))
    .digest('hex')
    .slice(0, 20);
  await ensurePicksTable();
  const kept = (await db.$queryRawUnsafe(`SELECT "picks", "by" FROM "ally_course_picks" WHERE "userId" = $1 AND "career" = $2 AND "key" = $3`, input.userId, input.career, key)) as { picks: any; by: string }[];
  if (kept[0]) return kept[0].by === 'ally' ? (kept[0].picks as CoursePicks) : null;
  if (input.cacheOnly || !(await allyPartOn('courses'))) return null;

  const run = await startRun('allyReports', false, 'claude');
  let picks: CoursePicks | null = null;
  try {
    const traits = input.scores ? rankTraits(input.scores).map((k) => `${TRAITS[k].name} ${input.scores![k]}`).join(', ') : 'not known';
    const list = (t: Tier) =>
      pool[t].map((c) => ({ id: c.courseId, course: c.title, university: c.school, state: c.region, yearOneCostNaira: c.yearOneCost, chance: c.chance, ranking: c.ranking ? `${c.ranking.label}, ${c.ranking.source}` : null, relatedCareer: c.fromCareer }));
    const parsed = await withTimeout(
      askJson<any>(
        {
          run,
          system: `${ALLY_RULES}\nYou help Nigerian students choose between university courses they already qualify for. You never change a course's tier, chance or cost.`,
          prompt: `Career: ${input.careerLabel}. The student's traits (out of 100): ${traits}. They live in ${input.region || 'Nigeria'}.
For each tier, choose the one course that suits this student best, from that tier's list only, each at a different university. Weigh how well the course fits the career and their traits, the year one cost, the ranking and how close it is to home. Give one plain reason for each, under 120 characters, that a student would understand. Do not mention chances or promise admission.
Reach: ${JSON.stringify(list('reach'))}
Realistic match: ${JSON.stringify(list('realistic'))}
Safety net: ${JSON.stringify(list('safety'))}
Use null for a tier with an empty list.`,
          maxTokens: 1500,
        },
        '{"reach":{"id":"...","reason":"..."}|null,"realistic":{"id":"...","reason":"..."}|null,"safety":{"id":"...","reason":"..."}|null}',
      ),
      ALLY_PICKS_TIMEOUT_MS,
    );
    const out: CoursePicks = {};
    const usedSchools = new Set<string>();
    for (const t of ['reach', 'realistic', 'safety'] as Tier[]) {
      const id = String(parsed?.[t]?.id || '');
      const hit = pool[t].find((c) => c.courseId === id);
      const reason = clip(parsed?.[t]?.reason, 8, 160);
      if (hit && reason && !usedSchools.has(hit.schoolId)) {
        out[t] = { courseId: hit.courseId, reason };
        usedSchools.add(hit.schoolId);
      }
    }
    picks = Object.keys(out).length ? out : null;
    run.items = Object.keys(out).length;
    await finishRun(run, picks ? 'done' : 'failed', picks ? undefined : "Ally's picks could not be used, so the rules picked");
  } catch (e: any) {
    await finishRun(run, 'failed', e instanceof TooSlow ? `Ally took longer than ${ALLY_PICKS_TIMEOUT_MS / 1000} seconds, so the rules picked` : String(e?.message || e)).catch(() => undefined);
  }
  // Keep the decision either way, so the page, the parent link and the printout match.
  await db
    .$executeRawUnsafe(
      `INSERT INTO "ally_course_picks" ("userId","career","key","picks","by") VALUES ($1,$2,$3,$4::jsonb,$5) ON CONFLICT DO NOTHING`,
      input.userId,
      input.career,
      key,
      JSON.stringify(picks || {}),
      picks ? 'ally' : 'rules',
    )
    .catch(() => undefined);
  return picks;
}

/* ----------------------------- for the admin page ----------------------------- */

export async function allyReportsInfo(since: Date) {
  const rows = (await db.$queryRawUnsafe(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE "status" <> 'done')::int AS rules, COALESCE(SUM("costUsd"), 0)::float AS cost
       FROM "automation_runs" WHERE "feature" = 'allyReports' AND "startedAt" >= $1`,
    since,
  )) as { total: number; rules: number; cost: number }[];
  const s = await getSettings();
  const f: any = s.features.allyReports || {};
  return {
    parts: Object.fromEntries(REPORT_PARTS.map((p) => [p, f.parts?.[p] ?? true])),
    month: { asked: Number(rows[0]?.total || 0), fromRules: Number(rows[0]?.rules || 0), cost: Number(rows[0]?.cost || 0) },
  };
}

export const allyReports: FeatureDef = {
  key: 'allyReports',
  label: 'Ally on reports',
  cron: '',
  event: true,
  when: 'When a student finishes the survey or opens their course picks',
  what: "Writes each new student's personality report and picks their careers and courses, only from courses they qualify for or are within reach of.",
  whenOff: 'The report and picks come from the current rules',
  drafts: false,
  hasDefault: false,
  async run() {
    /* Runs when a student finishes the survey or opens their course picks, not on a schedule. */
  },
};
