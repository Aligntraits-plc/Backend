/*
  One course page for "View Details" on Career path and in School (approved 17 December 2026).

    GET    /courses/:id/page                  everything the page shows (below)
    POST   /courses/:id/save        { replace }  Save: subscribed students into the tier the
                                               course's chance gives, plus Your applications
                                               as Planning; others into Your applications only
    DELETE /courses/:id/save                   Unsave: out of the tier slot (Your applications keeps it)
    POST   /courses/:id/funding     { type }   "I'm interested": loan | income_share | scholarship
    DELETE /courses/:id/funding     { type }   Undo

  What the page shows:
    school      name, type, state, website, ranking (Times Higher Education first, then uniRank).
                No star rating and no view count: both were fixed placeholders. Competition
                (applicants per place) is not shown on this page; it still feeds the target.
    course      duration, tuition, acceptance fee, year one cost, course website
    jamb        the school cut-off and the AlignTraits target (cut-off plus demand and school
                margins, see ./chance), with the scale the chance follows: 15% under the
                target is 10%, the target is 50%, 25% above it is 95%
    olevel      each O'level route with its subjects and grades
    chance      subscribed students with results only; never sent otherwise (locked)
    easy apply  partner university courses only. Active when the student's results fit the
                course; otherwise greyed out with the reason. Not a partner: greyed out.
    saved by    students who saved or track the course, shown from 10
    get ready   practice exams in the course's JAMB subjects, and related workshops
    others      the same course at other schools with the student's chance (subscribed)
    funding     which options the student said they are interested in
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { ensureRolesTables } from '../rolesTables';
import { ensureFormsTables } from '../formsTables';
import { fail, ok } from '../communityRules';
import { EXAM_FIELDS_SELECT } from '../studentInsights';
import { checkCourse, courseRequirements, OLEVEL_GRADES } from './admissionRules';
import { subjectLines } from './subjectLines';
import { CHANCE_CAP, CHANCE_FLOOR, chanceLabel, effectiveCutOff, estimateChance, scoreSentence, tierOf, TIER_LABELS, type Tier } from './chance';
import { rankingOf, schoolDataFor } from './admissionDataService';
import { CHANGE_LABEL, changedForStudent } from '../automation/courseChanges';
import { getPredicted, predictedExamsFor } from './predictedResults';
import { hasJamb, loadCoursesByExactTitle, paid, realExams, SCHOOL_TYPE, scoreCourses, yearOneCost } from './courseMatchService';
import { livePartnerCourses, studentStatus } from '../university/core';
import { canonicalSubject, SUBJECTS } from '../practiceExam/subjects';

type Me = { id: string; role: string; email?: string };

const SAVED_BY_MIN = 10;
export const FUNDING_TYPES = ['loan', 'income_share', 'scholarship'] as const;
type FundingType = (typeof FUNDING_TYPES)[number];

const SCHOOL_KIND: Record<string, string> = { FEDERAL_UNIVERSITY: 'Federal university', PRIVATE_UNIVERSITY: 'Private university', PUBLIC_UNIVERSITY: 'State university' };
const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const quizKey = (subject: string) => (subject === 'islamic religious studies' ? 'Islamic Studies' : canonicalSubject(subject));
const JAMB_QUIZ = new Set(SUBJECTS.filter((s) => s.exams.includes('JAMB')).map((s) => s.key));

/** Workshops that help with a JAMB subject (slugs from workshopService). */
const WORKSHOPS: { slug: string; title: string; subject?: string }[] = [
  { slug: 'use-of-english-comprehension-and-lexis', title: 'Use of English: Comprehension and Lexis', subject: 'English' },
  { slug: 'post-utme-mathematics-intensive', title: 'Post-UTME Mathematics Intensive', subject: 'Mathematics' },
  { slug: 'physics-past-questions-explained', title: 'Physics Past Questions, Explained', subject: 'Physics' },
  { slug: 'post-utme-screening-step-by-step', title: 'Post-UTME Screening, Step by Step' },
];

