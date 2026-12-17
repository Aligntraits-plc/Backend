/*
  University partners, the student's side (5 December 2026):

    partner cards     myCourseMatchesService asks partnerPicks() which of the student's matches
                      are live partner courses. Every such card carries the "Partner university"
                      label. Up to one per tier, not already a top pick, shows in the
                      "Partner universities you fit" row with Easy apply. Budget: when the
                      student set a yearly budget, a course above it is not offered.
    seen              the card was on screen: one qualified recommendation per student, course
                      and plan (needs an offer made in the last 48 hours, so it cannot be faked).
                      The university sees the student's email, state and the date (Tosin's call).
    opened            "See course" pressed, for the university's numbers.
    apply preview     exactly what the university will get.
    apply             the student's own consent (no parent step, Tosin's call). The full career
                      report goes only when ticked. The university's team gets an email.
    my applications   status in plain words, withdraw while it is still New.
    Your applications Easy apply marks the course Submitted on the dashboard; withdrawing puts it back to Planning.
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { getStudentSettingsService } from '../studentSettingsService';
import { reportForUser } from '../careerReport/careerReportService';
import { getPredicted, predictedUtmeGeneral } from '../admission/predictedResults';
import { sendNotice, siteUrl } from '../rolesMail';
import { ensureUniversityTables } from './universityTables';
import { DAY, livePartnerCourses, liveState, studentStatus } from './core';

type Me = { id: string; role: string; firstname: string; lastname: string; email: string };

/** The parts of a course match this file needs (see courseMatchService Match). */
type MatchLike = { courseId: string; tier: string; score: number; yearOneCost: number | null; [k: string]: unknown };
export type PartnerTag = { uniCourseId: string; university: string; applied: string | null; applicationId: string | null };

const budgetOf = async (userId: string) => {
  const s = await db.studentSettings.findUnique({ where: { userId }, select: { budgetYearly: true } }).catch(() => null);
  return s?.budgetYearly && s.budgetYearly > 0 ? s.budgetYearly : null;
};

/**
 * Labels every live partner course among the student's matches and picks the partner row:
 * at most one per tier, never a course already in the top three, within budget when one is set.
 * Records an offer for each card that has Easy apply (top picks and the partner row).
 */
export async function partnerPicks<M extends MatchLike>(userId: string, all: M[], topIds: Set<string>) {
  const tags = new Map<string, PartnerTag>();
  const live = await livePartnerCourses([...new Set(all.map((m) => m.courseId))]);
  if (!live.size) return { tags, row: [] as (M & { partner: PartnerTag })[], budget: null as number | null };
  const budget = await budgetOf(userId);
  const apps = await db.uniApplication.findMany({ where: { userId, uniCourseId: { in: [...live.values()].map((l) => l.uniCourseId) } } });
  for (const [courseId, l] of live) {
    const a = apps.find((x) => x.uniCourseId === l.uniCourseId && x.status !== 'WITHDRAWN'); // withdrawn: can apply again
    tags.set(courseId, { uniCourseId: l.uniCourseId, university: l.university, applied: a ? studentStatus(a) : null, applicationId: a?.id ?? null });
  }
  const fits = (m: M) => budget === null || (m.yearOneCost !== null && m.yearOneCost <= budget);
  const row: (M & { partner: PartnerTag })[] = [];
  for (const tier of ['reach', 'realistic', 'safety']) {
    const pick = all
      .filter((m) => m.tier === tier && tags.has(m.courseId) && !topIds.has(m.courseId) && fits(m) && !row.some((r) => r.courseId === m.courseId))
      .sort((a, b) => Number(b.chance ?? 0) - Number(a.chance ?? 0))[0];
    if (pick) row.push({ ...pick, partner: tags.get(pick.courseId)! });
  }
  const offered = [...row.map((m) => ({ id: m.partner.uniCourseId, tier: m.tier })), ...all.filter((m) => topIds.has(m.courseId) && tags.has(m.courseId)).map((m) => ({ id: tags.get(m.courseId)!.uniCourseId, tier: m.tier }))];
  for (const o of offered) {
    await db.uniOffer
      .upsert({ where: { userId_uniCourseId: { userId, uniCourseId: o.id } }, update: { offeredAt: new Date(), tier: o.tier }, create: { userId, uniCourseId: o.id, tier: o.tier } })
      .catch(() => undefined);
  }
  return { tags, row, budget };
}

