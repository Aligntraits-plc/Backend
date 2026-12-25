/*
  AlignTraits admin: partner universities (5 December 2026, design 7 "monitoring universities").

    list       every university with its plan use, applicants, applicants waiting 7+ days,
               typical reply, profiles opened, last active and status; plus "Needs you" alerts:
               applicants waiting, courses or fee changes to check, plans requested, plans 90% used,
               no sign in for 14 days
    create     a university (linked to the course catalogue) and an invitation for its owner
    detail     team, invitations, plans, courses to check (side by side with the catalogue)
    plan       start a plan once the bank transfer arrives (payments stay manual)
    review     approve a course (linking it to a catalogue course; the catalogue's yearly
               price becomes tuition plus other fees) or send it back with a note
    status     pause, resume or archive a university
    remind     email the university's team about applicants waiting
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { recordCourseChange } from '../automation/courseChanges';
import { fail, ok } from '../communityRules';
import { createUniversityInvite, resendUniversityInvite } from '../inviteService';
import { sendNotice, siteUrl } from '../rolesMail';
import { ensureUniversityTables } from './universityTables';
import {
  DAY,
  LIVE_REASON_TEXT,
  PLANS,
  PLAN_DAYS,
  REPLY_DAYS,
  UNI_ROLE_LABEL,
  cleanEmail,
  currentPlan,
  isEmail,
  isPlanKey,
  listOf,
  liveState,
  text,
  typicalReplyDays,
  waitingSince,
} from './core';

type Actor = { id: string; role: string; firstname?: string | null };

async function lastActive(universityId: string) {
  const staff = await db.uniStaff.findMany({ where: { universityId }, select: { userId: true } });
  if (!staff.length) return null;
  const seen = await db.userLastSeen.findMany({ where: { userId: { in: staff.map((s) => s.userId) } } }).catch(() => []);
  return seen.reduce<Date | null>((a, s) => (!a || s.at > a ? s.at : a), null);
}

export async function adminUniversitiesService() {
  await ensureUniversityTables();
  const unis = await db.partnerUniversity.findMany({ where: { status: { not: 'ARCHIVED' } }, orderBy: { createdAt: 'asc' } });
  const rows = [];
  const alerts: { kind: string; universityId: string; text: string; action: string }[] = [];
  for (const u of unis) {
    const [state, applicants, waiting, reply, views, active, toCheck, requested, staffCount] = await Promise.all([
      liveState(u),
      db.uniApplication.count({ where: { universityId: u.id, status: { not: 'WITHDRAWN' } } }),
      waitingSince(u.id, REPLY_DAYS),
      typicalReplyDays(u.id),
      db.uniProfileView.count({ where: { universityId: u.id } }),
      lastActive(u.id),
      db.uniCourse.count({ where: { universityId: u.id, OR: [{ status: 'IN_REVIEW' }, { pending: true }] } }),
      db.uniPlan.findFirst({ where: { universityId: u.id, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } }),
      db.uniStaff.count({ where: { universityId: u.id } }),
    ]);
    const plan = state.plan;
    const health = u.status === 'PAUSED' || state.reason === 'slow-replies' || waiting > 0 ? 'attention' : state.live ? 'live' : 'setup';
    rows.push({
      id: u.id,
      name: u.name,
      state: u.state,
      plan: plan ? PLANS[plan.plan as keyof typeof PLANS]?.label || plan.plan : null,
      used: plan?.used ?? 0,
      quota: plan?.quota ?? 0,
      applicants,
      waiting,
      replyDays: reply,
      profilesOpened: views,
      lastActive: active,
      status: u.status,
      live: state.live,
      liveReason: state.reasonText,
      health,
      team: staffCount,
    });
    if (waiting > 0) {
      const oldest = await db.uniApplication.findFirst({ where: { universityId: u.id, status: 'NEW' }, orderBy: { createdAt: 'asc' } });
      const days = oldest ? Math.floor((Date.now() - oldest.createdAt.getTime()) / DAY) : REPLY_DAYS;
      alerts.push({ kind: 'waiting', universityId: u.id, text: `${u.name} has ${waiting} ${waiting === 1 ? 'applicant' : 'applicants'} waiting more than ${REPLY_DAYS} days${state.reason === 'slow-replies' ? '. Listing paused.' : `. Listing pauses in ${Math.max(0, 9 - days)} days.`}`, action: 'remind' });
    }
    if (toCheck > 0) alerts.push({ kind: 'review', universityId: u.id, text: `${u.name} has ${toCheck} ${toCheck === 1 ? 'course or fee change' : 'courses or fee changes'} to check.`, action: 'open' });
    if (requested) alerts.push({ kind: 'plan', universityId: u.id, text: `${u.name} asked for the ${PLANS[requested.plan as keyof typeof PLANS]?.label || requested.plan} plan (₦${requested.priceNaira.toLocaleString('en-NG')}). Start it when payment arrives.`, action: 'open' });
    if (plan && plan.quota > 0 && plan.used / plan.quota >= 0.9) alerts.push({ kind: 'usage', universityId: u.id, text: `${u.name} has used ${plan.used} of ${plan.quota} recommendations.`, action: 'open' });
    if (staffCount > 0 && (!active || active.getTime() < Date.now() - 14 * DAY)) alerts.push({ kind: 'quiet', universityId: u.id, text: `Nobody from ${u.name} has signed in for 14 days or more.`, action: 'remind' });
  }
  return ok({ rows, alerts });
}

export async function adminCreateUniversityService(actor: Actor, body: Record<string, unknown>) {
  await ensureUniversityTables();
  const name = text(body?.name, 120);
  if (name.length < 3) return fail(400, 'Enter the university name.', { fields: { name: 'Enter the university name.' } });
  const email = cleanEmail(body?.ownerEmail);
  if (!isEmail(email)) return fail(400, "Enter the owner's email address.", { fields: { ownerEmail: "Enter the owner's email address." } });
  const schoolId = typeof body?.schoolId === 'string' && body.schoolId ? body.schoolId : null;
  if (schoolId) {
    const school = await db.school.findUnique({ where: { id: schoolId }, select: { id: true } });
    if (!school) return fail(400, 'Pick the university from the course catalogue.', { fields: { schoolId: 'Pick the university from the course catalogue.' } });
    const taken = await db.partnerUniversity.findUnique({ where: { schoolId } });
    if (taken) return fail(409, `${taken.name} is already a partner.`);
  }
  if (await db.partnerUniversity.findUnique({ where: { name } })) return fail(409, 'A partner university with this name already exists.', { fields: { name: 'A partner university with this name already exists.' } });
  const uni = await db.partnerUniversity.create({
    data: { id: crypto.randomUUID(), name, schoolId, state: text(body?.state, 60) || null, contactEmail: email, createdById: actor.id },
  });
  const invite = await createUniversityInvite(actor as any, email, { id: uni.id, name: uni.name }, 'OWNER');
  if (!invite.ok) {
    await db.partnerUniversity.delete({ where: { id: uni.id } }).catch(() => undefined);
    return invite;
  }
  return ok({ id: uni.id, name: uni.name, invite: (invite as any).data }, `${uni.name} added. Invitation sent to ${email}.`, 201);
}

/** Catalogue universities to link a partner to (name search). */
export async function adminCatalogueSchoolsService(query: Record<string, unknown>) {
  await ensureUniversityTables();
  const q = text(query?.q, 80);
  const where = q ? { name: { contains: q, mode: 'insensitive' as const } } : {};
  const [rows, total, taken] = await Promise.all([
    db.school.findMany({ where, select: { id: true, name: true, region: true, schoolType: true }, orderBy: { name: 'asc' }, take: 50 }),
    db.school.count({ where }),
    db.partnerUniversity.findMany({ where: { schoolId: { not: null } }, select: { schoolId: true } }),
  ]);
  const partner = new Set(taken.map((t) => t.schoolId));
  return ok({ rows: rows.map((r) => ({ ...r, partner: partner.has(r.id) })), total });
}

