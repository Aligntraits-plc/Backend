/*
  Course and university data check (22 Dec 2026, replaces the weekly fee check of 21 Dec).

  The year (West Africa Time):
    Round 1   1 January to 31 March     every university, plus new courses and universities
    Catch-up  1 to 7 April              anything left over or new since the round
    Round 2   1 July to 30 September    the same again
    Catch-up  1 to 7 October
    Off the rest of the year, to save credit.

  It runs every day at 3:00 a.m. during a round. Each run checks a share of the universities
  not checked yet this round: the ones left divided by the days left, so the round always
  finishes even after days with Automate off or a failed run (a failed university is tried
  again the next day). Run now checks the next share at any time of year.

  For each university it asks Claude to search the web, the university's own site first,
  then JAMB, NUC and well-known education sites, and report:
    - tuition, acceptance fee, cut-off (the total of the UTME subject scores), UTME subjects,
      O'level subjects and grades, the course page link, and courses no longer offered;
    - courses on the university's site that AlignTraits doesn't have;
    - its Times Higher Education and uniRank positions in Nigeria.
  Once per round (first run, and again in the catch-up week) it looks for NUC-licensed
  universities AlignTraits doesn't have.

  Every finding is a draft with our value, the found value, the source link and a quote.
  Drafts from a site that isn't the university's own, JAMB's or NUC's are labelled
  "Unofficial source". Requirement, cut-off, new course, new university and "no longer
  offered" drafts always need a person, even with Auto approve on.

  Rankings: approved rankings stay admin only until the first full round has checked every
  university. After that, approved rankings show on course cards with the ranking body and year.
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { courseCutOff, courseRequirements, normSubject, OLEVEL_GRADES, parseList } from '../admission/admissionRules';
import { ensureAdmissionDataTables } from '../admission/admissionDataService';
import { askJson, AutomationStopped } from './claude';
import { followersOf, recordCourseChange } from './courseChanges';
import { DraftRow, getState, listDrafts, noteRun, patchState, Run, skip } from './store';
import type { Ctx, FeatureDef } from './features';

/* ----------------------------- the year ----------------------------- */

export type Window = { id: string; kind: 'round' | 'catchup'; round: 1 | 2; start: Date; end: Date };
const lagosMidnight = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d, -1, 0, 0)); // 00:00 in Lagos (UTC+1)

export function windowsOf(year: number): Window[] {
  return [
    { id: `${year}-1`, kind: 'round', round: 1, start: lagosMidnight(year, 0, 1), end: lagosMidnight(year, 3, 1) },
    { id: `${year}-1c`, kind: 'catchup', round: 1, start: lagosMidnight(year, 3, 1), end: lagosMidnight(year, 3, 8) },
    { id: `${year}-2`, kind: 'round', round: 2, start: lagosMidnight(year, 6, 1), end: lagosMidnight(year, 9, 1) },
    { id: `${year}-2c`, kind: 'catchup', round: 2, start: lagosMidnight(year, 9, 1), end: lagosMidnight(year, 9, 8) },
  ];
}
export function currentWindow(now = new Date()): Window | null {
  const y = new Date(now.getTime() + 3600_000).getUTCFullYear();
  return windowsOf(y).find((w) => now >= w.start && now < w.end) || null;
}
export function nextWindow(now = new Date()): Window {
  const y = new Date(now.getTime() + 3600_000).getUTCFullYear();
  return [...windowsOf(y), ...windowsOf(y + 1)].find((w) => w.start > now)!;
}
/** The round a window belongs to ("2027-1" for both round 1 and its catch-up week). */
const roundIdOf = (w: Window) => w.id.replace(/c$/, '');
const daysLeft = (w: Window, now: Date) => Math.max(1, Math.ceil((w.end.getTime() - now.getTime()) / 86400_000));

export const MAX_SCHOOLS_PER_RUN = Math.max(1, Number(process.env.AUTOMATE_SCHOOLS_PER_RUN || 25));
const COURSES_PER_ASK = 30;

type RoundState = { checked: Record<string, string>; failed: Record<string, string>; discoveredAt?: string; catchupDiscoveredAt?: string; completedAt?: string; startedAt: string };

async function roundState(roundId: string): Promise<RoundState> {
  const s = await getState();
  const r = (s.dataRounds || {})[roundId];
  return r ? { checked: {}, failed: {}, ...r } : { checked: {}, failed: {}, startedAt: new Date().toISOString() };
}
async function saveRound(roundId: string, r: RoundState) {
  const s = await getState();
  const all = { ...(s.dataRounds || {}) };
  all[roundId] = r;
  // Keep the last six rounds only.
  const keys = Object.keys(all).sort();
  while (keys.length > 6) delete all[keys.shift()!];
  await patchState({ dataRounds: all });
}

/* ----------------------------- small helpers ----------------------------- */

function host(url: unknown): string | null {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}
const onDomain = (url: unknown, domain: string) => {
  const h = host(url);
  return !!h && (h === domain || h.endsWith(`.${domain}`));
};
const OFFICIAL_BODIES = ['jamb.gov.ng', 'nuc.edu.ng'];
const RANKING_SITES = ['timeshighereducation.com', 'unirank.org', '4icu.org'];
/** "university" for the school's own site, "body" for JAMB or NUC, "ranking" for a ranking body, otherwise "unofficial". */
function sourceKind(url: unknown, schoolDomain: string | null): 'university' | 'body' | 'ranking' | 'unofficial' {
  if (schoolDomain && onDomain(url, schoolDomain)) return 'university';
  if (OFFICIAL_BODIES.some((d) => onDomain(url, d))) return 'body';
  if (RANKING_SITES.some((d) => onDomain(url, d))) return 'ranking';
  return 'unofficial';
}
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const naira = (n: number) => `₦${Math.round(n).toLocaleString('en-NG')}`;
const isUtme = (t: unknown) => ['JAMB', 'UTME'].includes(String(t || '').trim().toUpperCase());
const isOlevel = (t: unknown) => ['WAEC', 'NECO', 'GCE', 'NABTEB'].includes(String(t || '').trim().toUpperCase());