/** The partner card was on the student's screen: one recommendation per student, course and plan. */
export async function partnerSeenService(me: Me, body: Record<string, unknown>) {
  await ensureUniversityTables();
  const ids = Array.isArray(body?.uniCourseIds) ? body.uniCourseIds.filter((x): x is string => typeof x === 'string').slice(0, 6) : [];
  if (!ids.length) return fail(400, 'Nothing to record.');
  const offers = await db.uniOffer.findMany({ where: { userId: me.id, uniCourseId: { in: ids }, offeredAt: { gte: new Date(Date.now() - 2 * DAY) } } });
  if (!offers.length) return ok({ counted: 0 });
  const user = await db.user.findUnique({ where: { id: me.id }, select: { email: true, region: true } });
  let counted = 0;
  for (const o of offers) {
    const course = await db.uniCourse.findUnique({ where: { id: o.uniCourseId } });
    if (!course || course.status !== 'LIVE') continue;
    const uni = await db.partnerUniversity.findUnique({ where: { id: course.universityId } });
    if (!uni) continue;
    const s = await liveState(uni);
    if (!s.live || !s.plan) continue;
    const score = await currentScore(me.id);
    try {
      await db.uniRecommendation.create({
        data: { universityId: uni.id, uniCourseId: course.id, planId: s.plan.id, userId: me.id, tier: o.tier, email: user?.email || me.email, state: user?.region || null, score },
      });
      counted++;
    } catch {
      /* already counted for this plan */
    }
  }
  return ok({ counted });
}

async function currentScore(userId: string): Promise<number | null> {
  const s = await getStudentSettingsService({ id: userId } as Me).catch(() => null);
  const total = (s as any)?.data?.academics?.utme?.total;
  if (typeof total === 'number') return total;
  const p = await getPredicted(userId).catch(() => null);
  return p ? predictedUtmeGeneral(p.subjects).low : null;
}

/** "See course" on a partner card. */
export async function partnerOpenedService(me: Me, body: Record<string, unknown>) {
  await ensureUniversityTables();
  const id = typeof body?.uniCourseId === 'string' ? body.uniCourseId : '';
  const offer = id ? await db.uniOffer.findUnique({ where: { userId_uniCourseId: { userId: me.id, uniCourseId: id } } }) : null;
  if (!offer) return ok({ counted: false });
  await db.uniCourseOpen.create({ data: { userId: me.id, uniCourseId: id } }).catch(() => undefined);
  return ok({ counted: true });
}

/* ------------------------------ Easy apply ------------------------------ */

async function applyTarget(me: Me, uniCourseId: unknown) {
  await ensureUniversityTables();
  const id = typeof uniCourseId === 'string' ? uniCourseId : '';
  const course = id ? await db.uniCourse.findUnique({ where: { id } }) : null;
  if (!course || course.status === 'DRAFT' || course.status === 'REJECTED') return { error: fail(404, 'This course is not open for Easy apply.') };
  const uni = await db.partnerUniversity.findUnique({ where: { id: course.universityId } });
  if (!uni || uni.status !== 'ACTIVE' || !uni.agreementAt) return { error: fail(409, `${uni?.name || 'This university'} is not taking Easy apply applications at the moment.`) };
  // Only a student who was shown this course can apply to it through AlignTraits.
  const offer = await db.uniOffer.findUnique({ where: { userId_uniCourseId: { userId: me.id, uniCourseId: course.id } } });
  if (!offer || offer.offeredAt.getTime() < Date.now() - 30 * DAY) return { error: fail(403, 'Open this course from your course matches to apply.') };
  return { course, uni };
}