export async function adminUniversityDetailService(id: string) {
  await ensureUniversityTables();
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  if (!u) return fail(404, 'University not found.');
  const [state, staff, invites, plans, courses] = await Promise.all([
    liveState(u),
    db.uniStaff.findMany({ where: { universityId: id } }),
    db.roleInvite.findMany({ where: { universityId: id, acceptedAt: null, revokedAt: null }, orderBy: { createdAt: 'desc' } }),
    db.uniPlan.findMany({ where: { universityId: id }, orderBy: { createdAt: 'desc' } }),
    db.uniCourse.findMany({ where: { universityId: id }, orderBy: { createdAt: 'asc' } }),
  ]);
  const users = await db.user.findMany({ where: { id: { in: staff.map((s) => s.userId) } }, select: { id: true, firstname: true, lastname: true, email: true } });
  const linked = await db.course.findMany({
    where: { id: { in: courses.map((c) => c.courseId).filter((x): x is string => !!x) } },
    select: { id: true, title: true, price: true, acceptanceFee: true, currency: true },
  });
  const usedOf = async (planId: string) => db.uniRecommendation.count({ where: { planId } });
  return ok({
    university: { id: u.id, name: u.name, state: u.state, schoolId: u.schoolId, status: u.status, pausedReason: u.pausedReason, agreementAt: u.agreementAt, contactEmail: u.contactEmail },
    live: { live: state.live, reasonText: state.reasonText },
    team: staff.map((s) => {
      const x = users.find((y) => y.id === s.userId);
      return { userId: s.userId, name: x ? `${x.firstname} ${x.lastname}`.trim() : '', email: x?.email || '', role: UNI_ROLE_LABEL[s.role] || s.role };
    }),
    invites: invites.map((i) => ({ id: i.id, email: i.email, role: UNI_ROLE_LABEL[i.uniRole || 'OFFICER'], expired: i.expiresAt.getTime() <= Date.now() })),
    plans: await Promise.all(plans.map(async (p) => ({ id: p.id, label: PLANS[p.plan as keyof typeof PLANS]?.label || p.plan, plan: p.plan, quota: p.quota, used: await usedOf(p.id), priceNaira: p.priceNaira, status: p.status, startsAt: p.startsAt, endsAt: p.endsAt, reference: p.reference, createdAt: p.createdAt }))),
    courses: courses.map((c) => {
      const cat = linked.find((l) => l.id === c.courseId);
      return {
        id: c.id,
        title: c.title,
        faculty: c.faculty,
        status: c.status,
        pending: c.pending,
        reviewNote: c.reviewNote,
        submittedAt: c.submittedAt,
        proposed: { cutOff: c.cutOff, jambSubjects: listOf(c.jambSubjects), olevelSubjects: listOf(c.olevelSubjects), tuition: c.tuition, otherFees: c.otherFees, hostel: c.hostel, lengthYears: c.lengthYears, closesOn: c.closesOn },
        catalogue: cat ? { id: cat.id, title: cat.title, price: cat.currency === 'NGN' ? cat.price : null, acceptanceFee: cat.acceptanceFee } : null,
      };
    }),
  });
}