/** A course's UTME subjects as text ("Physics/Biology" for options). */
function utmeOf(c: Record<string, any>) {
  for (let i = 1; i <= 10; i++) if (isUtme(c[`ExamType${i}`])) return parseList(c[`ExamType${i}Subjects`]);
  return [] as string[];
}
/** A course's O'level subjects and grades (from its first O'level slot). */
function olevelOf(c: Record<string, any>) {
  for (let i = 1; i <= 10; i++) {
    if (!isOlevel(c[`ExamType${i}`])) continue;
    const subjects = parseList(c[`ExamType${i}Subjects`]);
    const grades = parseList(c[`ExamType${i}SubGrades`]);
    return subjects.map((s, k) => ({ subject: s, grade: (grades[k] || 'C6').toUpperCase() }));
  }
  return [] as { subject: string; grade: string }[];
}
const groupKey = (s: string) => s.split('/').map(normSubject).filter(Boolean).sort().join('/');
const sameUtme = (a: string[], b: string[]) => a.map(groupKey).sort().join('|') === b.map(groupKey).sort().join('|');
const sameOlevel = (a: { subject: string; grade: string }[], b: { subject: string; grade: string }[]) =>
  a.map((x) => `${groupKey(x.subject)}:${x.grade}`).sort().join('|') === b.map((x) => `${groupKey(x.subject)}:${x.grade}`).sort().join('|');

function cleanUtme(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const list = v.map((x) => str(x, 120)).filter(Boolean);
  if (list.length < 3 || list.length > 4) return null;
  return list;
}
function cleanOlevel(v: unknown): { subject: string; grade: string }[] | null {
  if (!Array.isArray(v)) return null;
  const list = v
    .map((x: any) => ({ subject: str(x?.subject, 120), grade: str(x?.grade, 3).toUpperCase() || 'C6' }))
    .filter((x) => x.subject && OLEVEL_GRADES.slice(0, 6).includes(x.grade));
  if (list.length < 4 || list.length > 9) return null;
  return list;
}
const showUtme = (l: string[]) => l.map((s) => s.split('/').join(' or ')).join(', ');
const showOlevel = (l: { subject: string; grade: string }[]) => (l.length ? l.map((x) => `${x.subject.split('/').join(' or ')} (${x.grade})`).join(', ') : 'None on record');

/** Splits a cut-off total evenly over n subjects so the scores add back up to it. */
function splitTotal(total: number, n: number) {
  const each = Math.floor(total / n);
  const out = new Array(n).fill(each);
  out[n - 1] += total - each * n;
  return out.map(String);
}
function freeSlot(c: Record<string, any>, used: number[] = []) {
  for (let i = 1; i <= 10; i++) if (!String(c[`ExamType${i}`] || '').trim() && !used.includes(i)) return i;
  return null;
}

/* ----------------------------- labels ----------------------------- */

export const FIELD_LABEL: Record<string, string> = {
  price: 'Tuition (100 level)',
  acceptanceFee: 'Acceptance fee',
  cutOff: 'Cut-off (subject total)',
  utmeSubjects: 'UTME subjects',
  olevel: "O'level",
  courseUrl: 'Course page',
  notOffered: 'Still offered',
};
/** Draft kinds a person must always approve. */
const NEEDS_PERSON = new Set(['cutOff', 'utmeSubjects', 'olevel', 'notOffered', 'newCourse', 'newSchool']);

/* ----------------------------- asking Claude ----------------------------- */

const SYSTEM =
  "You check Nigerian university admission data. Use the university's own website first. Only when it has nothing, use JAMB (jamb.gov.ng), NUC (nuc.edu.ng) or well-known Nigerian education sites. Report only what a page states clearly, and quote its exact words. Never guess.";

const CHANGES_SHAPE =
  '{"changes":[{"courseId":"...","field":"price"|"acceptanceFee"|"cutOff"|"utmeSubjects"|"olevel"|"courseUrl"|"notOffered","newValue":"number for price, acceptanceFee and cutOff; a list of 4 subjects for utmeSubjects, with options as \\"Chemistry/Biology\\"; a list of {\\"subject\\",\\"grade\\"} for olevel; a link for courseUrl; true for notOffered","sourceUrl":"https://...","quote":"exact words from the page"}],"newCourses":[{"title":"...","tuition":number|null,"acceptanceFee":number|null,"durationYears":number|null,"utmeSubjects":["..."],"olevel":[{"subject":"...","grade":"C6"}],"cutOff":number|null,"courseUrl":"https://...","sourceUrl":"https://...","quote":"exact words from the page"}],"ranking":{"the":{"rankInNigeria":"=4","year":2027,"sourceUrl":"https://...","quote":"..."}|null,"unirank":{"rankInNigeria":12,"year":2026,"sourceUrl":"https://...","quote":"..."}|null}}';

type School = { id: string; name: string; websiteUrl: string; region: string; schoolType: string; courses: any[] };

function courseLine(c: any) {
  const ngn = c.currency === 'NGN';
  return {
    courseId: c.id,
    title: c.title,
    tuition: ngn ? c.price : null,
    acceptanceFee: c.acceptanceFeeCurrency === 'NGN' ? c.acceptanceFee : null,
    cutOff: courseCutOff(c),
    utmeSubjects: utmeOf(c),
    olevel: olevelOf(c).map((x) => `${x.subject} ${x.grade}`),
    courseUrl: c.courseWebsiteUrl || null,
  };
}

