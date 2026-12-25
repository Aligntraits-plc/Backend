/*
  The university portal (/university), for staff of a partner university (role UNIVERSITY).
  Built 5 December 2026 from the University partners designs: Overview, Applicants, Courses,
  Plan and Team, plus "Students reached".

  Every function starts from the signed-in person's own university and filters by it here,
  on the server, so a university only ever sees its own courses and students.
  Roles inside a university: OWNER (agreement, plan, team), OFFICER (applicants, courses),
  VIEWER (read only).
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { CLOSING_DATE, recordCourseChange } from '../automation/courseChanges';
import { applicationAnswered, applicationOpened } from '../notifications/events';
import { fail, ok } from '../communityRules';
import { reportForUser } from '../careerReport/careerReportService';
import { createUniversityInvite, resendUniversityInvite } from '../inviteService';
import { ensureUniversityTables } from './universityTables';
import {
  APP_STATUS_LABEL,
  DAY,
  PLANS,
  REPLY_DAYS,
  UNI_ROLE_LABEL,
  UNI_ROLES,
  cleanEmail,
  currentPlan,
  isEmail,
  isPlanKey,
  listOf,
  liveState,
  money,
  text,
  typicalReplyDays,
  waitingSince,
} from './core';

type Me = { id: string; role: string; firstname: string; lastname: string; email: string };

async function mine(me: Me) {
  await ensureUniversityTables();
  const staff = await db.uniStaff.findUnique({ where: { userId: me.id } });
  if (!staff) return { error: fail(403, 'This account is not linked to a partner university.') };
  const uni = await db.partnerUniversity.findUnique({ where: { id: staff.universityId } });
  if (!uni || uni.status === 'ARCHIVED') return { error: fail(403, 'This university is no longer a partner. Contact AlignTraits.') };
  return { staff, uni };
}
const canEdit = (role: string) => role === 'OWNER' || role === 'OFFICER';
const ownerOnly = () => fail(403, "Only your university's owner account can do this.");

/* ------------------------------ Me and setup ------------------------------ */

export async function uniMeService(me: Me) {
  const m = await mine(me);
  if (m.error) return m.error;
  const { staff, uni } = m;
  const state = await liveState(uni);
  const requested = await db.uniPlan.findFirst({ where: { universityId: uni.id, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } });
  const courses = await db.uniCourse.groupBy({ by: ['status'], where: { universityId: uni.id }, _count: { _all: true } });
  const count = (s: string) => courses.find((c) => c.status === s)?._count._all ?? 0;
  const newApplicants = await db.uniApplication.count({ where: { universityId: uni.id, status: 'NEW' } });
  return ok({
    university: { id: uni.id, name: uni.name, state: uni.state, agreementAt: uni.agreementAt },
    me: { name: `${me.firstname} ${me.lastname}`.trim(), role: staff.role, roleLabel: UNI_ROLE_LABEL[staff.role] || staff.role },
    live: { live: state.live, reason: state.reason, reasonText: state.reasonText },
    plan: state.plan ? presentPlan(state.plan) : null,
    requestedPlan: requested ? presentPlan({ ...requested, used: 0, left: requested.quota }) : null,
    courses: { live: count('LIVE'), inReview: count('IN_REVIEW'), draft: count('DRAFT') + count('REJECTED'), paused: count('PAUSED') },
    newApplicants,
    setup: { agreement: !!uni.agreementAt, courses: count('LIVE') + count('IN_REVIEW') > 0, plan: !!state.plan || !!requested },
  });
}

function presentPlan(p: { id: string; plan: string; quota: number; priceNaira: number; courseLimit: number | null; status: string; startsAt: Date | null; endsAt: Date | null; used: number; left: number }) {
  return {
    id: p.id,
    plan: p.plan,
    label: PLANS[p.plan as keyof typeof PLANS]?.label || p.plan,
    quota: p.quota,
    used: p.used,
    left: p.left,
    priceNaira: p.priceNaira,
    courseLimit: p.courseLimit,
    status: p.status,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
  };
}

export async function uniAgreementService(me: Me, body: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (m.staff.role !== 'OWNER') return ownerOnly();
  if (body?.agree !== true) return fail(400, 'Tick the box to accept the data agreement.');
  if (m.uni.agreementAt) return ok({ agreementAt: m.uni.agreementAt }, 'Already accepted.');
  const u = await db.partnerUniversity.update({ where: { id: m.uni.id }, data: { agreementAt: new Date(), agreementById: me.id } });
  return ok({ agreementAt: u.agreementAt }, 'Data agreement accepted.');
}

