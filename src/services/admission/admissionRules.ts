/*
  One place for the admission rules every check uses.

  JAMB cut-off: a course's UTME cut-off is the SUM of its JAMB subject scores.
  Babcock Software Engineering lists 50, 50, 50, 50, so its cut-off is 200.
  The public universities file splits each school's cut-off evenly the same way
  (160 becomes 40, 40, 40, 40), so adding them gives it back.

  The old check read the empty jambCutOffMark field, saw nothing, and let every
  student pass without looking at their subjects. Here we:
    1. work out the cut-off from the subject scores (jambCutOffMark only when the
       scores are missing, then JAMB's national minimum as a last resort),
    2. check the student's four JAMB subjects cover the course's subjects,
       including options such as "Physics/Biology",
    3. compare the student's total UTME score with the cut-off.
*/

export const NATIONAL_MINIMUM = Math.max(100, Number(process.env.UTME_NATIONAL_MINIMUM ?? 150) || 150);

export const OLEVEL_GRADES = ['A1', 'B2', 'B3', 'C4', 'C5', 'C6', 'D7', 'E8', 'F9'];
const PASS_GRADES = ['A1', 'B2', 'B3', 'C4', 'C5', 'C6'];

/** A list stored as JSON (["a","b"]), or as plain text separated by commas. */
export function parseList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const s = raw.trim();
  if (s.startsWith('[')) {
    try {
      const v = JSON.parse(s);
      if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      /* fall through to commas */
    }
  }
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

const SYNONYMS: Record<string, string> = {
  'use of english': 'english',
  'english language': 'english',
  maths: 'mathematics',
  math: 'mathematics',
  'general mathematics': 'mathematics',
  'further maths': 'further mathematics',
  literature: 'literature in english',
  'lit in english': 'literature in english',
  crs: 'christian religious studies',
  crk: 'christian religious studies',
  'christian religious knowledge': 'christian religious studies',
  irs: 'islamic religious studies',
  irk: 'islamic religious studies',
  'islamic studies': 'islamic religious studies',
  'agric science': 'agricultural science',
  agriculture: 'agricultural science',
  'agric': 'agricultural science',
  'principles of accounts': 'financial accounting',
  accounting: 'financial accounting',
  'accounts': 'financial accounting',
  govt: 'government',
  'fine arts': 'fine art',
  ict: 'information and communication technology',
};

/*
  Remembers the answer for a text it has seen (24 Dec 2026). Explore courses checks more than
  10,000 courses against a student's results, and the same few subject lists repeat all the time.
  The answers are shared, so treat them as read only.
*/
function remember<T>(work: (text: string) => T, max: number) {
  const seen = new Map<string, T>();
  return (text: string): T => {
    const known = seen.get(text);
    if (known !== undefined) return known;
    const answer = work(text);
    if (seen.size >= max) seen.clear();
    seen.set(text, answer);
    return answer;
  };
}

/** "Literature-in -English" and "literature in English " both become "literature in english". */
export function normSubject(raw: string): string {
  return normText(String(raw || ''));
}
const normText = remember((raw) => {
  const s = raw
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return SYNONYMS[s] || s;
}, 5000);

/** The options inside one requirement: "Physics/Biology" -> ["physics", "biology"]. */
export function optionsOf(requirement: string): string[] {
  return String(requirement || '')
    .split('/')
    .map(normSubject)
    .filter(Boolean);
}

/** Can each requirement be met by a different subject the student took? (small matching, tried in order) */
function assign(requirements: string[][], studentSubjects: string[]): { matched: number; missing: string[][] } {
  const subjects = studentSubjects.map(normSubject);
  const owner: number[] = new Array(subjects.length).fill(-1); // which requirement each subject is used for
  const tryReq = (k: number, seen: boolean[]): boolean => {
    for (let s = 0; s < subjects.length; s++) {
      if (seen[s] || !requirements[k].includes(subjects[s])) continue;
      seen[s] = true;
      if (owner[s] === -1 || tryReq(owner[s], seen)) {
        owner[s] = k;
        return true;
      }
    }
    return false;
  };
  let matched = 0;
  const missing: string[][] = [];
  for (let k = 0; k < requirements.length; k++) {
    if (tryReq(k, new Array(subjects.length).fill(false))) matched++;
    else missing.push(requirements[k]);
  }
  return { matched, missing };
}

const requirementsOf = remember((raw) => parseList(raw).map(optionsOf).filter((o) => o.length > 0), 5000);
const listOf = remember((raw) => parseList(raw), 5000);