export const courseSelect = {
  id: true,
  title: true,
  programLevel: true,
  duration: true,
  durationPeriod: true,
  price: true,
  currency: true,
  acceptanceFee: true,
  acceptanceFeeCurrency: true,
  objectives: true,
  courseWebsiteUrl: true,
  jambCutOffMark: true,
  ...EXAM_FIELDS_SELECT,
  university: { select: { id: true, name: true, schoolType: true, region: true, logo: true, websiteUrl: true } },
} as const;

const withHttp = (u: string | null | undefined) => {
  const t = String(u || '').trim();
  if (!t) return null;
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
};
const durationLabel = (n: number, period: string) => {
  const unit = String(period || 'YEARS').toLowerCase().replace(/s$/, '');
  return n > 0 ? `${n} ${unit}${n === 1 ? '' : 's'}` : null;
};
const naira = (amount: number, currency: string) => (currency === 'NGN' && amount > 0 ? Math.round(amount) : null);

/** The student's exams for one course: real results, or predicted ones built for its subjects. */
export async function examsFor(userId: string, req: ReturnType<typeof courseRequirements>) {
  const real = await realExams(userId);
  if (hasJamb(real)) return { exams: real, mode: 'real' as const, predicted: null };
  const predicted = await getPredicted(userId);
  if (!predicted) return { exams: real, mode: null, predicted: null };
  const built = predictedExamsFor({ requirements: req.utme[0]?.requirements || [] }, predicted);
  return { exams: built.exams, mode: 'predicted' as const, predicted };
}

type Chance =
  | { state: 'locked' | 'noResults' }
  | { state: 'notEligible'; reason: string }
  | { state: 'ready'; chance: number; chanceLabel: string; tier: Tier | null; tierLabel: string | null; sentence: string; outOfReach: boolean };