export async function uniRequestPlanService(me: Me, body: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (m.staff.role !== 'OWNER') return ownerOnly();
  if (!m.uni.agreementAt) return fail(409, 'Accept the data agreement first.');
  if (!isPlanKey(body?.plan)) return fail(400, 'Pick a plan.');
  const p = PLANS[body.plan];
  await db.uniPlan.updateMany({ where: { universityId: m.uni.id, status: 'REQUESTED' }, data: { status: 'CANCELLED' } });
  const row = await db.uniPlan.create({
    data: { id: crypto.randomUUID(), universityId: m.uni.id, plan: body.plan, quota: p.quota, priceNaira: p.price, courseLimit: p.courseLimit, status: 'REQUESTED', requestedById: me.id },
  });
  return ok(presentPlan({ ...row, used: 0, left: row.quota }), `${p.label} plan requested. AlignTraits will send you an invoice; the plan starts when payment arrives.`, 201);
}

/* -------------------------------- Overview -------------------------------- */

const SCORE_BANDS = [
  { label: 'Below 200', min: 0, max: 199 },
  { label: '200 to 229', min: 200, max: 229 },
  { label: '230 to 249', min: 230, max: 249 },
  { label: '250 to 269', min: 250, max: 269 },
  { label: '270 and above', min: 270, max: 400 },
];

export async function uniOverviewService(me: Me) {
  const m = await mine(me);
  if (m.error) return m.error;
  const uniId = m.uni.id;
  const plan = await currentPlan(uniId);
  const courses = await db.uniCourse.findMany({ where: { universityId: uniId }, orderBy: { createdAt: 'asc' } });
  const ids = courses.map((c) => c.id);
  const [recs, opens, apps] = await Promise.all([
    db.uniRecommendation.findMany({ where: { universityId: uniId }, select: { uniCourseId: true, userId: true, state: true, score: true, planId: true } }),
    ids.length ? db.uniCourseOpen.groupBy({ by: ['uniCourseId'], where: { uniCourseId: { in: ids } }, _count: { _all: true } }) : [],
    db.uniApplication.groupBy({ by: ['uniCourseId'], where: { universityId: uniId, status: { not: 'WITHDRAWN' } }, _count: { _all: true } }),
  ]);
  const opensOf = (id: string) => (opens as { uniCourseId: string; _count: { _all: number } }[]).find((o) => o.uniCourseId === id)?._count._all ?? 0;
  const appsOf = (id: string) => apps.find((a) => a.uniCourseId === id)?._count._all ?? 0;
  const reachedOf = (id: string) => new Set(recs.filter((r) => r.uniCourseId === id).map((r) => r.userId)).size;

  // Who you're reaching: unique students, by state and by JAMB score.
  const byStudent = new Map<string, { state: string | null; score: number | null }>();
  for (const r of recs) if (!byStudent.has(r.userId)) byStudent.set(r.userId, { state: r.state, score: r.score });
  const stateCount = new Map<string, number>();
  for (const s of byStudent.values()) if (s.state) stateCount.set(s.state, (stateCount.get(s.state) || 0) + 1);
  const topStates = [...stateCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([state, count]) => ({ state, count }));
  const scores = SCORE_BANDS.map((b) => ({ label: b.label, count: [...byStudent.values()].filter((s) => s.score !== null && s.score >= b.min && s.score <= b.max).length })).filter(
    (b) => b.count > 0
  );

  return ok({
    plan: plan ? presentPlan(plan) : null,
    tiles: {
      used: plan?.used ?? 0,
      quota: plan?.quota ?? 0,
      opened: (opens as { _count: { _all: number } }[]).reduce((a, o) => a + o._count._all, 0),
      applied: apps.reduce((a, x) => a + x._count._all, 0),
      replyDays: await typicalReplyDays(uniId),
      waiting: await waitingSince(uniId, REPLY_DAYS),
    },
    courses: courses.map((c) => ({ id: c.id, title: c.title, status: c.status, pending: c.pending, reached: reachedOf(c.id), opened: opensOf(c.id), applied: appsOf(c.id) })),
    reach: { students: byStudent.size, topStates, scores },
  });
}