async function askSchool(run: Run, school: School, chunk: any[], first: boolean, domain: string) {
  const year = new Date().getUTCFullYear();
  const titles = school.courses.map((c) => c.title);
  const extra = first
    ? `
Also:
- List courses this university offers at 100 level (undergraduate degrees) that are NOT in this list of ours: ${JSON.stringify(titles)}. Up to 10. Give each one's details if the page states them.
- Give its current Times Higher Education position among Nigerian universities and its uniRank position in Nigeria, with the year of each ranking, from the ranking body's own site.`
    : `
Leave "newCourses" empty and "ranking" null.`;
  return askJson<any>(
    {
      run,
      system: SYSTEM,
      prompt: `University: ${school.name}, ${school.region} (official site: ${domain}).
Today is ${new Date().toISOString().slice(0, 10)}. We want the ${year}/${year + 1} admission year.
Our current data for some of its courses (naira, 100 level; cutOff is the total of the four UTME subject scores):
${JSON.stringify(chunk.map(courseLine))}

For each of these courses, report any field where the page clearly states something different from ours: tuition, acceptance fee, cut-off, UTME subjects, O'level subjects and minimum grades, the course's own page on ${domain}, or that the university no longer offers the course (only if its own site says so or its course list clearly leaves it out).${extra}
Use empty lists when nothing differs.`,
      maxTokens: 4000,
      webSearch: { maxUses: first ? 5 : 4 },
    },
    CHANGES_SHAPE,
  );
}

/* ----------------------------- checking one university ----------------------------- */

async function recentlyDecided(feature: string) {
  const since = new Date(Date.now() - 120 * 86400_000);
  return listDrafts({ feature, status: ['pending', 'rejected'], since }, 2000);
}
const sigOf = (p: any) => `${p.kind}:${p.courseId || p.schoolId || ''}:${p.field || ''}:${JSON.stringify(p.newValue ?? p.title ?? p.name ?? '')}`;