/** Catalogue courses of the university's catalogue school, to link a partner course to. */
export async function adminCatalogueCoursesService(id: string, query: Record<string, unknown>) {
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  if (!u) return fail(404, 'University not found.');
  if (!u.schoolId) return ok({ rows: [], note: 'Link this university to the course catalogue first.' });
  const q = text(query?.q, 80);
  const rows = await db.course.findMany({
    where: { schoolId: u.schoolId, ...(q ? { title: { contains: q, mode: 'insensitive' as const } } : {}) },
    select: { id: true, title: true, price: true, currency: true },
    orderBy: { title: 'asc' },
    take: 30,
  });
  return ok({ rows });
}

export async function adminStartPlanService(actor: Actor, id: string, body: Record<string, unknown>) {
  await ensureUniversityTables();
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  if (!u) return fail(404, 'University not found.');
  const reference = text(body?.reference, 80);
  if (!reference) return fail(400, 'Enter the bank transfer reference.', { fields: { reference: 'Enter the bank transfer reference.' } });
  const days = Math.min(365, Math.max(7, Math.round(Number(body?.days) || PLAN_DAYS)));
  const startsAt = typeof body?.startsOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.startsOn) ? new Date(`${body.startsOn}T00:00:00+01:00`) : new Date();
  const endsAt = new Date(startsAt.getTime() + days * DAY);
  let plan = typeof body?.planId === 'string' ? await db.uniPlan.findUnique({ where: { id: body.planId } }) : null;
  if (plan && (plan.universityId !== id || plan.status !== 'REQUESTED')) return fail(409, 'That plan request is no longer open.');
  if (!plan) {
    if (!isPlanKey(body?.plan)) return fail(400, 'Pick a plan.');
    const p = PLANS[body.plan];
    plan = await db.uniPlan.create({ data: { id: crypto.randomUUID(), universityId: id, plan: body.plan, quota: p.quota, priceNaira: p.price, courseLimit: p.courseLimit, status: 'REQUESTED' } });
  }
  // One plan at a time: the new one replaces any that is running.
  await db.uniPlan.updateMany({ where: { universityId: id, status: 'ACTIVE' }, data: { status: 'ENDED', endsAt: startsAt } });
  await db.uniPlan.updateMany({ where: { universityId: id, status: 'REQUESTED', id: { not: plan.id } }, data: { status: 'CANCELLED' } });
  const started = await db.uniPlan.update({ where: { id: plan.id }, data: { status: 'ACTIVE', startsAt, endsAt, reference, activatedById: actor.id } });
  return ok({ id: started.id, startsAt, endsAt }, `${PLANS[started.plan as keyof typeof PLANS]?.label || started.plan} plan started for ${u.name}.`);
}

