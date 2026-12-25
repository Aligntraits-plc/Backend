import { db } from '../../config/db';
import { CHANGE_LABEL, CLOSING_DATE, ensureCourseChangeTables } from '../automation/courseChanges';
import { fail, ok } from '../communityRules';
import { stamp } from '../notifications/store';
import { checkCourse, courseRequirements } from './admissionRules';
import { schoolDataFor } from './admissionDataService';
import { effectiveCutOff, estimateChance, scoreSentence, tierOf, TIER_LABELS, type Tier } from './chance';
import { courseSelect, examsFor } from './coursePageService';
import { paid } from './courseMatchService';
import { subjectLines } from './subjectLines';

/*
  "What changed" (approved design, 24 Dec 2026): one course a student saved, before and now.

  Before is the course as it was just before the first change the student has not seen. Now is the
  course as it is today, so a value that was changed and put back shows as no change at all.
  The chance is worked out twice with the same rules as the course page (./chance).
*/

export type CourseRow = Record<string, any>;
type ChangeRow = { fields: string; before: string | null; changedAt: Date };
const DAY = 24 * 60 * 60 * 1000;

const olevelText = (c: CourseRow) =>
  courseRequirements(c)
    .olevel.map((r) => subjectLines(r.requirements, r.requirements.map((_, i) => r.grades[i] || '')).map((l) => `${l.name}${l.grade ? ` ${l.grade}` : ''}`).join(', '))
    .join(' / ');
const utmeText = (c: CourseRow) => (courseRequirements(c).utme[0]?.requirements || []).map((o) => o.join('/')).join(', ');
const cutOffOf = (c: CourseRow) => courseRequirements(c).utme[0]?.cutOff ?? null;

/** What is really different between the course then and now. */
export function realChanges(was: CourseRow, now: CourseRow): string[] {
  const out: string[] = [];
  if (cutOffOf(was) !== cutOffOf(now)) out.push('cutOff');
  if (Number(was.price) !== Number(now.price)) out.push('price');
  if (Number(was.acceptanceFee) !== Number(now.acceptanceFee)) out.push('acceptanceFee');
  if (utmeText(was) !== utmeText(now)) out.push('utmeSubjects');
  if (olevelText(was) !== olevelText(now)) out.push('olevel');
  if ((was.closesOn || '') !== (now.closesOn || '')) out.push(CLOSING_DATE);
  return out;
}

/** The course as it was before these changes. `rows` must be newest first. */
export function courseBefore(now: CourseRow, rows: { before: string | null }[]): CourseRow {
  const was = { ...now };
  for (const r of rows) {
    try {
      if (r.before) Object.assign(was, JSON.parse(r.before));
    } catch {
      // An unreadable note is skipped: the page then shows less, never something wrong.
    }
  }
  return was;
}

/** The closing date for Easy apply, when the course belongs to a partner university. */
export async function closingDates(courseIds: string[]): Promise<Map<string, string | null>> {
  if (!courseIds.length) return new Map();
  const rows = await db.uniCourse.findMany({ where: { courseId: { in: courseIds }, status: 'LIVE' }, select: { courseId: true, closesOn: true } }).catch(() => []);
  return new Map(rows.map((r) => [r.courseId as string, r.closesOn]));
}