async function checkSchool(ctx: Ctx, school: School, decided: DraftRow[]) {
  const domain = host(school.websiteUrl);
  if (!domain) {
    skip(ctx.run, 'universities without a website on record');
    return;
  }
  const pendingFor = (courseId: string, field: string) => decided.some((d) => d.status === 'pending' && d.payload?.courseId === courseId && d.payload?.field === field);
  const known = new Set(decided.map((d) => sigOf(d.payload || {})));
  const add = async (payload: any, title: string, detail: string, sourceUrl: string, quote: string) => {
    const kind = sourceKind(sourceUrl, domain);
    payload.source = kind;
    payload.needsPerson = NEEDS_PERSON.has(payload.field) || NEEDS_PERSON.has(payload.kind) || (kind === 'unofficial' && payload.kind !== 'ranking');
    const sig = sigOf(payload);
    if (known.has(sig)) return skip(ctx.run, 'already waiting, or rejected in the last 4 months');
    known.add(sig);
    await ctx.addDraft({ feature: 'dataCheck', title, detail, payload, sourceUrl, sourceQuote: quote });
  };

  const chunks: any[][] = [];
  for (let i = 0; i < school.courses.length; i += COURSES_PER_ASK) chunks.push(school.courses.slice(i, i + COURSES_PER_ASK));
  if (!chunks.length) chunks.push([]);

  for (let k = 0; k < chunks.length; k++) {
    const parsed = await askSchool(ctx.run, school, chunks[k], k === 0, domain);
    const changes: any[] = Array.isArray(parsed?.changes) ? parsed.changes : [];
    const newCourses: any[] = k === 0 && Array.isArray(parsed?.newCourses) ? parsed.newCourses : [];
    ctx.run.found = (ctx.run.found || 0) + changes.length + newCourses.length + (parsed?.ranking?.the ? 1 : 0) + (parsed?.ranking?.unirank ? 1 : 0);

    for (const ch of changes) {
      const course = chunks[k].find((c) => c.id === ch?.courseId);
      const field = String(ch?.field || '');
      if (!course || !FIELD_LABEL[field]) {
        skip(ctx.run, 'not matched to one of our courses');
        continue;
      }
      const sourceUrl = String(ch?.sourceUrl || '');
      const quote = str(ch?.quote, 600);
      if (!host(sourceUrl)) {
        skip(ctx.run, 'no source link');
        continue;
      }
      if (!quote) {
        skip(ctx.run, 'no quote from the page');
        continue;
      }
      if (pendingFor(course.id, field)) {
        skip(ctx.run, 'already waiting for review');
        continue;
      }
      const base = { kind: 'change', courseId: course.id, courseTitle: course.title, schoolId: school.id, schoolName: school.name, field };
      const followers = await followersOf(course.id);
      const tail = `${followers} ${followers === 1 ? 'student follows' : 'students follow'} this course (saved it or were suggested it).`;
      const label = FIELD_LABEL[field];

      if (field === 'price' || field === 'acceptanceFee') {
        const value = Number(ch?.newValue);
        const cur = field === 'price' ? course.currency : course.acceptanceFeeCurrency;
        if (cur !== 'NGN') {
          skip(ctx.run, 'fees not in naira');
          continue;
        }
        if (!Number.isFinite(value) || value < 1000 || value > 50_000_000) {
          skip(ctx.run, 'fee out of range');
          continue;
        }
        const old = Number(course[field] || 0);
        if (old === value) {
          skip(ctx.run, 'same as ours');
          continue;
        }
        await add({ ...base, oldValue: old, newValue: value, oldText: old ? naira(old) : 'Not on record', newText: naira(value), followers }, `${course.title}, ${school.name}: ${label.toLowerCase()} changed`, `${label}: ${old ? naira(old) : 'not on record'} in AlignTraits, ${naira(value)} found. ${tail}`, sourceUrl, quote);
      } else if (field === 'cutOff') {
        const value = Math.round(Number(ch?.newValue));
        if (!Number.isFinite(value) || value < 100 || value > 400) {
          skip(ctx.run, 'cut-off out of range');
          continue;
        }
        const old = courseCutOff(course);
        if (old === value) {
          skip(ctx.run, 'same as ours');
          continue;
        }
        await add({ ...base, oldValue: old, newValue: value, oldText: old ? String(old) : 'Not on record', newText: String(value), followers }, `${course.title}, ${school.name}: cut-off changed`, `Cut-off: ${old ?? 'not on record'} in AlignTraits, ${value} found. ${tail}`, sourceUrl, quote);
      } else if (field === 'utmeSubjects') {
        const value = cleanUtme(ch?.newValue);
        if (!value) {
          skip(ctx.run, 'UTME subjects not a list of 3 or 4');
          continue;
        }
        const old = utmeOf(course);
        if (sameUtme(old, value)) {
          skip(ctx.run, 'same as ours');
          continue;
        }
        await add({ ...base, oldValue: old, newValue: value, oldText: old.length ? showUtme(old) : 'None on record', newText: showUtme(value), followers }, `${course.title}, ${school.name}: UTME subjects changed`, `UTME subjects: ${old.length ? showUtme(old) : 'none on record'} in AlignTraits, ${showUtme(value)} found. ${tail}`, sourceUrl, quote);
      } else if (field === 'olevel') {
        const value = cleanOlevel(ch?.newValue);
        if (!value) {
          skip(ctx.run, "O'level list not readable");
          continue;
        }
        const old = olevelOf(course);
        if (sameOlevel(old, value)) {
          skip(ctx.run, 'same as ours');
          continue;
        }
        await add({ ...base, oldValue: old, newValue: value, oldText: showOlevel(old), newText: showOlevel(value), followers }, `${course.title}, ${school.name}: O'level requirements changed`, `O'level: ${showOlevel(old)} in AlignTraits, ${showOlevel(value)} found. ${tail}`, sourceUrl, quote);
      } else if (field === 'courseUrl') {
        const value = String(ch?.newValue || '');
        if (!onDomain(value, domain) || !value.startsWith('https://')) {
          skip(ctx.run, "course page not on the university's own site");
          continue;
        }
        if (value === course.courseWebsiteUrl) {
          skip(ctx.run, 'same as ours');
          continue;
        }
        await add({ ...base, oldValue: course.courseWebsiteUrl || '', newValue: value, oldText: course.courseWebsiteUrl || 'None on record', newText: value, followers }, `${course.title}, ${school.name}: course page link`, `Course page: ${course.courseWebsiteUrl || 'none on record'} in AlignTraits, ${value} found.`, sourceUrl, quote);
      } else if (field === 'notOffered') {
        if (!onDomain(sourceUrl, domain)) {
          skip(ctx.run, "'no longer offered' not from the university's own site");
          continue;
        }
        await add({ ...base, oldValue: true, newValue: false, oldText: 'Offered', newText: 'Not on the university\'s course list', followers }, `${course.title}, ${school.name}: may no longer be offered`, `The university's own site no longer lists this course. Check it, then edit or remove it in Schools and courses. ${tail}`, sourceUrl, quote);
      }
    }

    for (const n of newCourses) {
      const title = str(n?.title, 140);
      const sourceUrl = String(n?.sourceUrl || '');
      const quote = str(n?.quote, 600);
      if (title.length < 4 || !host(sourceUrl) || !quote) {
        skip(ctx.run, 'new course without a title, source or quote');
        continue;
      }
      const same = (t: string) => t.toLowerCase().replace(/[^a-z]/g, '');
      if (school.courses.some((c) => same(c.title) === same(title))) {
        skip(ctx.run, 'new course already in AlignTraits');
        continue;
      }
      const utme = cleanUtme(n?.utmeSubjects);
      const olevel = cleanOlevel(n?.olevel);
      const tuition = Number(n?.tuition);
      const fee = Number(n?.acceptanceFee);
      const cutOff = Math.round(Number(n?.cutOff));
      const years = Math.round(Number(n?.durationYears));
      const url = String(n?.courseUrl || '');
      const course = {
        title,
        tuition: Number.isFinite(tuition) && tuition >= 1000 && tuition <= 50_000_000 ? tuition : null,
        acceptanceFee: Number.isFinite(fee) && fee >= 1000 && fee <= 5_000_000 ? fee : null,
        durationYears: years >= 2 && years <= 7 ? years : 4,
        utmeSubjects: utme,
        olevel,
        cutOff: cutOff >= 100 && cutOff <= 400 ? cutOff : null,
        courseUrl: onDomain(url, domain) && url.startsWith('https://') ? url : null,
      };
      await add(
        { kind: 'newCourse', schoolId: school.id, schoolName: school.name, title, course },
        `New course: ${title}, ${school.name}`,
        `Found on ${host(sourceUrl)}. ${course.tuition ? `Tuition ${naira(course.tuition)}. ` : 'Tuition not found. '}${utme ? `UTME: ${showUtme(utme)}.` : 'UTME subjects not found.'}`,
        sourceUrl,
        quote,
      );
    }

    if (k === 0 && parsed?.ranking) await rankingDrafts(ctx, school, parsed.ranking, add);
  }
}

/* ----------------------------- rankings ----------------------------- */

type RankRow = { theRank: string | null; theYear: number | null; uniRank: number | null; uniYear: number | null };
const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};
const theText = (rank: string | null, year: number | null) => {
  if (!rank) return 'None on record';
  const n = parseInt(rank.replace(/[^0-9]/g, ''), 10);
  return `${rank.startsWith('=') ? 'Joint ' : ''}${ordinal(n)} in Nigeria, Times Higher Education ${year || ''}`.trim();
};
const uniText = (rank: number | null, year: number | null) => (rank ? `${ordinal(rank)} in Nigeria, uniRank ${year || ''}`.trim() : 'None on record');