const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

/** For a sentence. A list of 35 subjects used to be written out in full (24 Dec 2026). */
const needWords = (options: string[]) => (options.length <= 5 ? options.map(title).join(' or ') : 'one more subject from its list');

export type ExamRequirement = { examType: string; requirements: string[][]; grades: string[] };

/** The JAMB and O'level requirements stored on a course (ExamType1 to ExamType10). */
export function courseRequirements(course: Record<string, any>) {
  const utme: (ExamRequirement & { cutOff: number | null; cutOffSource: 'subjects' | 'field' | 'national' })[] = [];
  const olevel: ExamRequirement[] = [];
  for (let i = 1; i <= 10; i++) {
    const examType = String(course[`ExamType${i}`] || '').trim();
    if (!examType) continue;
    const rawSubjects = course[`ExamType${i}Subjects`];
    const rawGrades = course[`ExamType${i}SubGrades`];
    const subjects = typeof rawSubjects === 'string' ? listOf(rawSubjects) : parseList(rawSubjects);
    const grades = typeof rawGrades === 'string' ? listOf(rawGrades) : parseList(rawGrades);
    if (subjects.length === 0) continue;
    const requirements = typeof rawSubjects === 'string' ? requirementsOf(rawSubjects) : subjects.map(optionsOf).filter((o) => o.length > 0);
    const type = examType.toUpperCase();
    if (type === 'JAMB' || type === 'UTME') {
      const { cutOff, source } = utmeCutOff(grades, course.jambCutOffMark);
      utme.push({ examType, requirements, grades, cutOff, cutOffSource: source });
    } else if (type === 'WAEC' || type === 'NECO' || type === 'GCE' || type === 'NABTEB') {
      olevel.push({ examType, requirements, grades: grades.map((g) => g.toUpperCase()) });
    }
  }
  return { utme, olevel };
}

/** Sum of the subject scores. If a sheet listed more or fewer than four scores, scale to four subjects. */
export function utmeCutOff(grades: string[], field?: number | null): { cutOff: number | null; source: 'subjects' | 'field' | 'national' } {
  const nums = grades.map((g) => parseFloat(g)).filter((n) => !Number.isNaN(n) && n > 0);
  if (nums.length > 0) {
    const sum = nums.reduce((a, b) => a + b, 0);
    const total = nums.length === 4 ? sum : (sum / nums.length) * 4;
    if (total > 0 && total <= 400) return { cutOff: Math.round(total), source: 'subjects' };
  }
  if (typeof field === 'number' && field > 0 && field <= 400) return { cutOff: Math.round(field), source: 'field' };
  return { cutOff: NATIONAL_MINIMUM, source: 'national' };
}

/** The cut-off we use for a course, or null when the course has no JAMB requirement at all. */
export function courseCutOff(course: Record<string, any>): number | null {
  const { utme } = courseRequirements(course);
  return utme.length ? utme[0].cutOff : null;
}

export type StudentExam = { examType: string; subjects: string[]; grades: string[] };

/** The student's JAMB total (sum of four subject scores), or null. */
export function utmeTotal(exam: StudentExam | undefined | null): number | null {
  if (!exam) return null;
  const nums = exam.grades.map((g) => parseFloat(String(g)));
  if (nums.length === 0 || nums.some((n) => Number.isNaN(n))) return null;
  const total = Math.round(nums.reduce((a, b) => a + b, 0));
  return total > 0 && total <= 400 ? total : null;
}

export type Check = { eligible: boolean; details: string; reason: string };