export async function coursePageService(me: Me, courseId: string) {
  await Promise.all([ensureRolesTables(), ensureFormsTables()]);
  const c = await db.course.findUnique({ where: { id: courseId }, select: courseSelect });
  if (!c) return fail(404, 'Course not found.');
  const req = courseRequirements(c as any);
  // Everything that only needs the course runs at the same time (20 Dec 2026: the page
  // used to wait for about 12 lookups one after another).
  const [account, dataMap, found, liveMap, slot, application, savers, trackers, sameTitle] = await Promise.all([
    db.user.findUnique({ where: { id: me.id }, select: { email: true, payment_plan: true, payment_plan_expires_at: true } }),
    schoolDataFor([c.university.id]),
    examsFor(me.id, req),
    livePartnerCourses([c.id]),
    db.shortlistItem.findFirst({ where: { userId: me.id, courseId: c.id }, select: { tier: true } }),
    db.studentApplication.findUnique({ where: { userId_courseId: { userId: me.id, courseId: c.id } } }),
    db.shortlistItem.findMany({ where: { courseId: c.id }, select: { userId: true } }),
    db.studentApplication.findMany({ where: { courseId: c.id }, select: { userId: true } }),
    loadCoursesByExactTitle(c.title),
  ]);
  const subscribed = paid(account);
  const data = dataMap.get(c.university.id);
  const rank = rankingOf(data);

  // JAMB: the school's cut-off and our target.
  const utme = req.utme[0] || null;
  const eff = utme?.cutOff ? effectiveCutOff({ base: utme.cutOff, title: c.title, schoolType: c.university.schoolType, applicantsPerPlace: data?.applicantsPerPlace, courseMark: c.jambCutOffMark }) : null;
  const demandWords = eff?.demand === 'high' ? 'a high demand course' : eff?.demand === 'medium' ? 'a popular course' : null;
  const jamb = utme
    ? {
        subjects: utme.requirements.map((opts) => opts.map(cap).join(' / ')),
        // What the page shows (24 Dec 2026): short names for long lists, equal lines put together.
        lines: subjectLines(utme.requirements),
        schoolCutOff: utme.cutOff,
        cutOffIsMinimum: utme.cutOffSource === 'national',
        target: eff?.cutOff ?? null,
        estimated: !!eff?.estimated,
        why: eff?.estimated
          ? `${demandWords ? `${c.title} is ${demandWords}` : 'Many applicants choose this school'}, so we add a margin to the school's cut-off. This is an estimate until the department publishes its own cut-off.`
          : null,
        scale: eff ? { low: Math.round(eff.cutOff * 0.85), target: eff.cutOff, high: Math.min(400, Math.round(eff.cutOff * 1.25)) } : null,
      }
    : null;
  const olevel = req.olevel.map((r) => {
    const grades = r.requirements.map((_, i) => (OLEVEL_GRADES.includes(r.grades[i]) ? r.grades[i] : 'C6'));
    return {
      examType: r.examType,
      subjects: r.requirements.map((opts, i) => ({ name: opts.map(cap).join(' / '), grade: grades[i] })),
      lines: subjectLines(r.requirements, grades),
    };
  });

  // The student's chance (subscribed, with results).
  let chance: Chance;
  let tier: Tier | null = null;
  let fits = false;
  if (!found.mode) chance = { state: 'noResults' };
  else {
    const check = checkCourse(c as any, found.exams);
    const qualifies = check.subjectsOk && check.olevelOk && check.score !== null && check.cutOff !== null && !!eff;
    let n = 0;
    if (qualifies) {
      n = estimateChance(check.score!, eff!.cutOff);
      tier = tierOf(n);
    }
    fits = qualifies && !!tier;
    if (!subscribed) chance = { state: 'locked' };
    else if (!qualifies) chance = { state: 'notEligible', reason: check.reason };
    else
      chance = {
        state: 'ready',
        chance: n,
        chanceLabel: chanceLabel(n),
        tier,
        tierLabel: tier ? TIER_LABELS[tier] : null,
        sentence: scoreSentence(check.score!, eff!.cutOff, eff!.estimated, found.mode === 'predicted'),
        outOfReach: !tier,
      };
  }

  // Easy apply: partner universities only, and only for a student whose results fit.
  const live = liveMap.get(c.id) || null;
  let partner: null | { uniCourseId: string; university: string; closesOn: string | null; applied: string | null; canApply: boolean; reason: string | null } = null;
  if (live) {
    const [uc, app] = await Promise.all([
      db.uniCourse.findUnique({ where: { id: live.uniCourseId }, select: { closesOn: true } }),
      db.uniApplication.findUnique({ where: { uniCourseId_userId: { uniCourseId: live.uniCourseId, userId: me.id } } }),
    ]);
    const applied = app && app.status !== 'WITHDRAWN' ? studentStatus(app) : null;
    const closed = !!uc?.closesOn && uc.closesOn < new Date().toISOString().slice(0, 10);
    const reason = closed
      ? 'Applications for this course have closed.'
      : !found.mode
        ? 'Add your results to apply with Easy apply.'
        : !fits
          ? chance.state === 'notEligible'
            ? chance.reason
            : 'Your results do not fit this course yet.'
          : null;
    if (!reason) {
      // Easy apply needs the course to have been offered to this student (see studentSide applyTarget).
      await db.uniOffer
        .upsert({ where: { userId_uniCourseId: { userId: me.id, uniCourseId: live.uniCourseId } }, update: { offeredAt: new Date(), tier: tier! }, create: { userId: me.id, uniCourseId: live.uniCourseId, tier: tier! } })
        .catch(() => undefined);
    }
    partner = { uniCourseId: live.uniCourseId, university: live.university, closesOn: uc?.closesOn || null, applied, canApply: !reason, reason };
  }

  // How many students saved or track it.
  const savedBy = new Set([...savers, ...trackers].map((r) => r.userId)).size;

  // Funding interest and the same course at other schools (subscribed with results only), together.
  const same = subscribed && found.mode ? sameTitle.filter((x) => x.id !== c.id) : [];
  const [interests, scored] = await Promise.all([
    account?.email ? db.financialInterest.findMany({ where: { email: account.email.trim().toLowerCase(), type: { in: [...FUNDING_TYPES] } }, select: { type: true } }) : Promise.resolve([] as { type: string }[]),
    same.length ? scoreCourses(same, found.mode === 'predicted' ? null : found.exams, found.predicted, '') : Promise.resolve([] as Awaited<ReturnType<typeof scoreCourses>>),
  ]);
  let others: { courseId: string; title: string; school: string; schoolType: string; tier: Tier; tierLabel: string; chance: number; yearOneCost: number | null }[] = [];
  if (scored.length) {
    const pickOne = (t: Tier) => scored.filter((m) => m.tier === t).sort((a, b) => a.rankOrder - b.rankOrder || b.chance - a.chance)[0];
    others = (['realistic', 'safety', 'reach'] as Tier[])
      .map(pickOne)
      .filter(Boolean)
      .map((m) => ({ courseId: m.courseId, title: m.title, school: m.school, schoolType: m.schoolType, tier: m.tier, tierLabel: m.tierLabel, chance: m.chance, yearOneCost: m.yearOneCost }));
  }

  const quizSubjects = (utme?.requirements || [])
    .map((opts) => (opts.length === 1 || opts[0] === 'english' ? quizKey(opts[0]) : ''))
    .filter((s) => JAMB_QUIZ.has(s));
  const quiz = [...new Set(quizSubjects)];
  // "This course changed" (22 Dec 2026): only for a student who saved it or was suggested it.
  const changed = (await changedForStudent(me.id, c.id).catch(() => []))[0] || null;

  return ok({
    changedAt: changed ? changed.changedAt : null,
    changedWhat: changed ? changed.fields.map((f) => CHANGE_LABEL[f] || f) : [],
    course: {
      id: c.id,
      title: c.title,
      programLevel: c.programLevel,
      duration: durationLabel(c.duration, c.durationPeriod),
      tuition: naira(c.price, c.currency),
      acceptanceFee: naira(c.acceptanceFee, c.acceptanceFeeCurrency),
      yearOneCost: yearOneCost(c),
      website: withHttp(c.courseWebsiteUrl),
      about: c.objectives || null,
    },
    school: {
      id: c.university.id,
      name: c.university.name,
      type: SCHOOL_KIND[c.university.schoolType] || SCHOOL_TYPE[c.university.schoolType] || '',
      state: c.university.region || null,
      logo: c.university.logo || null,
      website: withHttp(c.university.websiteUrl),
      ranking: rank ? { label: rank.label, source: rank.source } : null,
    },
    requirements: { jamb, olevel },
    access: { subscribed, results: found.mode },
    chance,
    partner,
    saved: { tier: (slot?.tier as Tier) || null, application: application ? application.status : null },
    savedBy: savedBy >= SAVED_BY_MIN ? savedBy : null,
    getReady: { subjects: quiz, workshops: WORKSHOPS.filter((w) => !w.subject || quiz.includes(w.subject)).slice(0, 2).map(({ slug, title }) => ({ slug, title })) },
    others,
    funding: Object.fromEntries(FUNDING_TYPES.map((t) => [t, interests.some((i) => i.type === t)])) as Record<FundingType, boolean>,
    chanceScale: { floor: CHANCE_FLOOR, cap: CHANCE_CAP },
  });
}

