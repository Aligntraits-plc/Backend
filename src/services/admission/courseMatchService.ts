/*
  Course matches for one career on the student's report.

  For every course linked to the career we check JAMB subjects, O'level grades and
  the UTME score against the course's effective cut-off (see ./chance), then give an
  estimated chance and a tier.

  Always three tiers (agreed 29 November):
    1. the chosen career, all universities, three different schools;
    2. then the student's other careers, labelled "From a related career";
    3. a high scorer, above the cut-off of every course (agreed 2 December):
         Reach becomes the most competitive course they qualify for ("Most competitive");
         the page says plainly that every option is above the cut-off;
       and for anyone, an empty Realistic match takes the course whose chance is closest
       to 65% at another school. Each card keeps its real estimated chance, never 100%;
    4. nothing reaches a Safety net: the card becomes "Ways to a safe option", an honest
       plan instead of a fake match.

  Course matches need a subscription. Without one, only counts go to the browser.
  Partner universities (5 December 2026): see ../university/studentSide.ts. Subscribed
  students only; never on the parent link or a practice what-if.
  The first time a student sees their matches, the three top picks fill any EMPTY
  Reach, Realistic match and Safety net slots on the dashboard; slots the student
  already filled are never replaced.
*/
import { db } from '../../config/db';
import { myRecord } from '../academicRecordStore';
import { fail, ok } from '../communityRules';
import { EXAM_FIELDS_SELECT } from '../studentInsights';
import { checkCourse, courseRequirements, parseList, type StudentExam } from './admissionRules';
import { CHANCE_FLOOR, chanceLabel, effectiveCutOff, estimateChance, scoreSentence, tierOf, TIER_LABELS, type Tier } from './chance';
import { rankingOf, schoolDataFor } from './admissionDataService';
import { getPredicted, predictedExamsFor, predictedUtmeGeneral } from './predictedResults';
import { reportForUser } from '../careerReport/careerReportService';
import { careerLabel } from '../careerReport/reportWriter';
import { partnerPicks, type PartnerTag } from '../university/studentSide';
import { allyCoursePicks } from '../automation/allyReports';
import { changedForStudent, noteSuggested } from '../automation/courseChanges';

/* Career -> words that appear in course titles (and category names). */
export const CAREER_COURSES: Record<string, string[]> = {
  IT: ['computer', 'software', 'information technology', 'cyber', 'information system', 'data science'],
  Engineering: ['engineering'],
  'Data Science': ['data science', 'statistics', 'computer science', 'mathematics'],
  Research: ['biochemistry', 'microbiology', 'chemistry', 'physics', 'biology'],
  Writing: ['english', 'mass communication', 'literature', 'journalism', 'creative writing'],
  Medicine: ['medicine', 'surgery', 'mbbs', 'dentistry', 'dental'],
  // Nursing and Pharmacy are careers of their own (23 Dec 2026). Healthcare keeps the rest.
  Nursing: ['nursing', 'midwifery'],
  Pharmacy: ['pharmacy', 'pharm.d', 'pharmd', 'pharmaceutical'],
  Healthcare: ['physiotherapy', 'medical laboratory', 'public health', 'radiography', 'nutrition'],
  Psychology: ['psychology'],
  Counseling: ['counselling', 'counseling', 'psychology'],
  'Social Work': ['social work', 'sociology'],
  Teaching: ['education'],
  HR: ['human resource', 'industrial relations', 'business administration'],
  Law: ['law'],
  Government: ['political science', 'public administration', 'international relations'],
  Accounting: ['accounting', 'accountancy'],
  Finance: ['finance', 'banking', 'actuarial'],
  Banking: ['banking', 'finance'],
  Economics: ['economics'],
  Marketing: ['marketing', 'mass communication', 'advertising'],
  Sales: ['marketing', 'business administration'],
  'Public Relations': ['mass communication', 'public relations', 'journalism'],
  Business: ['business administration', 'management', 'entrepreneurship'],
  Management: ['business administration', 'management'],
  'Mid-Level Mgmt': ['business administration', 'management'],
  Entrepreneurship: ['entrepreneurship', 'business administration'],
  Startups: ['entrepreneurship', 'computer science', 'business administration'],
  Consulting: ['economics', 'business administration', 'management'],
  'Support/Admin': ['office', 'secretarial', 'business administration', 'public administration'],
};
const keywordsFor = (career: string) => CAREER_COURSES[career] || [careerLabel(career).toLowerCase()];