/** JAMB: subjects first, then the total against the cut-off. */
export function checkUtme(req: ExamRequirement & { cutOff: number | null }, exam: StudentExam | undefined | null): Check & { score: number | null; cutOff: number | null } {
  const cutOff = req.cutOff;
  if (!exam) return { eligible: false, score: null, cutOff, details: 'No JAMB result provided.', reason: 'Add your JAMB result to check this course.' };
  const score = utmeTotal(exam);
  // Courses sometimes list English plus options as more than four lines. Four matches is enough then.
  const needed = Math.min(4, req.requirements.length);
  const { matched, missing } = assign(req.requirements, exam.subjects);
  if (matched < needed) {
    const name = needWords(missing[0] || []);
    return {
      eligible: false,
      score,
      cutOff,
      details: `JAMB subjects do not match: missing ${missing.map((m) => m.map(title).join('/')).join(', ')}.`,
      reason: name ? `This course needs ${name} in your JAMB.` : 'Your JAMB subjects do not match this course.',
    };
  }
  if (score === null) return { eligible: false, score, cutOff, details: 'JAMB scores are missing or not numbers.', reason: 'Add your JAMB scores to check this course.' };
  if (cutOff !== null && score < cutOff) {
    return {
      eligible: false,
      score,
      cutOff,
      details: `JAMB total ${score} is below the cut-off of ${cutOff}.`,
      reason: `Your ${score} is ${cutOff - score} ${cutOff - score === 1 ? 'mark' : 'marks'} below the cut-off of ${cutOff}.`,
    };
  }
  return {
    eligible: true,
    score,
    cutOff,
    details: `JAMB subjects match and the total ${score} meets the cut-off of ${cutOff}.`,
    reason: `Your JAMB subjects match and your ${score} meets the cut-off of ${cutOff}.`,
  };
}

/** O'level: each required subject (or one of its options) with at least the grade asked for. */
export function checkOlevel(req: ExamRequirement, exam: StudentExam | undefined | null): Check {
  if (!exam) return { eligible: false, details: `No ${req.examType} result provided.`, reason: `Add your ${req.examType} result.` };
  const grades = new Map<string, string>();
  exam.subjects.forEach((s, i) => {
    const g = String(exam.grades[i] || '').toUpperCase().trim();
    const k = normSubject(s);
    const prev = grades.get(k);
    if (!prev || OLEVEL_GRADES.indexOf(g) < OLEVEL_GRADES.indexOf(prev)) grades.set(k, g);
  });
  const usedSubjects = new Set<string>();
  const problems: string[] = [];
  let firstNeed = '';
  req.requirements.forEach((opts, i) => {
    const need = (req.grades[i] || 'C6').toUpperCase();
    const needIdx = PASS_GRADES.includes(need) ? PASS_GRADES.indexOf(need) : PASS_GRADES.length - 1;
    // Best unused option that meets the grade.
    const hit = opts.find((o) => {
      if (usedSubjects.has(o)) return false;
      const g = grades.get(o);
      return !!g && PASS_GRADES.includes(g) && PASS_GRADES.indexOf(g) <= needIdx;
    });
    if (hit) usedSubjects.add(hit);
    else {
      problems.push(`${opts.map(title).join(' or ')} at ${need} or better`);
      if (!firstNeed) firstNeed = `${needWords(opts)} at ${need} or better`;
    }
  });
  if (problems.length) {
    return {
      eligible: false,
      details: `${req.examType}: needs ${problems.join('; ')}.`,
      reason: `This course needs ${firstNeed} in ${req.examType}.`,
    };
  }
  return { eligible: true, details: `${req.examType} requirements met.`, reason: `You meet the ${req.examType} requirements.` };
}

/** Full check of one course: JAMB must pass, and at least one O'level route must pass. */
export function checkCourse(course: Record<string, any>, exams: StudentExam[]) {
  const { utme, olevel } = courseRequirements(course);
  const find = (type: string) => exams.find((e) => e.examType.toUpperCase() === type.toUpperCase()) ||
    (type.toUpperCase() === 'UTME' ? exams.find((e) => e.examType.toUpperCase() === 'JAMB') : type.toUpperCase() === 'JAMB' ? exams.find((e) => e.examType.toUpperCase() === 'UTME') : undefined);
  const utmeChecks = utme.map((r) => checkUtme(r, find(r.examType)));
  const olevelChecks = olevel.map((r) => checkOlevel(r, find(r.examType)));
  const utmeOk = utmeChecks.every((c) => c.eligible);
  const olevelOk = olevelChecks.length === 0 || olevelChecks.some((c) => c.eligible);
  const firstFail = utmeChecks.find((c) => !c.eligible) || (!olevelOk ? olevelChecks[0] : undefined);
  return {
    eligible: utmeOk && olevelOk,
    score: utmeChecks[0]?.score ?? utmeTotal(find('JAMB')),
    cutOff: utme[0]?.cutOff ?? null,
    cutOffSource: utme[0]?.cutOffSource ?? null,
    subjectsOk: utmeChecks.every((c) => !/subjects do not match/.test(c.details)),
    olevelOk,
    reason: firstFail ? firstFail.reason : utmeChecks[0]?.reason || 'You meet the requirements for this course.',
    details: [...utmeChecks, ...olevelChecks].map((c) => c.details).join(' '),
  };
}