async function rankingDrafts(ctx: Ctx, school: School, r: any, add: (p: any, t: string, d: string, u: string, q: string) => Promise<void>) {
  await ensureAdmissionDataTables();
  const rows = (await db.$queryRawUnsafe(`SELECT "theRank","theYear","uniRank","uniYear" FROM "school_admission_data" WHERE "schoolId" = $1`, school.id)) as RankRow[];
  const cur: RankRow = rows[0] || { theRank: null, theYear: null, uniRank: null, uniYear: null };
  const the = r?.the;
  if (the && the.rankInNigeria) {
    const raw = String(the.rankInNigeria).trim();
    const n = parseInt(raw.replace(/[^0-9]/g, ''), 10);
    const year = Math.round(Number(the.year));
    const rank = `${raw.startsWith('=') || /joint/i.test(raw) ? '=' : ''}${n}`;
    if (n > 0 && n < 300 && year >= 2020 && year <= 2035 && onDomain(the.sourceUrl, 'timeshighereducation.com') && str(the.quote, 600)) {
      if (rank !== cur.theRank || year !== Number(cur.theYear)) {
        await add({ kind: 'ranking', body: 'the', schoolId: school.id, schoolName: school.name, oldValue: { rank: cur.theRank, year: cur.theYear }, newValue: { rank, year }, oldText: theText(cur.theRank, cur.theYear), newText: theText(rank, year) }, `${school.name}: Times Higher Education ranking`, `${theText(cur.theRank, cur.theYear)} in AlignTraits, ${theText(rank, year)} found.`, String(the.sourceUrl), str(the.quote, 600));
      } else skip(ctx.run, 'ranking same as ours');
    } else skip(ctx.run, 'ranking not from the ranking body, or unreadable');
  }
  const uni = r?.unirank;
  if (uni && uni.rankInNigeria) {
    const n = Math.round(Number(String(uni.rankInNigeria).replace(/[^0-9]/g, '')));
    const year = Math.round(Number(uni.year));
    if (n > 0 && n < 400 && year >= 2020 && year <= 2035 && onDomain(uni.sourceUrl, 'unirank.org') && str(uni.quote, 600)) {
      if (n !== Number(cur.uniRank) || year !== Number(cur.uniYear)) {
        await add({ kind: 'ranking', body: 'unirank', schoolId: school.id, schoolName: school.name, oldValue: { rank: cur.uniRank, year: cur.uniYear }, newValue: { rank: n, year }, oldText: uniText(cur.uniRank, cur.uniYear), newText: uniText(n, year) }, `${school.name}: uniRank ranking`, `${uniText(cur.uniRank, cur.uniYear)} in AlignTraits, ${uniText(n, year)} found.`, String(uni.sourceUrl), str(uni.quote, 600));
      } else skip(ctx.run, 'ranking same as ours');
    } else skip(ctx.run, 'ranking not from the ranking body, or unreadable');
  }
}

let rankReady: Promise<void> | null = null;
function ensureRankingTable() {
  if (!rankReady) {
    rankReady = db
      .$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "school_ranking_updates" (
        "id" TEXT NOT NULL,
        "schoolId" TEXT NOT NULL,
        "body" TEXT NOT NULL,
        "rank" TEXT NOT NULL,
        "year" INTEGER NOT NULL,
        "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "publishedAt" TIMESTAMP(3),
        CONSTRAINT "school_ranking_updates_pkey" PRIMARY KEY ("id")
      )`)
      .then(() => undefined)
      .catch((e) => {
        rankReady = null;
        throw e;
      });
  }
  return rankReady;
}
/** Writes an approved ranking where students read it (school_admission_data). */
async function publishRanking(schoolId: string, body: string, rank: string, year: number) {
  await ensureAdmissionDataTables();
  const school = await db.school.findUnique({ where: { id: schoolId }, select: { name: true } });
  if (body === 'the') {
    await db.$executeRawUnsafe(
      `INSERT INTO "school_admission_data" ("schoolId","schoolName","theRank","theYear","updatedAt") VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT ("schoolId") DO UPDATE SET "theRank" = $3, "theYear" = $4, "updatedAt" = $5`,
      schoolId, school?.name || '', rank, year, Date.now(),
    );
  } else {
    const n = Number(rank);
    const group = `Top ${Math.ceil(n / 10) * 10} (${Math.max(1, Math.ceil(n / 10) * 10 - 9)}-${Math.ceil(n / 10) * 10})`;
    await db.$executeRawUnsafe(
      `INSERT INTO "school_admission_data" ("schoolId","schoolName","uniRank","uniGroup","uniYear","updatedAt") VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT ("schoolId") DO UPDATE SET "uniRank" = $3, "uniGroup" = $4, "uniYear" = $5, "updatedAt" = $6`,
      schoolId, school?.name || '', n, group, year, Date.now(),
    );
  }
}
/** After the first full round, approved rankings that waited go live together. */
async function publishWaitingRankings() {
  await ensureRankingTable();
  const rows = (await db.$queryRawUnsafe(`SELECT * FROM "school_ranking_updates" WHERE "publishedAt" IS NULL ORDER BY "approvedAt"`)) as any[];
  for (const r of rows) {
    await publishRanking(r.schoolId, r.body, r.rank, Number(r.year));
    await db.$executeRawUnsafe(`UPDATE "school_ranking_updates" SET "publishedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`, r.id);
  }
  return rows.length;
}

/* ----------------------------- new universities ----------------------------- */

const SCHOOL_TYPES: Record<string, string> = { federal: 'FEDERAL_UNIVERSITY', state: 'PUBLIC_UNIVERSITY', private: 'PRIVATE_UNIVERSITY' };