/* ----------------------------- Students reached ----------------------------- */

export async function uniReachService(me: Me, query: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  const courseId = typeof query?.course === 'string' ? query.course : '';
  const rows = await db.uniRecommendation.findMany({
    where: { universityId: m.uni.id, ...(courseId ? { uniCourseId: courseId } : {}) },
    orderBy: { shownAt: 'desc' },
    take: 1000,
  });
  const courses = await db.uniCourse.findMany({ where: { universityId: m.uni.id }, select: { id: true, title: true } });
  const title = (id: string) => courses.find((c) => c.id === id)?.title || 'Course';
  const tierLabel: Record<string, string> = { reach: 'Reach', realistic: 'Realistic match', safety: 'Safety net' };
  return ok({
    courses,
    rows: rows.map((r) => ({ id: r.id, email: r.email, state: r.state, course: title(r.uniCourseId), courseId: r.uniCourseId, tier: tierLabel[r.tier] || r.tier, score: r.score, shownAt: r.shownAt })),
  });
}

/* -------------------------------- Applicants -------------------------------- */

export async function uniApplicantsService(me: Me, query: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  const status = typeof query?.status === 'string' && query.status in APP_STATUS_LABEL ? query.status : 'NEW';
  const all = await db.uniApplication.findMany({ where: { universityId: m.uni.id }, orderBy: { createdAt: 'desc' }, take: 1000 });
  const courses = await db.uniCourse.findMany({ where: { universityId: m.uni.id }, select: { id: true, title: true } });
  const counts: Record<string, number> = { NEW: 0, CONTACTED: 0, OFFERED: 0, CLOSED: 0 };
  for (const a of all) counts[a.status === 'NOT_SUITABLE' || a.status === 'WITHDRAWN' ? 'CLOSED' : a.status] = (counts[a.status === 'NOT_SUITABLE' || a.status === 'WITHDRAWN' ? 'CLOSED' : a.status] || 0) + 1;
  const pick = status === 'NOT_SUITABLE' || status === 'WITHDRAWN' ? ['NOT_SUITABLE', 'WITHDRAWN'] : [status];
  return ok({
    counts,
    total: all.length,
    rows: all
      .filter((a) => pick.includes(a.status))
      .map((a) => {
        const s = JSON.parse(a.snapshot || '{}');
        return {
          id: a.id,
          name: s.name || 'Student',
          course: courses.find((c) => c.id === a.uniCourseId)?.title || 'Course',
          jamb: s.jamb?.total ?? null,
          predicted: s.predictedJamb ? `${s.predictedJamb.low} to ${s.predictedJamb.high} (predicted)` : null,
          state: s.state || '',
          status: a.status,
          statusLabel: APP_STATUS_LABEL[a.status],
          appliedAt: a.createdAt,
          waitingDays: a.status === 'NEW' ? Math.floor((Date.now() - a.createdAt.getTime()) / DAY) : null,
          opened: !!a.firstOpenedAt,
        };
      }),
  });
}

async function ownApplication(me: Me, id: string) {
  const m = await mine(me);
  if (m.error) return { error: m.error };
  const app = await db.uniApplication.findUnique({ where: { id } });
  if (!app || app.universityId !== m.uni.id) return { error: fail(404, 'Application not found.') };
  return { ...m, app };
}

export async function uniApplicantService(me: Me, id: string) {
  const o = await ownApplication(me, id);
  if (o.error) return o.error;
  const { app, uni } = o;
  // Every time someone opens a profile it is recorded (AlignTraits watches this).
  await db.uniProfileView.create({ data: { id: crypto.randomUUID(), applicationId: app.id, universityId: uni!.id, viewerId: me.id } });
  const course = await db.uniCourse.findUnique({ where: { id: app.uniCourseId }, select: { title: true } });
  if (!app.firstOpenedAt) {
    await db.uniApplication.update({ where: { id: app.id }, data: { firstOpenedAt: new Date() } });
    if (app.status !== 'WITHDRAWN') applicationOpened(app, uni!.name, course?.title || 'a course');
  }
  return ok({
    id: app.id,
    course: course?.title || 'Course',
    status: app.status,
    statusLabel: APP_STATUS_LABEL[app.status],
    appliedAt: app.createdAt,
    consentAt: app.consentAt,
    notes: app.notes,
    sharedReport: app.shareReport,
    student: JSON.parse(app.snapshot || '{}'),
    canEdit: canEdit(o.staff!.role) && app.status !== 'WITHDRAWN',
  });
}