/* ----------------------------- Save ----------------------------- */

async function addToApplications(userId: string, courseId: string) {
  const existing = await db.studentApplication.findUnique({ where: { userId_courseId: { userId, courseId } } });
  if (existing) return { added: false, full: false };
  const count = await db.studentApplication.count({ where: { userId } });
  if (count >= 20) return { added: false, full: true };
  await db.studentApplication.create({ data: { userId, courseId, status: 'planning' } });
  return { added: true, full: false };
}

/**
 * Save. Subscribed students with results: the course goes into the tier its chance gives.
 * If that tier already holds another course, nothing changes until the student picks:
 * replace: true makes this the tier's course, replace: false only adds it to Your applications.
 * Everyone else: Your applications only.
 */
export async function saveCourseService(me: Me, courseId: string, body: Record<string, unknown>) {
  await ensureRolesTables();
  const page = (await coursePageService(me, courseId)) as any;
  if (!page.ok) return page;
  const d = page.data;
  const ch = d.chance;
  const tier: Tier | null = ch.state === 'ready' ? ch.tier : null;
  if (!tier) {
    const r = await addToApplications(me.id, courseId);
    if (r.full) return fail(400, 'You can track up to 20 applications. Remove one on your dashboard first.');
    return ok({ tier: null, application: 'planning' }, 'Saved to Your applications', r.added ? 201 : 200);
  }
  const current = await db.shortlistItem.findFirst({ where: { userId: me.id, tier, NOT: { courseId } } });
  const replace = body?.replace;
  if (current && replace === undefined) {
    const other = await db.course.findUnique({ where: { id: current.courseId }, select: { id: true, title: true, university: { select: { name: true } } } });
    return fail(409, `You already have a ${TIER_LABELS[tier]}.`, {
      code: 'TIER_TAKEN',
      tier,
      tierLabel: TIER_LABELS[tier],
      current: other ? { courseId: other.id, title: other.title, school: other.university.name } : null,
      this: { courseId, title: d.course.title, school: d.school.name, chance: ch.chance },
    });
  }
  const r = await addToApplications(me.id, courseId);
  if (current && replace !== true) return ok({ tier: null, application: 'planning' }, 'Added to Your applications', r.added ? 201 : 200);
  await db.$transaction([
    db.shortlistItem.deleteMany({ where: { userId: me.id, OR: [{ tier }, { courseId }] } }),
    db.shortlistItem.create({ data: { userId: me.id, courseId, tier } }),
  ]);
  // The course it replaced stays in Your applications.
  if (current) await addToApplications(me.id, current.courseId);
  return ok({ tier, tierLabel: TIER_LABELS[tier], application: 'planning' }, `Saved as your ${TIER_LABELS[tier]}`, 201);
}