async function discoverSchools(ctx: Ctx, decided: DraftRow[]) {
  const schools = await db.school.findMany({ select: { name: true } });
  const parsed = await askJson<any>(
    {
      run: ctx.run,
      system: SYSTEM,
      prompt: `These Nigerian universities are already in AlignTraits: ${JSON.stringify(schools.map((s) => s.name))}.
Search NUC's list of approved universities (nuc.edu.ng) and recent NUC licensing news. List up to 10 universities that are licensed by NUC, admit undergraduates, and are NOT in our list (watch for other spellings of the same name). Give each one's official website.`,
      maxTokens: 3000,
      webSearch: { maxUses: 4 },
    },
    '{"universities":[{"name":"...","type":"federal"|"state"|"private","state":"Lagos","website":"https://...","sourceUrl":"https://...","quote":"exact words from the page"}]}',
  );
  const list: any[] = Array.isArray(parsed?.universities) ? parsed.universities : [];
  ctx.run.found = (ctx.run.found || 0) + list.length;
  const norm = (s: string) => s.toLowerCase().replace(/\buniversity\b|\bof\b|\bthe\b/g, '').replace(/[^a-z]/g, '');
  const have = new Set(schools.map((s) => norm(s.name)));
  const waiting = new Set(decided.filter((d) => d.payload?.kind === 'newSchool').map((d) => norm(d.payload?.name || '')));
  for (const u of list) {
    const name = str(u?.name, 160);
    const website = String(u?.website || '');
    const sourceUrl = String(u?.sourceUrl || '');
    const quote = str(u?.quote, 600);
    const type = SCHOOL_TYPES[String(u?.type || '').toLowerCase()];
    if (name.length < 6 || !type || !host(website) || !host(sourceUrl) || !quote) {
      skip(ctx.run, 'new university without a type, website, source or quote');
      continue;
    }
    if (have.has(norm(name))) {
      skip(ctx.run, 'university already in AlignTraits');
      continue;
    }
    if (waiting.has(norm(name))) {
      skip(ctx.run, 'already waiting, or rejected in the last 4 months');
      continue;
    }
    waiting.add(norm(name));
    const state = str(u?.state, 60) || 'Not stated';
    const kind = sourceKind(sourceUrl, host(website));
    await ctx.addDraft({
      feature: 'dataCheck',
      title: `New university: ${name}, ${state}`,
      detail: `${type === 'PRIVATE_UNIVERSITY' ? 'Private' : type === 'FEDERAL_UNIVERSITY' ? 'Federal' : 'State'} university · ${host(website)} · found on ${host(sourceUrl)}. Its courses are looked for as soon as you add it.`,
      payload: { kind: 'newSchool', name, schoolType: type, region: state, websiteUrl: website.startsWith('http') ? website : `https://${website}`, source: kind, needsPerson: true },
      sourceUrl,
      sourceQuote: quote,
    });
  }
}

/* ----------------------------- the feature ----------------------------- */

async function allSchools(): Promise<School[]> {
  return (await db.school.findMany({
    select: {
      id: true,
      name: true,
      websiteUrl: true,
      region: true,
      schoolType: true,
      courses: true,
    },
    orderBy: { name: 'asc' },
  })) as any;
}

/** Checks the named universities now (used after a new university is approved). */
export async function checkSchoolsNow(ctx: Ctx, schoolIds: string[]) {
  const decided = await recentlyDecided('dataCheck');
  for (const s of (await allSchools()).filter((x) => schoolIds.includes(x.id))) await checkSchool(ctx, s, decided);
}

async function run(ctx: Ctx) {
  const now = new Date();
  const win = currentWindow(now);
  if (!win && !ctx.manual) {
    const next = nextWindow(now);
    noteRun(ctx.run, `Off until ${next.start.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Africa/Lagos' })}, to save credit`);
    return;
  }
  // Run now outside a round is an extra check of its own: it never uses up the coming round.
  const w = win || nextWindow(now);
  const roundId = win ? roundIdOf(win) : `extra-${new Date(now.getTime() + 3600_000).toISOString().slice(0, 7)}`;
  const round = await roundState(roundId);
  const decided = await recentlyDecided('dataCheck');
  const schools = await allSchools();

  // New universities: once at the start of each round and again in its catch-up week.
  const discoverKey = !win || w.kind === 'round' ? 'discoveredAt' : 'catchupDiscoveredAt';
  if (!round[discoverKey]) {
    try {
      await discoverSchools(ctx, decided);
      round[discoverKey] = now.toISOString();
      await saveRound(roundId, round);
    } catch (e) {
      if (e instanceof AutomationStopped) throw e;
      noteRun(ctx.run, 'Looking for new universities failed this time; it will try again tomorrow');
    }
  }

  const due = schools.filter((s) => !round.checked[s.id]);
  if (!due.length) {
    noteRun(ctx.run, `Every university has been checked this round (${schools.length})`);
    if (win && !round.completedAt) {
      round.completedAt = now.toISOString();
      await saveRound(roundId, round);
      const st = await getState();
      if (!st.rankingsLive) {
        await patchState({ rankingsLive: true, rankingsLiveAt: now.toISOString() });
        const n = await publishWaitingRankings().catch(() => 0);
        noteRun(ctx.run, `First full round finished: ${n} approved rankings are now shown to students`);
      }
    }
    return;
  }
  // Failed universities go first, then never checked, then by name.
  due.sort((a, b) => Number(!!round.failed[b.id]) - Number(!!round.failed[a.id]) || a.name.localeCompare(b.name));
  const share = win ? Math.ceil(due.length / daysLeft(win, now)) : Math.min(5, due.length);
  const batch = due.slice(0, Math.min(MAX_SCHOOLS_PER_RUN, Math.max(1, share)));
  for (const school of batch) {
    try {
      await checkSchool(ctx, school, decided);
      round.checked[school.id] = new Date().toISOString();
      delete round.failed[school.id];
    } catch (e: any) {
      if (e instanceof AutomationStopped) {
        await saveRound(roundId, round);
        throw e;
      }
      round.failed[school.id] = new Date().toISOString();
      noteRun(ctx.run, `${school.name} failed and will be tried again tomorrow`);
    }
    await saveRound(roundId, round);
  }
  noteRun(ctx.run, `${Object.keys(round.checked).length} of ${schools.length} universities checked this round`);
}