/*
  Related careers (23 Dec 2026). When a career has nothing for a tier, even after the
  "most competitive" and "closest to 65%" fallbacks inside the same career, the page may
  borrow from these careers only, in this order. Marketing never shows an Engineering course.
*/
export const RELATED_CAREERS: Record<string, string[]> = {
  IT: ['Data Science', 'Engineering', 'Startups'],
  Engineering: ['IT', 'Data Science', 'Research'],
  'Data Science': ['IT', 'Economics', 'Research'],
  Research: ['Healthcare', 'Pharmacy', 'Data Science', 'Medicine'],
  Writing: ['Public Relations', 'Marketing', 'Teaching'],
  Medicine: ['Nursing', 'Pharmacy', 'Healthcare', 'Research'],
  Nursing: ['Healthcare', 'Medicine', 'Pharmacy'],
  Pharmacy: ['Healthcare', 'Nursing', 'Medicine', 'Research'],
  Healthcare: ['Nursing', 'Pharmacy', 'Medicine', 'Research'],
  Psychology: ['Counseling', 'Social Work', 'Healthcare'],
  Counseling: ['Psychology', 'Social Work', 'Teaching'],
  'Social Work': ['Counseling', 'Psychology', 'Government'],
  Teaching: ['Counseling', 'Writing', 'Psychology'],
  HR: ['Management', 'Business', 'Psychology'],
  Law: ['Government', 'Writing'],
  Government: ['Law', 'Economics', 'Social Work'],
  Accounting: ['Finance', 'Banking', 'Economics'],
  Finance: ['Banking', 'Accounting', 'Economics'],
  Banking: ['Finance', 'Accounting', 'Economics'],
  Economics: ['Finance', 'Banking', 'Accounting', 'Data Science'],
  Marketing: ['Public Relations', 'Sales', 'Business', 'Entrepreneurship'],
  Sales: ['Marketing', 'Business', 'Entrepreneurship'],
  'Public Relations': ['Marketing', 'Writing', 'Government'],
  Business: ['Management', 'Entrepreneurship', 'Marketing', 'Economics'],
  Management: ['Business', 'HR', 'Mid-Level Mgmt'],
  'Mid-Level Mgmt': ['Management', 'Business', 'HR'],
  Entrepreneurship: ['Business', 'Startups', 'Marketing'],
  Startups: ['Entrepreneurship', 'IT', 'Business'],
  Consulting: ['Business', 'Economics', 'Management'],
  'Support/Admin': ['Business', 'Management', 'Government'],
};

/*
  Course titles a career's words catch by accident (23 Dec 2026): "management" in Estate
  Management, "economics" in Agricultural Economics, "medicine" in Veterinary Medicine.
  Education degrees train teachers, so they only count for Teaching.
*/
const LOOKALIKES: { careers: string[] | '*'; except?: string[]; test: RegExp }[] = [
  { careers: '*', except: ['Teaching'], test: /\beducation\b|\(ed\)|\bb\.?\s?ed\b|\bm\.?\s?ed\b/i },
  {
    careers: ['Business', 'Management', 'Mid-Level Mgmt', 'Consulting', 'HR', 'Support/Admin', 'Sales', 'Entrepreneurship', 'Startups'],
    test: /estate|environmental|hospitality|tourism|health information|information resources|fisher|forest|wildlife|educational|sport|land |water|crop|farm|soil|pest|disaster|library/i,
  },
  { careers: ['Economics', 'Finance', 'Banking', 'Data Science', 'Consulting', 'Government'], test: /agricultur|home economics|agri-business|agribusiness/i },
  { careers: ['Medicine', 'Nursing', 'Pharmacy', 'Healthcare', 'Research'], test: /veterinar|animal|fisher|forest|plant|crop|soil/i },
  { careers: ['Business', 'Management', 'Mid-Level Mgmt', 'Consulting', 'Support/Admin'], test: /health|nursing|hospital|medical/i },
  { careers: ['Engineering'], test: /agric|social engineering|extension/i },
  { careers: ['Teaching'], test: /nursing|health|physical and/i },
];
const POSTGRAD = /^(pgd|post\s?graduate|m\.?\s?sc|m\.?\s?phil|ph\.?\s?d|mba|ll\.?\s?m|m\.?\s?a\b|m\.?\s?ed|mph|m\.?\s?eng|mpa|master|executive|doctor of philosophy)/i;