export async function adminReviewCourseService(actor: Actor, id: string, courseId: string, body: Record<string, unknown>) {
  await ensureUniversityTables();
  const c = await db.uniCourse.findUnique({ where: { id: courseId } });
  if (!c || c.universityId !== id) return fail(404, 'Course not found.');
  if (c.status !== 'IN_REVIEW' && !c.pending) return fail(409, 'Nothing to check on this course.');
  const decision = String(body?.decision || '');
  const note = text(body?.note, 500);
  if (decision === 'reject') {
    if (!note) return fail(400, 'Say what needs to change, so the university can fix it.', { fields: { note: 'Say what needs to change.' } });
    const row = await db.uniCourse.update({
      where: { id: courseId },
      data: c.status === 'IN_REVIEW' ? { status: 'REJECTED', reviewNote: note, reviewedAt: new Date(), reviewedById: actor.id } : { pending: false, reviewNote: note, reviewedAt: new Date(), reviewedById: actor.id },
    });
    return ok({ id: row.id, status: row.status }, 'Sent back to the university with your note.');
  }
  if (decision !== 'approve') return fail(400, 'Approve or send back.');
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  const catalogueId = typeof body?.catalogueCourseId === 'string' && body.catalogueCourseId ? body.catalogueCourseId : c.courseId;
  if (!catalogueId) return fail(400, 'Pick the catalogue course this is, so students are matched on its requirements.', { fields: { catalogueCourseId: 'Pick the catalogue course.' } });
  const cat = await db.course.findUnique({ where: { id: catalogueId }, select: { id: true, schoolId: true, price: true, currency: true } });
  if (!cat || (u?.schoolId && cat.schoolId !== u.schoolId)) return fail(400, "Pick a course from this university's catalogue entry.", { fields: { catalogueCourseId: "Pick a course from this university's catalogue entry." } });
  const clash = await db.uniCourse.findFirst({ where: { courseId: catalogueId, id: { not: courseId }, status: { in: ['LIVE', 'PAUSED', 'IN_REVIEW'] } } });
  if (clash) return fail(409, 'Another partner listing already uses that catalogue course.');
  // The fee the university gave becomes the catalogue's yearly price (tuition plus compulsory fees).
  const yearly = (c.tuition ?? 0) + (c.otherFees ?? 0);
  if (yearly > 0 && body?.updatePrice !== false) {
    await db.course.update({ where: { id: catalogueId }, data: { price: yearly, currency: 'NGN' } });
    if (Number(cat.price) !== yearly) await recordCourseChange(catalogueId, ['price'], 'admin', cat); // students who saved it hear the new fee
  }
  const row = await db.uniCourse.update({
    where: { id: courseId },
    data: { courseId: catalogueId, status: c.status === 'IN_REVIEW' ? 'LIVE' : c.status, pending: false, reviewNote: null, reviewedAt: new Date(), reviewedById: actor.id },
  });
  return ok({ id: row.id, status: row.status }, `${c.title} is approved${yearly > 0 && body?.updatePrice !== false ? ` and the catalogue price is now ₦${yearly.toLocaleString('en-NG')} a year` : ''}.`);
}