export async function uniApplicantReportService(me: Me, id: string) {
  const o = await ownApplication(me, id);
  if (o.error) return o.error;
  if (!o.app.shareReport) return fail(403, 'The student did not share their full career report.');
  const report = await reportForUser(o.app.userId);
  if (!report) return fail(404, 'The career report is not available.');
  await db.uniProfileView.create({ data: { id: crypto.randomUUID(), applicationId: o.app.id, universityId: o.uni!.id, viewerId: me.id } });
  return ok({ traits: report.ranked, writing: { heroLine: report.writing.heroLine, who: report.writing.who, strengths: report.writing.strengths, growth: report.writing.growth, careers: report.writing.careers.map((c) => ({ label: c.label, reason: c.reason })) } });
}

export async function uniUpdateApplicantService(me: Me, id: string, body: Record<string, unknown>) {
  const o = await ownApplication(me, id);
  if (o.error) return o.error;
  if (!canEdit(o.staff!.role)) return fail(403, 'Viewers can read applications but not change them.');
  if (o.app.status === 'WITHDRAWN') return fail(409, 'The student withdrew this application.');
  const data: Record<string, unknown> = {};
  if (body?.status !== undefined) {
    const s = String(body.status);
    if (!['NEW', 'CONTACTED', 'OFFERED', 'NOT_SUITABLE'].includes(s)) return fail(400, 'Pick a status.');
    if (s !== o.app.status) {
      data.status = s;
      data.statusChangedAt = new Date();
      if (s !== 'NEW' && !o.app.contactedAt) data.contactedAt = new Date(); // their first reply
    }
  }
  if (body?.notes !== undefined) data.notes = typeof body.notes === 'string' ? body.notes.slice(0, 2000) : '';
  const updated = Object.keys(data).length ? await db.uniApplication.update({ where: { id }, data }) : o.app;
  if (data.status && data.status !== 'NEW') {
    const course = await db.uniCourse.findUnique({ where: { id: o.app.uniCourseId }, select: { title: true } });
    applicationAnswered(o.app, o.uni!.name, course?.title || 'a course', String(data.status));
  }
  return ok({ id, status: updated.status, statusLabel: APP_STATUS_LABEL[updated.status], notes: updated.notes }, 'Saved');
}

/* --------------------------------- Courses --------------------------------- */

function presentCourse(c: Awaited<ReturnType<typeof db.uniCourse.findFirst>> & {}) {
  return {
    id: c.id,
    title: c.title,
    faculty: c.faculty,
    lengthYears: c.lengthYears,
    closesOn: c.closesOn,
    cutOff: c.cutOff,
    jambSubjects: listOf(c.jambSubjects),
    olevelSubjects: listOf(c.olevelSubjects),
    tuition: c.tuition,
    otherFees: c.otherFees,
    hostel: c.hostel,
    yearCost: (c.tuition ?? 0) + (c.otherFees ?? 0) || null,
    status: c.status,
    pending: c.pending,
    reviewNote: c.reviewNote,
    submittedAt: c.submittedAt,
    linked: !!c.courseId,
  };
}

export async function uniCoursesService(me: Me) {
  const m = await mine(me);
  if (m.error) return m.error;
  const rows = await db.uniCourse.findMany({ where: { universityId: m.uni.id }, orderBy: { createdAt: 'asc' } });
  const plan = await currentPlan(m.uni.id);
  const requested = await db.uniPlan.findFirst({ where: { universityId: m.uni.id, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } });
  const limit = plan ? plan.courseLimit : requested ? requested.courseLimit : null;
  const used = rows.filter((r) => ['LIVE', 'IN_REVIEW', 'PAUSED'].includes(r.status)).length;
  return ok({ rows: rows.map(presentCourse), limit, used, canEdit: canEdit(m.staff.role) });
}