/** Undergraduate courses only, without the look-alike titles. */
export function fitsCareer(career: string, c: { title: string; programLevel?: string | null }) {
  const level = String(c.programLevel || '');
  if (/postgrad|master|pgd|ph\.?d|doctor of philosophy/i.test(level) || POSTGRAD.test(c.title.trim())) return false;
  return !LOOKALIKES.some((l) => (l.careers === '*' ? !l.except?.includes(career) : l.careers.includes(career)) && l.test.test(c.title));
}

/** The courses for one career (undergraduate, look-alikes left out). */
export async function coursesForCareer(career: string) {
  return (await loadCourses(keywordsFor(career))).filter((c) => fitsCareer(career, c));
}

type CourseRow = Awaited<ReturnType<typeof loadCourses>>[number];
export async function loadCourses(keywords: string[]) {
  return db.course.findMany({
    where: {
      OR: [
        ...keywords.map((k) => ({ title: { contains: k, mode: 'insensitive' as const } })),
        ...keywords.map((k) => ({ category: { name: { contains: k, mode: 'insensitive' as const } } })),
      ],
    },
    select: {
      id: true,
      title: true,
      price: true,
      currency: true,
      acceptanceFee: true,
      acceptanceFeeCurrency: true,
      jambCutOffMark: true,
      duration: true,
      programLevel: true,
      ...EXAM_FIELDS_SELECT,
      university: { select: { id: true, name: true, schoolType: true, region: true } },
    },
    take: 4000,
  });
}

/** The same course title at every school (exact title, any letter case). Much lighter than loadCourses. */
export async function loadCoursesByExactTitle(title: string) {
  return db.course.findMany({
    where: { title: { equals: title.trim(), mode: 'insensitive' } },
    select: {
      id: true,
      title: true,
      price: true,
      currency: true,
      acceptanceFee: true,
      acceptanceFeeCurrency: true,
      jambCutOffMark: true,
      duration: true,
      programLevel: true,
      ...EXAM_FIELDS_SELECT,
      university: { select: { id: true, name: true, schoolType: true, region: true } },
    },
    take: 400,
  });
}

export const SCHOOL_TYPE: Record<string, string> = { FEDERAL_UNIVERSITY: 'Federal', PRIVATE_UNIVERSITY: 'Private', PUBLIC_UNIVERSITY: 'State' };

/** Year one cost: tuition plus acceptance fee, only when both are in naira and a fee is listed. */
export function yearOneCost(c: Pick<CourseRow, 'price' | 'currency' | 'acceptanceFee' | 'acceptanceFeeCurrency'>): number | null {
  const tuition = c.currency === 'NGN' && c.price > 0 ? c.price : 0;
  const acceptance = c.acceptanceFeeCurrency === 'NGN' && c.acceptanceFee > 0 ? c.acceptanceFee : 0;
  return tuition > 0 ? Math.round(tuition + acceptance) : null;
}

/** The student's real exams from their one results record. */
export async function realExams(userId: string): Promise<StudentExam[]> {
  const one = await myRecord(userId);
  const rows = one ? [one] : [];
  const exams: StudentExam[] = [];
  for (const r of rows as Record<string, any>[]) {
    for (let i = 1; i <= 10; i++) {
      const examType = String(r[`ExamType${i}`] || '').trim();
      if (!examType) continue;
      const subjects = parseList(r[`ExamType${i}Subjects`]);
      const grades = parseList(r[`ExamType${i}SubGrades`]);
      if (subjects.length) exams.push({ examType, subjects, grades });
    }
  }
  return exams;
}
export const hasJamb = (exams: StudentExam[]) => exams.some((e) => ['JAMB', 'UTME'].includes(e.examType.toUpperCase()));

/**
 * "What would this practice score mean?" (practice exams, 3 December 2026). Keeps the
 * student's JAMB subjects and spreads `total` across them in the same proportions as their
 * saved scores (evenly if those are missing). Nothing is saved. Returns null without JAMB.
 */