export async function unsaveCourseService(me: Me, courseId: string) {
  await ensureRolesTables();
  await db.shortlistItem.deleteMany({ where: { userId: me.id, courseId } });
  return ok({ tier: null }, 'Removed from your matches');
}

/* ----------------------------- Funding interest ----------------------------- */

export async function fundingInterestService(me: Me, courseId: string, body: Record<string, unknown>, on: boolean) {
  await ensureFormsTables();
  const type = String(body?.type || '') as FundingType;
  if (!FUNDING_TYPES.includes(type)) return fail(400, 'Pick a funding option.');
  const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true } });
  if (!course) return fail(404, 'Course not found.');
  const account = await db.user.findUnique({ where: { id: me.id }, select: { email: true } });
  if (!account?.email) return fail(404, 'Account not found.');
  const email = account.email.trim().toLowerCase();
  if (!on) {
    await db.financialInterest.deleteMany({ where: { email, type } });
    return ok({ type, interested: false }, 'Removed');
  }
  // One interest per student and option (the same list as the website's forms); the latest course is kept.
  await db.$executeRaw`INSERT INTO "financial_interests" ("id", "email", "type", "source", "userId", "courseId")
    VALUES (${crypto.randomUUID()}, ${email}, ${type}, 'course page', ${me.id}, ${courseId})
    ON CONFLICT ("email", "type") DO UPDATE SET "userId" = EXCLUDED."userId", "courseId" = EXCLUDED."courseId"`;
  return ok({ type, interested: true }, "We'll tell you first when it opens");
}