const SUBJECT_MAX = 9;
function courseInput(body: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  const title = text(body?.title, 120);
  if (title.length < 3) errors.title = 'Enter the course name.';
  const subjects = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => text(x, 60)).filter(Boolean).slice(0, SUBJECT_MAX);
  const jamb = subjects(body?.jambSubjects);
  const olevel = subjects(body?.olevelSubjects);
  const cutOff = body?.cutOff === '' || body?.cutOff == null ? null : Math.round(Number(body.cutOff));
  if (cutOff !== null && (!Number.isFinite(cutOff) || cutOff < 100 || cutOff > 400)) errors.cutOff = 'A JAMB cut-off is between 100 and 400.';
  const lengthYears = body?.lengthYears === '' || body?.lengthYears == null ? null : Math.round(Number(body.lengthYears));
  if (lengthYears !== null && (!Number.isFinite(lengthYears) || lengthYears < 1 || lengthYears > 8)) errors.lengthYears = 'Course length is 1 to 8 years.';
  const closesOn = typeof body?.closesOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.closesOn) ? body.closesOn : null;
  return {
    errors,
    data: {
      title,
      faculty: text(body?.faculty, 120),
      lengthYears,
      closesOn,
      cutOff,
      jambSubjects: JSON.stringify(jamb),
      olevelSubjects: JSON.stringify(olevel),
      tuition: money(body?.tuition),
      otherFees: money(body?.otherFees),
      hostel: money(body?.hostel),
    },
  };
}
function readyToSubmit(d: ReturnType<typeof courseInput>['data']) {
  const errors: Record<string, string> = {};
  if (d.cutOff === null) errors.cutOff = 'Enter the JAMB cut-off.';
  if (listOf(d.jambSubjects).length !== 4) errors.jambSubjects = 'List the 4 JAMB subjects, English included.';
  if (listOf(d.olevelSubjects).length < 5) errors.olevelSubjects = "List at least 5 O'level credits.";
  if (!d.tuition) errors.tuition = 'Enter the tuition for a year.';
  return errors;
}

export async function uniSaveCourseService(me: Me, id: string | null, body: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (!canEdit(m.staff.role)) return fail(403, 'Viewers can read courses but not change them.');
  const { errors, data } = courseInput(body);
  if (Object.keys(errors).length) return fail(400, Object.values(errors)[0], { fields: errors });
  const submit = body?.submit === true;
  if (submit) {
    const more = readyToSubmit(data);
    if (Object.keys(more).length) return fail(400, Object.values(more)[0], { fields: more });
  }
  let row;
  if (id) {
    const old = await db.uniCourse.findUnique({ where: { id } });
    if (!old || old.universityId !== m.uni.id) return fail(404, 'Course not found.');
    const live = old.status === 'LIVE' || old.status === 'PAUSED';
    row = await db.uniCourse.update({
      where: { id },
      data: {
        ...data,
        // A live course keeps showing what AlignTraits approved until the change is checked.
        ...(submit ? (live ? { pending: true, submittedAt: new Date() } : { status: 'IN_REVIEW', submittedAt: new Date(), reviewNote: null }) : {}),
      },
    });
    // The closing date shows to students straight away, so those who saved the course hear about it.
    if (old.status === 'LIVE' && old.courseId && (old.closesOn || '') !== (row.closesOn || '')) await recordCourseChange(old.courseId, [CLOSING_DATE], 'admin', { closesOn: old.closesOn ?? null });
  } else {
    if (submit) {
      const limit = await courseRoom(m.uni.id);
      if (limit) return limit;
    }
    row = await db.uniCourse.create({ data: { id: crypto.randomUUID(), universityId: m.uni.id, ...data, status: submit ? 'IN_REVIEW' : 'DRAFT', submittedAt: submit ? new Date() : null } });
  }
  if (id && submit && row.status === 'IN_REVIEW') {
    const limit = await courseRoom(m.uni.id, row.id);
    if (limit) {
      await db.uniCourse.update({ where: { id: row.id }, data: { status: 'DRAFT', submittedAt: null } });
      return limit;
    }
  }
  return ok(presentCourse(row), submit ? 'Sent for checking. AlignTraits usually checks within 2 working days.' : 'Draft saved', id ? 200 : 201);
}