export function withPracticeScore(exams: StudentExam[], total: number): StudentExam[] | null {
  const i = exams.findIndex((e) => ['JAMB', 'UTME'].includes(e.examType.toUpperCase()));
  if (i < 0 || !Number.isFinite(total) || total < 0 || total > 400) return null;
  const jamb = exams[i];
  const now = jamb.grades.map((g) => parseFloat(String(g)));
  const sum = now.reduce((a, b) => a + (Number.isNaN(b) ? 0 : b), 0);
  const n = jamb.subjects.length || 4;
  const raw = jamb.subjects.map((_, k) => (sum > 0 && !Number.isNaN(now[k]) ? (now[k] / sum) * total : total / n));
  const grades = raw.map((x) => Math.min(100, Math.floor(x)));
  let left = Math.round(total) - grades.reduce((a, b) => a + b, 0);
  // Hand out what rounding and the 100 cap left over, to subjects still under 100.
  while (left > 0 && grades.some((g) => g < 100)) {
    for (let j = 0; j < grades.length && left > 0; j++) {
      if (grades[j] < 100) {
        grades[j]++;
        left--;
      }
    }
  }
  const out = [...exams];
  out[i] = { ...jamb, grades: grades.map(String) };
  return out;
}

export type Match = {
  courseId: string;
  title: string;
  school: string;
  schoolId: string;
  schoolType: string;
  region: string | null;
  tier: Tier;
  tierLabel: string;
  chance: number;
  chanceLabel: string;
  score: number;
  cutOff: number;
  estimated: boolean;
  explanation: string;
  ranking: { label: string; source: string } | null;
  yearOneCost: number | null;
  career: string;
  careerLabel: string;
  fromCareer: string | null; // set when the course came from a related career
  ambitious?: boolean;
  rankOrder: number;
  partner?: PartnerTag; // a live partner university course (5 December 2026): always labelled
  reason?: string; // why Ally picked it, when Ally on reports picked this top pick (22 Dec 2026)
};

/**
 * Scores each course the student's subjects and grades qualify for.
 * Courses whose chance is under the 10% floor are left out; `stats.outOfReach` counts them,
 * so the caller can tell a true high scorer (above every cut-off) from a student who simply
 * has no course in the Reach band.
 */
export async function scoreCourses(
  courses: CourseRow[],
  exams: StudentExam[] | null,
  predictedFor: Awaited<ReturnType<typeof getPredicted>>,
  career: string,
  stats?: { outOfReach: number }
) {
  const data = await schoolDataFor([...new Set(courses.map((c) => c.university.id))]);
  const out: Match[] = [];
  for (const c of courses) {
    const req = courseRequirements(c as any);
    if (req.utme.length === 0) continue; // no JAMB requirement on record: cannot be matched honestly yet
    const built = predictedFor ? predictedExamsFor({ requirements: req.utme[0].requirements }, predictedFor) : null;
    const studentExams = built ? built.exams : exams || [];
    const check = checkCourse(c as any, studentExams);
    if (!check.subjectsOk || !check.olevelOk || check.score === null || check.cutOff === null) continue;
    const d = data.get(c.university.id);
    const eff = effectiveCutOff({ base: check.cutOff, title: c.title, schoolType: c.university.schoolType, applicantsPerPlace: d?.applicantsPerPlace, courseMark: c.jambCutOffMark });
    const chance = estimateChance(check.score, eff.cutOff);
    const tier = tierOf(chance);
    if (!tier) {
      if (stats) stats.outOfReach++;
      continue;
    }
    const rank = rankingOf(d);
    out.push({
      courseId: c.id,
      title: c.title,
      school: c.university.name,
      schoolId: c.university.id,
      schoolType: SCHOOL_TYPE[c.university.schoolType] || '',
      region: c.university.region || null,
      tier,
      tierLabel: TIER_LABELS[tier],
      chance,
      chanceLabel: chanceLabel(chance),
      score: check.score,
      cutOff: eff.cutOff,
      estimated: eff.estimated,
      explanation: scoreSentence(check.score, eff.cutOff, eff.estimated, !!predictedFor),
      ranking: rank ? { label: rank.label, source: rank.source } : null,
      yearOneCost: yearOneCost(c),
      career,
      careerLabel: careerLabel(career),
      fromCareer: null,
      rankOrder: rank ? rank.order : 9999,
    });
  }
  return out;
}

/**
 * The three top picks, one per tier at three different schools: best ranked first, then best chance.
 * `aboveAll` is true when the student's score is at or above the cut-off of every course they
 * qualify for on subjects, which is when the high scorer rules apply.
 *
 * Order (23 Dec 2026): each tier is filled from the chosen career first, then by that career's
 * own fallbacks (Reach: its most competitive course; Realistic match: the course closest to 65%),
 * and only then from a closely related career (RELATED_CAREERS), labelled "From a related career".
 * A tier still empty stays empty (Safety net shows "Ways to a safe option").
 */