export async function adminUniversityStatusService(id: string, body: Record<string, unknown>) {
  await ensureUniversityTables();
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  if (!u) return fail(404, 'University not found.');
  const status = String(body?.status || '');
  if (!['ACTIVE', 'PAUSED', 'ARCHIVED'].includes(status)) return fail(400, 'Pick a status.');
  const reason = text(body?.reason, 200);
  if (status === 'PAUSED' && !reason) return fail(400, 'Say why, so the university knows.', { fields: { reason: 'Say why.' } });
  const row = await db.partnerUniversity.update({ where: { id }, data: { status, pausedReason: status === 'PAUSED' ? reason : null } });
  return ok({ id: row.id, status: row.status }, status === 'ACTIVE' ? `${u.name} is active again.` : status === 'PAUSED' ? `${u.name} is paused. Students no longer see its courses.` : `${u.name} is archived.`);
}

export async function adminRemindUniversityService(actor: Actor, id: string) {
  await ensureUniversityTables();
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  if (!u) return fail(404, 'University not found.');
  const waiting = await db.uniApplication.count({ where: { universityId: id, status: 'NEW' } });
  const staff = await db.uniStaff.findMany({ where: { universityId: id, role: { in: ['OWNER', 'OFFICER'] } } });
  const users = await db.user.findMany({ where: { id: { in: staff.map((s) => s.userId) } }, select: { email: true, firstname: true } });
  if (!users.length) return fail(409, 'This university has no owner or admissions officer yet.');
  let sent = 0;
  for (const x of users) {
    const okSent = await sendNotice({
      to: x.email,
      subject: waiting ? `${waiting} ${waiting === 1 ? 'student is' : 'students are'} waiting for your reply` : 'Your AlignTraits university portal',
      name: x.firstname || 'there',
      label: 'Reminder',
      headline: waiting ? 'Students are waiting for your reply' : 'A reminder from AlignTraits',
      lines: waiting
        ? [`${waiting} ${waiting === 1 ? 'student has' : 'students have'} applied to ${u.name} through Easy apply and ${waiting === 1 ? 'is' : 'are'} still marked New.`, `Please reply within ${REPLY_DAYS} days. Listings pause when an applicant waits more than 9 days.`]
        : [`${actor.firstname || 'The AlignTraits team'} is checking in about ${u.name}'s university portal.`],
      ctaUrl: `${siteUrl()}/university/applicants`,
      ctaLabel: 'Open the portal',
    });
    if (okSent) sent++;
  }
  return sent ? ok({ sent }, `Reminder sent to ${sent} ${sent === 1 ? 'person' : 'people'}.`) : fail(502, 'The email could not be sent. Please try again in a moment.');
}

export async function adminUniversityInviteService(actor: Actor, id: string, body: Record<string, unknown>) {
  const u = await db.partnerUniversity.findUnique({ where: { id } });
  if (!u) return fail(404, 'University not found.');
  const email = cleanEmail(body?.email);
  if (!isEmail(email)) return fail(400, 'Enter a valid email address.');
  const role = ['OWNER', 'OFFICER', 'VIEWER'].includes(String(body?.role)) ? String(body.role) : 'OWNER';
  return createUniversityInvite(actor as any, email, { id: u.id, name: u.name }, role);
}

export async function adminResendUniversityInviteService(actor: Actor, id: string, inviteId: string) {
  return resendUniversityInvite(actor as any, inviteId, id);
}

export { LIVE_REASON_TEXT, currentPlan };