const naira = (v: unknown, currency: unknown) => (Number(v) > 0 ? (currency === 'NGN' || !currency ? `₦${Math.round(Number(v)).toLocaleString('en-NG')}` : `${currency} ${Math.round(Number(v)).toLocaleString('en-NG')}`) : 'Not listed');
const dayText = (v: unknown) => (v ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${String(v).slice(0, 10)}T12:00:00Z`)) : 'No date');

type Side = { chance: number | null; tier: Tier | null; reason: string | null; score: number | null; target: number | null; estimated: boolean; predicted: boolean };

/** GET /career/changes/course/:courseId?since= */
export async function courseChangePageService(me: { id: string }, courseId: string, sinceRaw: unknown) {
  await ensureCourseChangeTables();
  const asked = typeof sinceRaw === 'string' ? new Date(sinceRaw) : null;
  const oldest = new Date(Date.now() - 60 * DAY);
  const since = asked && !Number.isNaN(asked.getTime()) && asked > oldest ? asked : oldest;
  const [course, rows, closing] = await Promise.all([
    db.course.findUnique({ where: { id: courseId }, select: courseSelect }),
    db.$queryRawUnsafe(`SELECT "fields", "before", "changedAt" FROM "course_changes" WHERE "courseId" = $1 AND "changedAt" >= $2::text::timestamp ORDER BY "changedAt" DESC LIMIT 100`, courseId, stamp(since)) as Promise<ChangeRow[]>,
    closingDates([courseId]),
  ]);
  if (!course) return fail(404, 'This course is no longer on AlignTraits.');
  const now: CourseRow = { ...course, closesOn: closing.get(courseId) ?? null };
  const was = courseBefore(now, rows);
  const changed = realChanges(was, now);
  const base = { course: { id: course.id, title: course.title }, school: course.university.name, changedAt: rows[0] ? new Date(rows[0].changedAt).toISOString() : null };
  const known = rows.some((r) => r.before);
  // Changes from before 25 Dec 2026 have no old values. The page then names them and opens the course.
  const named = known ? changed : [...new Set(rows.flatMap((r) => r.fields.split(',')))];
  if (!known || !changed.length) return ok({ ...base, what: named.map((f) => CHANGE_LABEL[f] || f), chance: null, items: [], lines: [] });

  const [account, dataMap] = await Promise.all([db.user.findUnique({ where: { id: me.id }, select: { payment_plan: true, payment_plan_expires_at: true } }), schoolDataFor([course.university.id])]);
  const data = dataMap.get(course.university.id);
  const side = async (c: CourseRow): Promise<Side | null> => {
    const req = courseRequirements(c);
    const found = await examsFor(me.id, req);
    if (!found.mode) return null;
    const base0 = req.utme[0]?.cutOff;
    const eff = base0 ? effectiveCutOff({ base: base0, title: c.title, schoolType: c.university.schoolType, applicantsPerPlace: data?.applicantsPerPlace, courseMark: c.jambCutOffMark }) : null;
    const check = checkCourse(c, found.exams);
    const fits = check.subjectsOk && check.olevelOk && check.score !== null && check.cutOff !== null && !!eff;
    const n = fits ? estimateChance(check.score!, eff!.cutOff) : null;
    return { chance: n, tier: n === null ? null : tierOf(n), reason: fits ? null : check.reason, score: check.score, target: eff?.cutOff ?? null, estimated: !!eff?.estimated, predicted: found.mode === 'predicted' };
  };

  const lines: string[] = [];
  const cut = { before: cutOffOf(was), now: cutOffOf(now) };
  if (changed.includes('cutOff') && cut.before !== null && cut.now !== null) {
    const by = cut.now - cut.before;
    lines.push(`The cut-off moved ${by > 0 ? 'up' : 'down'} by ${Math.abs(by)}.`);
  }
  const touchesChance = changed.some((f) => f === 'cutOff' || f === 'utmeSubjects' || f === 'olevel');
  let chance: { before: number | null; now: number | null } | null = null;
  let ask: 'plan' | 'results' | null = null;
  if (touchesChance) {
    if (!paid(account)) ask = 'plan';
    else {
      const [a, b] = await Promise.all([side(was), side(now)]);
      if (!a || !b) ask = 'results';
      else {
        chance = { before: a.chance, now: b.chance };
        if (b.chance === null) lines.push(b.reason ? `${b.reason.replace(/\.?$/, '.')}` : 'Your results do not fit this course now.');
        else {
          if (b.score !== null && b.target !== null) lines.push(scoreSentence(b.score, b.target, b.estimated, b.predicted));
          const label = (t: Tier | null) => (t ? TIER_LABELS[t] : null);
          if (!b.tier) lines.push('It is now out of reach with your results.');
          else if (a.tier === b.tier) lines.push(`This course stays a ${label(b.tier)} for you.`);
          else if (a.tier) lines.push(`This course moves from ${label(a.tier)} to ${label(b.tier)} for you.`);
          else lines.push(`This course is now a ${label(b.tier)} for you.`);
        }
      }
    }
  }
  const items = changed.map((f) => {
    const pair = (before: string, after: string) => ({ field: f, label: LABEL[f], before, now: after });
    if (f === 'cutOff') return pair(cut.before === null ? 'Not listed' : String(cut.before), cut.now === null ? 'Not listed' : String(cut.now));
    if (f === 'price') return pair(naira(was.price, was.currency), naira(now.price, now.currency));
    if (f === 'acceptanceFee') return pair(naira(was.acceptanceFee, was.acceptanceFeeCurrency), naira(now.acceptanceFee, now.acceptanceFeeCurrency));
    if (f === CLOSING_DATE) return pair(dayText(was.closesOn), dayText(now.closesOn));
    const text = f === 'olevel' ? olevelText : utmeText;
    const show = (s: string) => (s ? s.replace(/(^|[\s,/])([a-z])/g, (_m, p, ch) => p + ch.toUpperCase()).slice(0, 300) : 'Not listed');
    return pair(show(text(was)), show(text(now)));
  });
  return ok({ ...base, what: changed.map((f) => CHANGE_LABEL[f] || (f === CLOSING_DATE ? 'closing date' : f)), chance, ask, items, lines });
}

const LABEL: Record<string, string> = { cutOff: 'Cut-off', price: 'Tuition a year', acceptanceFee: 'Acceptance fee', utmeSubjects: 'UTME subjects', olevel: "O'level requirements", [CLOSING_DATE]: 'Closing date' };