export function pickTop(primary: Match[], related: Match[], aboveAll: boolean) {
  const used = new Set<string>();
  const top: Partial<Record<Tier, Match>> = {};
  const byQuality = (a: Match, b: Match) => a.rankOrder - b.rankOrder || b.chance - a.chance;
  const fromOf = (pool: Match[], m: Match) => (pool === related ? m.fromCareer || 'related' : null);
  const put = (pool: Match[], tier: Tier, m: Match, extra: Partial<Match> = {}) => {
    top[tier] = { ...m, tier, tierLabel: TIER_LABELS[tier], fromCareer: fromOf(pool, m), ...extra };
    used.add(m.schoolId);
  };
  const fill = (pool: Match[]) => {
    for (const tier of ['reach', 'realistic', 'safety'] as Tier[]) {
      if (top[tier]) continue;
      const hit = pool.filter((m) => m.tier === tier && !used.has(m.schoolId)).sort(byQuality)[0];
      if (hit) put(pool, tier, hit);
    }
    const left = pool.filter((m) => !used.has(m.schoolId));
    // No Reach: the most competitive course they qualify for (highest cut-off).
    if (!top.reach) {
      const hit = left.slice().sort((a, b) => b.cutOff - a.cutOff || a.rankOrder - b.rankOrder)[0];
      if (hit) put(pool, 'reach', hit, { ambitious: true });
    }
    // No Realistic match: a course of 50% or more whose chance is closest to the middle of that
    // band (65%). Below 50% it stays empty rather than call a long shot realistic.
    if (!top.realistic) {
      const hit = pool
        .filter((m) => !used.has(m.schoolId) && m.chance >= 50)
        .sort((a, b) => Math.abs(a.chance - 65) - Math.abs(b.chance - 65) || a.rankOrder - b.rankOrder)[0];
      if (hit) put(pool, 'realistic', hit);
    }
  };
  fill(primary);
  fill(related);
  // The high scorer note: above every cut-off, so no course was a true Reach.
  const highScorer = aboveAll && !!top.reach?.ambitious;
  return { top, highScorer };
}

const SAFE_PLAN = {
  title: 'Ways to a safe option',
  steps: [
    'Direct Entry: an A level, JUPEB or IJMB programme, or a diploma, can take you into 200 level without a high UTME score.',
    'A different JAMB subject combination may open more courses in this career. Check the subjects each course asks for.',
    'Retaking UTME with more preparation is a common route. Many students raise their score by 30 or more marks.',
  ],
};

export type CourseMatches = {
  career: string;
  careerLabel: string;
  mode: 'real' | 'predicted';
  score: number;
  predictedRange: { low: number; high: number } | null;
  highScorer: boolean;
  locked: boolean;
  counts: { top: number; others: number };
  top: { tier: Tier; tierLabel: string; match: Match | null; plan?: typeof SAFE_PLAN }[];
  others: Match[];
  savedTiers: Tier[];
  /** Partner universities the student fits, up to one per tier, after the top three. */
  partners?: (Match & { partner: PartnerTag })[];
  /** The student's yearly budget, when they set one (Financing). */
  budget?: number | null;
};