/* ----------------------------- approving and undoing ----------------------------- */

function setExamSlots(course: any, data: any, kind: 'utme' | 'olevel', subjects: string[], grades: string[]) {
  const slots: number[] = [];
  for (let i = 1; i <= 10; i++) if (kind === 'utme' ? isUtme(course[`ExamType${i}`]) : isOlevel(course[`ExamType${i}`])) slots.push(i);
  if (!slots.length) {
    const used: number[] = [];
    for (const type of kind === 'utme' ? ['JAMB'] : ['WAEC', 'NECO']) {
      const i = freeSlot(course, used);
      if (!i) break;
      used.push(i);
      slots.push(i);
      data[`ExamType${i}`] = type;
      data[`ExamCountry${i}`] = 'Nigeria';
    }
  }
  for (const i of slots) {
    data[`ExamType${i}Subjects`] = JSON.stringify(subjects);
    data[`ExamType${i}SubGrades`] = JSON.stringify(grades);
  }
}
const examFields = () => {
  const f: string[] = [];
  for (let i = 1; i <= 10; i++) f.push(`ExamType${i}`, `ExamCountry${i}`, `ExamType${i}Subjects`, `ExamType${i}SubGrades`);
  return f;
};

async function apply(d: DraftRow) {
  const p = d.payload || {};
  if (p.kind === 'newSchool') {
    const exists = await db.school.findFirst({ where: { name: p.name } });
    if (exists) throw new Error('A university with this name already exists.');
    const school = await db.school.create({ data: { name: p.name, schoolType: p.schoolType, country: 'Nigeria', region: p.region || 'Not stated', websiteUrl: p.websiteUrl } as any });
    // Look for its courses straight away, in the background. They arrive as New course drafts.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { runSchoolsNow } = require('./service') as { runSchoolsNow: (ids: string[]) => Promise<void> };
    runSchoolsNow([school.id]).catch((e) => console.error('[data check] courses for the new university could not be looked for', e));
    return { schoolId: school.id };
  }
  if (p.kind === 'newCourse') {
    const c = p.course || {};
    const cut = Number(c.cutOff) || 0;
    const utme: string[] = Array.isArray(c.utmeSubjects) ? c.utmeSubjects : [];
    const olevel: { subject: string; grade: string }[] = Array.isArray(c.olevel) ? c.olevel : [];
    const data: any = {
      title: String(p.title).slice(0, 140),
      schoolId: p.schoolId,
      scholarship: 'No',
      duration: Number(c.durationYears) || 4,
      durationPeriod: 'YEARS',
      programLevel: 'Bachelor Degree',
      price: Number(c.tuition) || 0,
      currency: 'NGN',
      acceptanceFee: Number(c.acceptanceFee) || 0,
      acceptanceFeeCurrency: 'NGN',
      courseWebsiteUrl: c.courseUrl || null,
      jambCutOffMark: cut || 0,
    };
    const shell: any = {};
    if (olevel.length) setExamSlots(shell, data, 'olevel', olevel.map((x) => x.subject), olevel.map((x) => x.grade));
    Object.assign(shell, data);
    if (utme.length) setExamSlots(shell, data, 'utme', utme, cut ? splitTotal(cut, utme.length) : []);
    const course = await db.course.create({ data });
    return { courseId: course.id };
  }
  if (p.kind === 'ranking') {
    await ensureRankingTable();
    const id = crypto.randomUUID();
    const rank = String(p.newValue?.rank);
    const year = Number(p.newValue?.year);
    await db.$executeRawUnsafe(`INSERT INTO "school_ranking_updates" ("id","schoolId","body","rank","year") VALUES ($1,$2,$3,$4,$5)`, id, p.schoolId, p.body, rank, year);
    const live = !!(await getState()).rankingsLive;
    if (live) {
      await publishRanking(p.schoolId, p.body, rank, year);
      await db.$executeRawUnsafe(`UPDATE "school_ranking_updates" SET "publishedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`, id);
    }
    return { rankingId: id, live, before: p.oldValue };
  }
  // A change to an existing course.
  const course: any = await db.course.findUnique({ where: { id: p.courseId } });
  if (!course) throw new Error('The course no longer exists.');
  const keep = ['price', 'acceptanceFee', 'courseWebsiteUrl', 'jambCutOffMark', ...examFields()];
  const before: Record<string, unknown> = {};
  for (const k of keep) before[k] = course[k] ?? null;
  const data: any = {};
  if (p.field === 'price' || p.field === 'acceptanceFee') {
    const v = Number(p.newValue);
    if (!Number.isFinite(v) || v < 0 || v > 50_000_000) throw new Error('Enter the fee as a number of naira.');
    data[p.field] = v;
  } else if (p.field === 'courseUrl') {
    if (!/^https:\/\//.test(String(p.newValue))) throw new Error('The course page must be a full https:// link.');
    data.courseWebsiteUrl = String(p.newValue);
  } else if (p.field === 'cutOff') {
    const total = Math.round(Number(p.newValue));
    if (!Number.isFinite(total) || total < 100 || total > 400) throw new Error('The cut-off must be between 100 and 400.');
    const utme = utmeOf(course);
    data.jambCutOffMark = total;
    if (utme.length) setExamSlots(course, data, 'utme', utme, splitTotal(total, utme.length));
  } else if (p.field === 'utmeSubjects') {
    const subjects: string[] = p.newValue;
    const total = courseCutOff(course);
    setExamSlots(course, data, 'utme', subjects, total ? splitTotal(total, subjects.length) : []);
  } else if (p.field === 'olevel') {
    const list: { subject: string; grade: string }[] = p.newValue;
    setExamSlots(course, data, 'olevel', list.map((x) => x.subject), list.map((x) => x.grade));
  } else if (p.field === 'notOffered') {
    return { noted: true };
  } else throw new Error('This draft cannot be applied.');
  await db.course.update({ where: { id: p.courseId }, data });
  await recordCourseChange(p.courseId, [p.field], 'automate', course);
  const after: Record<string, unknown> = {};
  for (const k of Object.keys(data)) after[k] = data[k];
  return { before, after };
}

async function undo(d: DraftRow) {
  const p = d.payload || {};
  const a: any = d.applied || {};
  if (p.kind === 'newSchool') {
    const n = await db.course.count({ where: { schoolId: a.schoolId } });
    if (n) throw new Error('Courses were added to this university since, so it was not removed. Remove them first.');
    await db.school.delete({ where: { id: a.schoolId } });
    return;
  }
  if (p.kind === 'newCourse') {
    const saved = await db.shortlistItem.count({ where: { courseId: a.courseId } });
    if (saved) throw new Error('Students have saved this course since, so it was not removed.');
    await db.course.delete({ where: { id: a.courseId } });
    return;
  }
  if (p.kind === 'ranking') {
    await ensureRankingTable();
    await db.$executeRawUnsafe(`DELETE FROM "school_ranking_updates" WHERE "id" = $1`, a.rankingId);
    if (a.live) {
      const b = p.oldValue || {};
      if (p.body === 'the') await db.$executeRawUnsafe(`UPDATE "school_admission_data" SET "theRank" = $2, "theYear" = $3 WHERE "schoolId" = $1`, p.schoolId, b.rank ?? null, b.year ?? null);
      else await db.$executeRawUnsafe(`UPDATE "school_admission_data" SET "uniRank" = $2, "uniYear" = $3 WHERE "schoolId" = $1`, p.schoolId, b.rank ?? null, b.year ?? null);
    }
    return;
  }
  if (p.field === 'notOffered') return;
  const course: any = await db.course.findUnique({ where: { id: p.courseId } });
  if (!course) return;
  for (const [k, v] of Object.entries(a.after || {})) {
    if (String(course[k] ?? '') !== String(v ?? '')) throw new Error('The course has changed again since, so it was not undone.');
  }
  const data: any = {};
  for (const k of Object.keys(a.after || {})) data[k] = (a.before || {})[k] ?? null;
  await db.course.update({ where: { id: p.courseId }, data });
  await recordCourseChange(p.courseId, [p.field], 'automate', course); // students who saved it see the old value is back
}

/* ----------------------------- for the admin page ----------------------------- */

export async function dataCheckInfo() {
  const now = new Date();
  const win = currentWindow(now);
  const w = win || nextWindow(now);
  const roundId = roundIdOf(w);
  const round = await roundState(roundId);
  const total = await db.school.count();
  const since = new Date(windowsOf(Number(roundId.slice(0, 4))).find((x) => x.id === roundId)!.start);
  const drafts = await listDrafts({ feature: 'dataCheck', since }, 5000);
  const of = (kind: string) => drafts.filter((d) => (d.payload?.kind || 'change') === kind);
  const approved = (l: DraftRow[]) => l.filter((d) => d.status === 'approved' || d.status === 'auto').length;
  const waiting = (l: DraftRow[]) => l.filter((d) => d.status === 'pending').length;
  const runs = (await db.$queryRawUnsafe(
    `SELECT COALESCE(SUM("costUsd"), 0)::float AS cost FROM "automation_runs" WHERE "feature" = 'dataCheck' AND "startedAt" >= $1`,
    since,
  )) as { cost: number }[];
  const nextRun = (() => {
    if (win) {
      const t = new Date(now);
      t.setUTCHours(2, 0, 0, 0); // 3:00 a.m. Lagos
      if (t <= now) t.setUTCDate(t.getUTCDate() + 1);
      return t < win.end ? t : nextWindow(now).start;
    }
    const t = new Date(nextWindow(now).start);
    t.setUTCHours(2, 0, 0, 0);
    return t;
  })();
  const st = await getState();
  return {
    window: win ? { id: win.id, kind: win.kind, round: win.round } : null,
    round: { id: roundId, number: w.round, checked: Object.keys(round.checked).length, total, completedAt: round.completedAt || null },
    changes: { found: of('change').length, approved: approved(of('change')), waiting: waiting(of('change')) },
    newCourses: { found: of('newCourse').length, schools: new Set(of('newCourse').map((d) => d.payload?.schoolId)).size, waiting: waiting(of('newCourse')) },
    newSchools: { found: of('newSchool').length, waiting: waiting(of('newSchool')) },
    rankings: { found: of('ranking').length, live: !!st.rankingsLive },
    costThisRound: Number(runs[0]?.cost || 0),
    perRunNow: win ? Math.min(MAX_SCHOOLS_PER_RUN, Math.max(1, Math.ceil(Math.max(0, total - Object.keys(round.checked).length) / daysLeft(win, now)))) : 0,
    nextRunAt: nextRun.toISOString(),
  };
}

export const dataCheck: FeatureDef = {
  key: 'dataCheck',
  label: 'Course and university data check',
  cron: '0 3 * * *',
  when: 'Rounds: January to March and July to September, daily 3:00 a.m.',
  what: "Checks every university twice a year, and looks for courses and universities we don't have yet.",
  whenOff: 'Update courses by hand in Schools and courses',
  drafts: true,
  hasDefault: false,
  editable: ['newValue', 'course'],
  run,
  apply,
  undo,
};