/** What the university will get, built from the student's own Profile, results and report. */
async function buildSnapshot(me: Me) {
  const settings = (await getStudentSettingsService(me)) as any;
  if (!settings?.ok) return null;
  const { profile, academics } = settings.data;
  const report = await reportForUser(me.id);
  const predicted = academics.utme.complete ? null : await getPredicted(me.id).catch(() => null);
  const range = predicted ? predictedUtmeGeneral(predicted.subjects) : null;
  return {
    name: [profile.firstname, profile.middleName, profile.lastname].filter(Boolean).join(' '),
    phone: profile.phone || '',
    email: profile.email,
    state: profile.stateLive || '',
    stateOfOrigin: profile.stateOfOrigin || '',
    dob: profile.dob || null,
    classLevel: profile.classLevel || '',
    jamb: academics.utme.complete ? { year: academics.utme.year, total: academics.utme.total, subjects: academics.utme.subjects } : null,
    predictedJamb: range ? { low: range.low, high: range.high } : null,
    olevel:
      academics.olevel.status === 'AWAITING'
        ? { status: 'Awaiting result', examBody: academics.olevel.examBody, year: academics.olevel.year, sittings: academics.olevel.sittings, grades: [] }
        : { status: 'Out', examBody: academics.olevel.examBody, year: academics.olevel.year, sittings: academics.olevel.sittings, grades: academics.olevel.grades },
    personality: report
      ? { headline: report.writing.heroLine, strengths: report.writing.strengths.slice(0, 3), topTraits: report.ranked.slice(0, 2).map((t) => `${t.name} ${t.score}`) }
      : null,
    parent: profile.guardianName || profile.guardianPhone ? { name: profile.guardianName, relation: profile.guardianRelation, phone: profile.guardianPhone } : null,
  };
}
export type Snapshot = NonNullable<Awaited<ReturnType<typeof buildSnapshot>>>;

const missingOf = (s: Snapshot) => [
  ...(!s.phone ? ['phone'] : []),
  ...(!s.jamb && !s.predictedJamb ? ['results'] : []),
];
const MISSING_TEXT: Record<string, string> = { phone: 'your phone number (Profile)', results: 'your JAMB results (Academic records)' };

export async function applyPreviewService(me: Me, uniCourseId: unknown) {
  const t = await applyTarget(me, uniCourseId);
  if (t.error) return t.error;
  const snap = await buildSnapshot(me);
  if (!snap) return fail(404, 'Account not found.');
  const existing = await db.uniApplication.findUnique({ where: { uniCourseId_userId: { uniCourseId: t.course!.id, userId: me.id } } });
  return ok({
    course: { id: t.course!.id, title: t.course!.title, university: t.uni!.name, state: t.uni!.state },
    share: snap,
    hasReport: !!snap.personality,
    missing: missingOf(snap),
    application: existing && existing.status !== 'WITHDRAWN' ? { id: existing.id, status: studentStatus(existing), at: existing.createdAt } : null,
  });
}