async function buildMatches(userId: string, career: string, practice?: number | null, opts: { cacheOnly?: boolean } = {}) {
  const report = await reportForUser(userId);
  if (!report) return { error: fail(404, 'Take the career survey first.', { code: 'NO_REPORT' }) };
  const careers = report.writing.careers.map((c) => c.key);
  // Careers the student added themselves count too (23 Dec 2026).
  if (!careers.includes(career) && !report.added.some((c) => c.key === career)) return { error: fail(400, 'Pick one of the careers on your report.') };

  let exams = await realExams(userId);
  if (practice != null) {
    // A what-if from a practice exam needs the student's real JAMB subjects.
    const swapped = withPracticeScore(exams, practice);
    if (!swapped) return { error: fail(409, 'Add your JAMB subjects first, then you can check a practice score.', { code: 'NO_RESULTS' }) };
    exams = swapped;
  }
  const predicted = hasJamb(exams) ? null : await getPredicted(userId);
  if (!hasJamb(exams) && !predicted) return { error: fail(409, 'Add your results to see courses for this career.', { code: 'NO_RESULTS' }) };
  // Predicted students keep any real O'level they already added out of it: matches use the predicted set.

  const primaryCourses = await coursesForCareer(career);
  const stats = { outOfReach: 0 }; // courses whose cut-off is far above the student's score
  const primary = await scoreCourses(primaryCourses, predicted ? null : exams, predicted, career, stats);
  const primaryIds = new Set(primary.map((m) => m.courseId));
  // Closely related careers only (23 Dec 2026), those also on the student's report first.
  const family = RELATED_CAREERS[career] || [];
  const relatedCareers = [...family.filter((c) => careers.includes(c)), ...family.filter((c) => !careers.includes(c))];
  let related: Match[] = [];
  for (const other of relatedCareers) {
    const list = await scoreCourses(await coursesForCareer(other), predicted ? null : exams, predicted, other);
    related = related.concat(list.filter((m) => !primaryIds.has(m.courseId)).map((m) => ({ ...m, fromCareer: careerLabel(other) })));
  }
  const seen = new Set<string>();
  related = related.filter((m) => (seen.has(m.courseId) ? false : (seen.add(m.courseId), true)));

  // Above every cut-off of the career: nothing scored under 50% and nothing was too far out of reach.
  const aboveAll = stats.outOfReach === 0 && primary.length > 0 && primary.every((m) => m.chance >= 50);
  const { top, highScorer } = pickTop(primary, related, aboveAll);

  // Ally on reports (22 Dec 2026): Ally may choose the pick in each tier, only from the courses the
  // rules put in that tier. Only the chosen career's own courses (23 Dec 2026): a tier the career
  // has nothing for keeps the rules' pick. A practice what-if always uses the rules.
  if (practice == null) {
    const byQuality = (a: Match, b: Match) => a.rankOrder - b.rankOrder || b.chance - a.chance;
    const candidates = primary.slice().sort(byQuality);
    const account = await db.user.findUnique({ where: { id: userId }, select: { region: true } }).catch(() => null);
    const picks = await allyCoursePicks({
      userId,
      career,
      careerLabel: careerLabel(career),
      candidates,
      scores: report.scores,
      region: (account as any)?.region || null,
      cacheOnly: opts.cacheOnly,
    }).catch(() => null);
    if (picks) {
      const chosen = (['reach', 'realistic', 'safety'] as Tier[]).filter((t) => picks[t]);
      const allySchools = new Set(chosen.map((t) => candidates.find((m) => m.courseId === picks[t]!.courseId)?.schoolId));
      for (const t of ['reach', 'realistic', 'safety'] as Tier[]) {
        const pick = picks[t];
        if (pick) {
          const m = candidates.find((x) => x.courseId === pick.courseId && x.tier === t);
          if (m) top[t] = { ...m, reason: pick.reason };
        } else if (top[t] && allySchools.has(top[t]!.schoolId)) {
          // Keep three different universities: a rules pick at a university Ally used gives way
          // to the next best course in that tier, if there is one.
          const used = new Set([...allySchools, ...(['reach', 'realistic', 'safety'] as Tier[]).filter((x) => x !== t && top[x]).map((x) => top[x]!.schoolId)]);
          const next = candidates.filter((x) => x.tier === t && !used.has(x.schoolId)).sort(byQuality)[0];
          if (next) top[t] = next;
        }
      }
    }
  }

  const topIds = new Set(Object.values(top).filter(Boolean).map((m) => m!.courseId));
  const others = [...primary, ...related]
    .filter((m) => !topIds.has(m.courseId) && m.chance >= CHANCE_FLOOR)
    .sort((a, b) => b.chance - a.chance || a.rankOrder - b.rankOrder)
    .slice(0, 40);

  const general = predicted ? predictedUtmeGeneral(predicted.subjects) : null;
  const score = predicted ? general!.low : Object.values(top).find(Boolean)?.score ?? primary[0]?.score ?? 0;
  return {
    result: {
      career,
      careerLabel: careerLabel(career),
      mode: (predicted ? 'predicted' : 'real') as 'real' | 'predicted',
      score,
      predictedRange: general ? { low: general.low, high: general.high } : null,
      // True when the score is above the cut-off of every course found (no real Reach).
      highScorer: highScorer && Object.values(top).some(Boolean),
      top,
      others,
    },
    all: [...primary, ...related],
  };
}

const tierList = (top: Partial<Record<Tier, Match>>) =>
  (['reach', 'realistic', 'safety'] as Tier[]).map((tier) =>
    top[tier] ? { tier, tierLabel: TIER_LABELS[tier], match: top[tier]! } : tier === 'safety' ? { tier, tierLabel: TIER_LABELS[tier], match: null, plan: SAFE_PLAN } : { tier, tierLabel: TIER_LABELS[tier], match: null }
  );