/** Refuses when the plan's course slots are full (counting live, paused and in review). */
async function courseRoom(universityId: string, exceptId?: string) {
  const plan = await currentPlan(universityId);
  const requested = plan ? null : await db.uniPlan.findFirst({ where: { universityId, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } });
  const limit = plan ? plan.courseLimit : requested ? requested.courseLimit : null;
  if (limit === null) return null;
  const used = await db.uniCourse.count({ where: { universityId, status: { in: ['LIVE', 'IN_REVIEW', 'PAUSED'] }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  return used >= limit ? fail(409, `Your plan covers ${limit} courses and they are all in use. Pause or remove one, or move to a bigger plan.`) : null;
}

export async function uniCourseStatusService(me: Me, id: string, body: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (!canEdit(m.staff.role)) return fail(403, 'Viewers can read courses but not change them.');
  const c = await db.uniCourse.findUnique({ where: { id } });
  if (!c || c.universityId !== m.uni.id) return fail(404, 'Course not found.');
  const action = String(body?.action || '');
  if (action === 'pause' && c.status === 'LIVE') return ok(presentCourse(await db.uniCourse.update({ where: { id }, data: { status: 'PAUSED' } })), 'Course paused. Students no longer see it.');
  if (action === 'resume' && c.status === 'PAUSED') return ok(presentCourse(await db.uniCourse.update({ where: { id }, data: { status: 'LIVE' } })), 'Course is live again.');
  if (action === 'delete' && ['DRAFT', 'REJECTED'].includes(c.status)) {
    await db.uniCourse.delete({ where: { id } });
    return ok({ id }, 'Draft removed.');
  }
  return fail(409, 'That change is not possible for this course.');
}

/* ---------------------------------- Team ---------------------------------- */

export async function uniTeamService(me: Me) {
  const m = await mine(me);
  if (m.error) return m.error;
  const staff = await db.uniStaff.findMany({ where: { universityId: m.uni.id }, orderBy: { createdAt: 'asc' } });
  const users = await db.user.findMany({ where: { id: { in: staff.map((s) => s.userId) } }, select: { id: true, firstname: true, lastname: true, email: true } });
  const seen = await db.userLastSeen.findMany({ where: { userId: { in: staff.map((s) => s.userId) } } }).catch(() => []);
  const invites = await db.roleInvite.findMany({ where: { universityId: m.uni.id, acceptedAt: null, revokedAt: null }, orderBy: { createdAt: 'desc' } });
  return ok({
    canManage: m.staff.role === 'OWNER',
    people: staff.map((s) => {
      const u = users.find((x) => x.id === s.userId);
      return { userId: s.userId, name: u ? `${u.firstname} ${u.lastname}`.trim() : '', email: u?.email || '', role: s.role, roleLabel: UNI_ROLE_LABEL[s.role], lastSeen: seen.find((x) => x.userId === s.userId)?.at ?? null, you: s.userId === me.id };
    }),
    invites: invites.map((i) => ({ id: i.id, email: i.email, role: i.uniRole || 'OFFICER', roleLabel: UNI_ROLE_LABEL[i.uniRole || 'OFFICER'], expiresAt: i.expiresAt, expired: i.expiresAt.getTime() <= Date.now() })),
  });
}

export async function uniInviteService(me: Me, body: Record<string, unknown>) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (m.staff.role !== 'OWNER') return ownerOnly();
  const email = cleanEmail(body?.email);
  if (!isEmail(email)) return fail(400, 'Enter a valid email address.');
  const role = (UNI_ROLES as readonly string[]).includes(String(body?.role)) ? String(body.role) : 'OFFICER';
  return createUniversityInvite(me, email, { id: m.uni.id, name: m.uni.name }, role);
}

export async function uniResendInviteService(me: Me, id: string) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (m.staff.role !== 'OWNER') return ownerOnly();
  return resendUniversityInvite(me, id, m.uni.id);
}

export async function uniRemoveMemberService(me: Me, userId: string) {
  const m = await mine(me);
  if (m.error) return m.error;
  if (m.staff.role !== 'OWNER') return ownerOnly();
  if (userId === me.id) return fail(409, "You can't remove yourself. Ask another owner, or AlignTraits.");
  const row = await db.uniStaff.findUnique({ where: { userId } });
  if (!row || row.universityId !== m.uni.id) return fail(404, 'Team member not found.');
  // A university staff account exists only for the portal, so it is closed: they can be invited again later.
  await db.uniStaff.delete({ where: { userId } });
  await db.user.delete({ where: { id: userId } }).catch(() => db.user.update({ where: { id: userId }, data: { password: '' } }).catch(() => undefined));
  return ok({ userId }, 'Removed from your team.');
}