export async function applyService(me: Me, uniCourseId: unknown, body: Record<string, unknown>) {
  const t = await applyTarget(me, uniCourseId);
  if (t.error) return t.error;
  if (body?.consent !== true) return fail(400, 'Tick the box to agree to share these details.', { fields: { consent: 'Tick the box to agree to share these details.' } });
  const snap = await buildSnapshot(me);
  if (!snap) return fail(404, 'Account not found.');
  const missing = missingOf(snap);
  if (missing.length) return fail(400, `Add ${missing.map((m) => MISSING_TEXT[m]).join(' and ')} first.`, { code: 'MISSING_DETAILS', missing });
  const course = t.course!;
  const uni = t.uni!;
  const existing = await db.uniApplication.findUnique({ where: { uniCourseId_userId: { uniCourseId: course.id, userId: me.id } } });
  if (existing && existing.status !== 'WITHDRAWN') return fail(409, 'You have already applied for this course.');
  const data = { status: 'NEW', snapshot: JSON.stringify(snap), shareReport: body?.shareReport === true && !!snap.personality, consentAt: new Date(), notes: '', firstOpenedAt: null, contactedAt: null, statusChangedAt: null };
  const app = existing
    ? await db.uniApplication.update({ where: { id: existing.id }, data: { ...data, createdAt: new Date() } })
    : await db.uniApplication.create({ data: { id: crypto.randomUUID(), universityId: uni.id, uniCourseId: course.id, userId: me.id, ...data } });

  // Your applications on the dashboard shows it as Submitted (17 December 2026).
  if (course.courseId) {
    await db.studentApplication
      .upsert({ where: { userId_courseId: { userId: me.id, courseId: course.courseId } }, update: { status: 'submitted' }, create: { userId: me.id, courseId: course.courseId, status: 'submitted' } })
      .catch((error) => console.error('Your applications could not be updated:', error));
  }

  // Tell the university's team (owners and admissions officers).
  const staff = await db.uniStaff.findMany({ where: { universityId: uni.id, role: { in: ['OWNER', 'OFFICER'] } } });
  const users = staff.length ? await db.user.findMany({ where: { id: { in: staff.map((s) => s.userId) } }, select: { email: true, firstname: true } }) : [];
  for (const u of users) {
    await sendNotice({
      to: u.email,
      subject: `New application for ${course.title}`,
      name: u.firstname || 'there',
      label: 'Easy apply',
      headline: `${snap.name.split(' ')[0]} applied for ${course.title}`,
      lines: [`A student who fits ${course.title} has applied through AlignTraits Easy apply.`, `Please reply within 7 days. Students can see when you have opened their application.`],
      ctaUrl: `${siteUrl()}/university/applicants?id=${app.id}`,
      ctaLabel: 'Open the application',
      footer: 'Use these details only for this application.',
    });
  }
  return ok({ id: app.id, status: studentStatus(app) }, `Application sent to ${uni.name}.`, 201);
}

export async function myApplicationsService(me: Me) {
  await ensureUniversityTables();
  const rows = await db.uniApplication.findMany({ where: { userId: me.id }, orderBy: { createdAt: 'desc' }, take: 50 });
  const courses = rows.length ? await db.uniCourse.findMany({ where: { id: { in: rows.map((r) => r.uniCourseId) } } }) : [];
  const unis = courses.length ? await db.partnerUniversity.findMany({ where: { id: { in: [...new Set(courses.map((c) => c.universityId))] } } }) : [];
  return ok(
    rows.map((r) => {
      const c = courses.find((x) => x.id === r.uniCourseId);
      return {
        id: r.id,
        course: c?.title || 'Course',
        university: unis.find((u) => u.id === c?.universityId)?.name || 'University',
        status: studentStatus(r),
        code: r.status,
        appliedAt: r.createdAt,
        openedAt: r.firstOpenedAt,
        sharedReport: r.shareReport,
        canWithdraw: r.status === 'NEW',
      };
    })
  );
}

export async function withdrawApplicationService(me: Me, id: string) {
  await ensureUniversityTables();
  const row = await db.uniApplication.findUnique({ where: { id } });
  if (!row || row.userId !== me.id) return fail(404, 'Application not found.');
  if (row.status !== 'NEW') return fail(409, 'The university has already replied, so this application can no longer be withdrawn here. Contact them directly.');
  await db.uniApplication.update({ where: { id }, data: { status: 'WITHDRAWN', statusChangedAt: new Date() } });
  // Back to Planning in Your applications, unless the student already moved it on.
  const uc = await db.uniCourse.findUnique({ where: { id: row.uniCourseId }, select: { courseId: true } });
  if (uc?.courseId) await db.studentApplication.updateMany({ where: { userId: me.id, courseId: uc.courseId, status: 'submitted' }, data: { status: 'planning' } }).catch(() => undefined);
  return ok({ id, status: 'Withdrawn' }, 'Application withdrawn.');
}