export const paid = (u: { payment_plan: string | null; payment_plan_expires_at: Date | null } | null) =>
  !!(u?.payment_plan && u.payment_plan_expires_at && u.payment_plan_expires_at.getTime() > Date.now());

/** Fills only the EMPTY dashboard slots with the top picks. Returns the tiers that were filled. */
async function fillEmptySlots(userId: string, top: Partial<Record<Tier, Match>>) {
  const existing = await db.shortlistItem.findMany({ where: { userId }, select: { tier: true, courseId: true } });
  const filled = new Set(existing.map((e) => e.tier));
  const saved: Tier[] = [];
  for (const tier of ['reach', 'realistic', 'safety'] as Tier[]) {
    const m = top[tier];
    if (!m || filled.has(tier) || existing.some((e) => e.courseId === m.courseId)) continue;
    await db.shortlistItem.create({ data: { userId, courseId: m.courseId, tier } }).catch(() => undefined);
    saved.push(tier);
  }
  return saved;
}

/** The student's own course page. */
export async function myCourseMatchesService(user: { id: string }, career: unknown, practiceRaw?: unknown) {
  const key = typeof career === 'string' ? career : '';
  const practice = practiceRaw != null && practiceRaw !== '' ? Math.round(Number(practiceRaw)) : null;
  const built = await buildMatches(user.id, key, practice != null && Number.isFinite(practice) ? practice : null);
  if (built.error) return built.error;
  const r = built.result!;
  // Remember the top picks shown, so the student hears if one of them changes.
  if (practice == null) await noteSuggested(user.id, Object.values(r.top).filter(Boolean).map((m) => m!.courseId));
  const account = await db.user.findUnique({ where: { id: user.id }, select: { payment_plan: true, payment_plan_expires_at: true } });
  const counts = { top: Object.values(r.top).filter(Boolean).length, others: r.others.length };
  if (!paid(account)) {
    // Locked: only the tier labels and counts. No course, school or chance leaves the server.
    return ok<CourseMatches>({ ...r, locked: true, counts, top: (['reach', 'realistic', 'safety'] as Tier[]).map((tier) => ({ tier, tierLabel: TIER_LABELS[tier], match: null })), others: [], savedTiers: [] });
  }
  // A practice what-if never fills the dashboard's saved courses, and shows no partner courses.
  const savedTiers = practice != null ? [] : await fillEmptySlots(user.id, r.top);
  let partners: (Match & { partner: PartnerTag })[] = [];
  let budget: number | null = null;
  if (practice == null) {
    const topIds = new Set(Object.values(r.top).filter(Boolean).map((m) => m!.courseId));
    const picked = await partnerPicks(user.id, built.all!, topIds).catch((error) => {
      console.error('Partner courses could not be added:', error);
      return null;
    });
    if (picked) {
      for (const m of [...Object.values(r.top), ...r.others]) if (m && picked.tags.has(m.courseId)) m.partner = picked.tags.get(m.courseId);
      partners = picked.row;
      budget = picked.budget;
    }
  }
  return ok<CourseMatches>({ ...r, locked: false, counts, top: tierList(r.top), savedTiers, partners, budget, practice: practice ?? null } as CourseMatches);
}

/** The same page on the parent link: read only, nothing saved. */
export async function parentCourseMatches(userId: string, career: unknown) {
  const key = typeof career === 'string' ? career : '';
  // The parent link shows what the student saw: Ally's kept picks only, never a new ask.
  const built = await buildMatches(userId, key, null, { cacheOnly: true });
  if (built.error) return built.error;
  const r = built.result!;
  const account = await db.user.findUnique({ where: { id: userId }, select: { payment_plan: true, payment_plan_expires_at: true } });
  const counts = { top: Object.values(r.top).filter(Boolean).length, others: r.others.length };
  if (!paid(account)) return ok<CourseMatches>({ ...r, locked: true, counts, top: (['reach', 'realistic', 'safety'] as Tier[]).map((tier) => ({ tier, tierLabel: TIER_LABELS[tier], match: null })), others: [], savedTiers: [] });
  return ok<CourseMatches>({ ...r, locked: false, counts, top: tierList(r.top), savedTiers: [] });
}

/** Whether the student has results the course page can use (real JAMB, or predicted). */
export async function resultsStatusService(user: { id: string }) {
  const exams = await realExams(user.id);
  if (hasJamb(exams)) return ok({ mode: 'real' as const });
  const p = await getPredicted(user.id);
  return ok({ mode: p ? ('predicted' as const) : null });
}

/* ---------------- The Admission report: the three saved courses ---------------- */

/*
  What the parent link and the printout call the Admission report: the courses saved
  in the student's Reach, Realistic match and Safety net slots on the dashboard.
  States (agreed 30 November and 1 December 2026):
    noResults   no JAMB and no predicted results yet: nothing to show
    locked      results added but not subscribed: a count only, no course names
    noneSaved   subscribed but no slot filled yet (they have not opened a career)
    ready       up to three courses, each with its estimated chance today
*/
export type SavedCourse = {
  tier: Tier;
  tierLabel: string;
  courseId: string;
  title: string;
  school: string;
  schoolType: string;
  region: string | null;
  chance: number | null; // null when the course no longer matches the student's results
  chanceLabel: string | null;
  explanation: string | null;
  ranking: { label: string; source: string } | null;
  yearOneCost: number | null;
  changedAt?: string | null; // when a university changed this course since the student saved it (22 Dec 2026)
};
export type SavedCourses = {
  status: 'noResults' | 'locked' | 'noneSaved' | 'ready';
  mode: 'real' | 'predicted' | null;
  savedCount: number;
  items: SavedCourse[];
};

const TIER_ORDER: Tier[] = ['reach', 'realistic', 'safety'];

export async function savedCoursesFor(userId: string): Promise<SavedCourses> {
  const exams = await realExams(userId);
  const predicted = hasJamb(exams) ? null : await getPredicted(userId);
  const mode = hasJamb(exams) ? 'real' : predicted ? 'predicted' : null;
  if (!mode) return { status: 'noResults', mode: null, savedCount: 0, items: [] };

  // One course per tier: the first one saved in each slot.
  const rows = await db.shortlistItem.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { tier: true, courseId: true } });
  const slots = TIER_ORDER.map((tier) => rows.find((r) => r.tier === tier)).filter((r): r is { tier: string; courseId: string } => !!r);

  const account = await db.user.findUnique({ where: { id: userId }, select: { payment_plan: true, payment_plan_expires_at: true } });
  if (!paid(account)) return { status: 'locked', mode, savedCount: slots.length, items: [] };
  if (slots.length === 0) return { status: 'noneSaved', mode, savedCount: 0, items: [] };

  const courses = await db.course.findMany({
    where: { id: { in: slots.map((s) => s.courseId) } },
    select: {
      id: true, title: true, price: true, currency: true, acceptanceFee: true, acceptanceFeeCurrency: true,
      jambCutOffMark: true, duration: true, programLevel: true, ...EXAM_FIELDS_SELECT,
      university: { select: { id: true, name: true, schoolType: true, region: true } },
    },
  });
  // Today's chance for each saved course, worked out exactly like the course page.
  const scored = await scoreCourses(courses, predicted ? null : exams, predicted, '');
  const data = await schoolDataFor([...new Set(courses.map((c) => c.university.id))]);

  const changed = new Map((await changedForStudent(userId).catch(() => [])).map((c) => [c.courseId, c.changedAt]));
  const items: SavedCourse[] = [];
  for (const slot of slots) {
    const course = courses.find((c) => c.id === slot.courseId);
    if (!course) continue; // the course was removed from the catalogue
    const tier = slot.tier as Tier;
    const match = scored.find((m) => m.courseId === course.id);
    const rank = rankingOf(data.get(course.university.id));
    items.push({
      tier,
      // A Reach the student is likely to get (a high scorer's pick) is called what it is.
      tierLabel: tier === 'reach' && match && match.chance >= 50 ? 'Most competitive' : TIER_LABELS[tier],
      courseId: course.id,
      title: course.title,
      school: course.university.name,
      schoolType: SCHOOL_TYPE[course.university.schoolType] || '',
      region: course.university.region || null,
      chance: match ? match.chance : null,
      chanceLabel: match ? match.chanceLabel : null,
      explanation: match ? match.explanation : null,
      ranking: rank ? { label: rank.label, source: rank.source } : null,
      yearOneCost: yearOneCost(course),
      changedAt: changed.get(course.id) || null,
    });
  }
  return { status: items.length ? 'ready' : 'noneSaved', mode, savedCount: items.length, items };
}

/** The student's own Admission report, for the printout. */
export async function mySavedCoursesService(user: { id: string }) {
  return ok(await savedCoursesFor(user.id));
}
