/*
  The student dashboard: your path, a shortlist with one course per admission
  tier, your top matches, the applications you track, what is coming up, and
  a link to share a plain-words report with your parents.
*/
import { parentCourseMatches, savedCoursesFor } from './admission/courseMatchService';
import { initializeParentUnlock } from './monthlyPaymentService';
import { reportForUser } from './careerReport/careerReportService';
import jwt from 'jsonwebtoken';
import { db } from '../config/db';
import { ensureSettingsTables } from './settingsTables';
import { ensureRolesTables } from './rolesTables';
import { fail, ok } from './communityRules';
import { studentInsights, topByTier, Tier, TIERS, TIER_LABELS } from './studentInsights';
import { siteUrl } from './rolesMail';
import { studentReport } from './partnerSchoolService';
import { reportOpened } from './notifications/events';

type AnyUser = { id: string; role: string; firstname: string; lastname: string; email: string; payment_plan?: string | null; payment_plan_expires_at?: Date | null; region?: string | null };

const APPLICATION_STATUSES = ['planning', 'submitted', 'under_review', 'offer', 'not_offered'] as const;
const STATUS_LABELS: Record<string, string> = {
  planning: 'Planning',
  submitted: 'Submitted',
  under_review: 'Under review',
  offer: 'Offer received',
  not_offered: 'Not offered',
};

const courseSelect = {
  id: true,
  title: true,
  university: { select: { name: true, schoolType: true, region: true, country: true } },
} as const;

export async function studentHomeService(user: AnyUser) {
  await ensureRolesTables();
  const insights = await studentInsights(user.id);
  const top = topByTier(insights.matches);
  const now = new Date();

  const [shortlistRows, applicationRows, events, link, ambassador, settings] = await Promise.all([
    db.shortlistItem.findMany({ where: { userId: user.id } }),
    db.studentApplication.findMany({ where: { userId: user.id }, orderBy: { updatedAt: 'desc' }, take: 20 }),
    db.communityEvent.findMany({
      where: { status: 'SCHEDULED', OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }] },
      orderBy: { startsAt: 'asc' },
      take: 3,
    }),
    db.partnerSchoolStudent.findUnique({ where: { userId: user.id }, include: { school: { select: { id: true, name: true, active: true } } } }),
    db.ambassadorProfile.findUnique({ where: { userId: user.id } }),
    ensureSettingsTables()
      .then(() => db.studentSettings.findUnique({ where: { userId: user.id }, select: { guardianEmail: true, guardian2Email: true } }))
      .catch(() => null),
  ]);
  const courseIds = Array.from(new Set([...shortlistRows.map((r) => r.courseId), ...applicationRows.map((r) => r.courseId)]));
  const courses = courseIds.length ? await db.course.findMany({ where: { id: { in: courseIds } }, select: courseSelect }) : [];
  const courseOf = (id: string) => courses.find((c) => c.id === id);
  const matchOf = (id: string) => insights.matches.find((m) => m.courseId === id) || null;

  const shortlist = TIERS.map((tier) => {
    const row = shortlistRows.find((r) => r.tier === tier);
    const c = row ? courseOf(row.courseId) : null;
    return {
      tier,
      label: TIER_LABELS[tier],
      item: row && c ? { courseId: c.id, course: c.title, school: c.university.name } : null,
    };
  });

  const applications = applicationRows
    .map((a) => {
      const c = courseOf(a.courseId);
      if (!c) return null;
      const slot = shortlistRows.find((r) => r.courseId === a.courseId);
      // The tier label shows which saved match it is (17 December 2026).
      return { id: a.id, courseId: c.id, course: c.title, school: c.university.name, status: a.status, statusLabel: STATUS_LABELS[a.status] || a.status, updatedAt: a.updatedAt, tier: slot ? slot.tier : null, tierLabel: slot ? TIER_LABELS[slot.tier as Tier] : null };
    })
    .filter(Boolean);

  const plan = user.payment_plan && (!user.payment_plan_expires_at || user.payment_plan_expires_at.getTime() > Date.now()) ? user.payment_plan : null;
  const steps = [
    { key: 'survey', label: 'Survey', done: insights.surveyDone, to: '/questionaire' },
    { key: 'careers', label: 'Careers', done: insights.careers.length > 0, to: '/dashboard/career-pathway' },
    { key: 'results', label: 'Results', done: insights.resultsAdded, to: '/dashboard/settings/records' },
    // Matches is done when every tier that has an option is saved (one per tier).
    { key: 'matches', label: 'Matches', done: shortlistRows.length > 0 && shortlistRows.length >= TIERS.filter((t) => top[t]).length, to: '/dashboard/school' },
    { key: 'apply', label: 'Apply', done: applicationRows.some((a) => a.status !== 'planning'), to: '/dashboard#applications' },
    { key: 'offer', label: 'Offer', done: applicationRows.some((a) => a.status === 'offer'), to: '/dashboard#applications' },
  ];
  const current = steps.find((s) => !s.done)?.key ?? null;

  return ok({
    firstname: user.firstname,
    plan,
    utmeScore: insights.utmeScore,
    steps: steps.map((s) => ({ ...s, current: s.key === current })),
    stepsDone: steps.filter((s) => s.done).length,
    shortlist,
    matchesChecked: insights.matchesChecked,
    matchesCheckedAt: insights.matchesCheckedAt,
    top: TIERS.map((tier) => {
      const m = top[tier];
      return m ? { ...m, tierLabel: TIER_LABELS[tier], saved: shortlistRows.some((r) => r.courseId === m.courseId) } : { tier, tierLabel: TIER_LABELS[tier], empty: true };
    }),
    matchCount: insights.matches.length,
    applications,
    applicationStatuses: APPLICATION_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
    events: events.map((e) => ({ id: e.id, title: e.title, kind: e.kind, format: e.format, startsAt: e.startsAt, endsAt: e.endsAt })),
    school: link && !link.removedAt && link.school.active ? { id: link.school.id, name: link.school.name, needsNotice: !link.consentAt } : null,
    ambassador: !!ambassador?.active,
    // 20 Dec 2026: once results are added, ask for a parent or guardian email until one is saved.
    guardianPrompt: insights.resultsAdded && !settings?.guardianEmail && !settings?.guardian2Email,
  });
}

/* ----------------------------- Shortlist ----------------------------- */

export async function saveShortlistService(user: AnyUser, input: Record<string, unknown>) {
  await ensureRolesTables();
  const courseId = typeof input?.courseId === 'string' ? input.courseId : '';
  const { matches } = await studentInsights(user.id);
  const match = matches.find((m) => m.courseId === courseId);
  // Only courses from the student's own eligibility check, in the tier we worked out.
  if (!match || !match.tier) return fail(404, 'Check your eligibility for this course first, then save it.');
  const tier = match.tier as Tier;
  await db.$transaction([
    db.shortlistItem.deleteMany({ where: { userId: user.id, OR: [{ tier }, { courseId }] } }),
    db.shortlistItem.create({ data: { userId: user.id, courseId, tier } }),
  ]);
  return ok({ courseId, tier }, `Saved as your ${TIER_LABELS[tier].toLowerCase()}`, 201);
}

export async function removeShortlistService(user: AnyUser, courseId: string) {
  await ensureRolesTables();
  await db.shortlistItem.deleteMany({ where: { userId: user.id, courseId } });
  return ok({ courseId }, 'Removed from your shortlist');
}

/* ----------------------------- Applications ----------------------------- */

export async function saveApplicationService(user: AnyUser, input: Record<string, unknown>) {
  await ensureRolesTables();
  const courseId = typeof input?.courseId === 'string' ? input.courseId : '';
  const status = String(input?.status || 'planning');
  if (!(APPLICATION_STATUSES as readonly string[]).includes(status)) return fail(400, 'Pick a status for this application.');
  const course = courseId ? await db.course.findUnique({ where: { id: courseId }, select: courseSelect }) : null;
  if (!course) return fail(404, 'Course not found.');
  const count = await db.studentApplication.count({ where: { userId: user.id } });
  const existing = await db.studentApplication.findUnique({ where: { userId_courseId: { userId: user.id, courseId } } });
  if (!existing && count >= 20) return fail(400, 'You can track up to 20 applications.');
  const row = await db.studentApplication.upsert({
    where: { userId_courseId: { userId: user.id, courseId } },
    update: { status },
    create: { userId: user.id, courseId, status },
  });
  return ok(
    { id: row.id, courseId, course: course.title, school: course.university.name, status, statusLabel: STATUS_LABELS[status] },
    existing ? 'Application updated' : 'Added to your applications',
    existing ? 200 : 201
  );
}

export async function removeApplicationService(user: AnyUser, id: string) {
  await ensureRolesTables();
  await db.studentApplication.deleteMany({ where: { id, userId: user.id } });
  return ok({ id }, 'Application removed');
}

/* ----------------------------- Parent report ----------------------------- */

const REPORT_DAYS = 30;
const secret = () => process.env.JWT_SECRET as string;

/** A private link a student sends to their parents. It works for 30 days. */
export async function parentLinkService(user: AnyUser) {
  const token = jwt.sign({ sub: user.id, purpose: 'parent_report' }, secret(), { expiresIn: `${REPORT_DAYS}d` });
  const link = `${siteUrl()}/report/${token}`;
  return ok({
    link,
    days: REPORT_DAYS,
    whatsappText: `Hi, this is my AlignTraits report. It explains the courses I fit, my admission chances and what each one costs, in plain words: ${link}`,
  });
}

/*
  "Preview the report" in the app opens the link in the phone's browser, where nobody is signed in. The
  app says so first, so the student's own look does not count as the family opening it (25 Dec 2026).
*/
const previews = new Map<string, number>(); // account and link, until when
export async function parentPreviewService(user: AnyUser, body: Record<string, unknown>) {
  const token = String(body?.link || '').split('/').pop() || '';
  try {
    const p = jwt.verify(token.slice(0, 800), secret()) as { sub?: string; purpose?: string; iat?: number };
    if (p.purpose === 'parent_report' && p.sub === user.id) previews.set(`${user.id}:${p.iat}`, Date.now() + 3 * 60 * 1000);
    if (previews.size > 5000) previews.clear();
  } catch {
    // An old link: nothing to note.
  }
  return ok(null);
}

/** When a paid plan ends within 14 days it can be extended early: the new time is added (23 Dec 2026). */
const canExtend = (u: { payment_plan?: string | null; payment_plan_expires_at?: Date | null } | null) =>
  !!u && (u.payment_plan === 'QUARTERLY' || u.payment_plan === 'YEARLY') && !!u.payment_plan_expires_at && u.payment_plan_expires_at.getTime() - Date.now() < 14 * 24 * 3600 * 1000;

/** Builds the report a parent sees, or a counsellor prints. */
export async function buildReport(userId: string) {
  const [user, link, personality, admission] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { id: true, firstname: true, lastname: true, region: true, payment_plan: true, payment_plan_expires_at: true } }),
    db.partnerSchoolStudent.findUnique({ where: { userId }, include: { school: { select: { name: true } } } }),
    reportForUser(userId).catch(() => null),
    // The three saved courses, or why they can't be shown yet (see savedCoursesFor).
    savedCoursesFor(userId).catch(() => null),
  ]);
  if (!user) return null;
  const report = await studentReport(userId);
  let reviewedBy: string | null = null;
  if (link?.reportApprovedById && !link.removedAt) {
    const by = await db.user.findUnique({ where: { id: link.reportApprovedById }, select: { firstname: true, lastname: true } });
    reviewedBy = by ? `${by.firstname} ${by.lastname}`.trim() : null;
  }
  return {
    student: { name: `${user.firstname} ${user.lastname}`.trim(), firstname: user.firstname, region: user.region },
    school: link && !link.removedAt ? { name: link.school.name, classLevel: link.classLevel } : null,
    review: link?.reportApprovedAt && !link.removedAt ? { approvedAt: link.reportApprovedAt, by: reviewedBy } : null,
    generatedAt: new Date(),
    // The personality report from the new career survey (null if they only took the old one).
    personality,
    // Whether course matches are unlocked; the parent link offers "Unlock for <name>" when not.
    planEndsAt: canExtend(user) ? user.payment_plan_expires_at : null,
    subscribed: !!(user.payment_plan && user.payment_plan_expires_at && user.payment_plan_expires_at.getTime() > Date.now()),
    admission,
    ...report,
  };
}

export async function publicParentReportService(token: unknown, viewer?: { id: string; role: string }) {
  if (typeof token !== 'string' || token.length > 800) return fail(404, 'This report link is not valid.');
  try {
    const payload = jwt.verify(token, secret()) as { sub?: string; purpose?: string; iat?: number };
    if (payload.purpose !== 'parent_report' || !payload.sub) return fail(404, 'This report link is not valid.');
    await ensureRolesTables();
    const report = await buildReport(payload.sub);
    if (!report) return fail(404, 'This report is no longer available.');
    // The bell in the app. Not when the student looks at their own link, and not for our team.
    const own = (previews.get(`${payload.sub}:${payload.iat}`) || 0) > Date.now();
    if (!own && (!viewer || (viewer.id !== payload.sub && viewer.role === 'USER'))) reportOpened(payload.sub, payload.iat || 0);
    return ok(report);
  } catch {
    return fail(404, 'This report link has expired. Ask for a new one.', { code: 'EXPIRED' });
  }
}

/** The student id inside a parent link, or null when the link is not valid or has expired. */
function parentLinkUser(token: unknown): string | null {
  if (typeof token !== 'string' || token.length > 800) return null;
  try {
    const payload = jwt.verify(token, secret()) as { sub?: string; purpose?: string };
    return payload.purpose === 'parent_report' && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

/** Course matches on the parent link, read only. Locked (counts only) until the student is subscribed. */
export async function parentCoursesService(token: unknown, career: unknown) {
  const userId = parentLinkUser(token);
  if (!userId) return fail(404, 'This report link has expired. Ask for a new one.', { code: 'EXPIRED' });
  return parentCourseMatches(userId, career);
}

/** "Unlock for <name>": starts a Paystack payment for the student's Local plan, billed to the parent. */
export async function parentUnlockService(token: unknown, input: Record<string, unknown>) {
  const userId = parentLinkUser(token);
  if (!userId) return fail(404, 'This report link has expired. Ask for a new one.', { code: 'EXPIRED' });
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase().slice(0, 200) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'Enter your email address for the receipt.');
  const u = await db.user.findUnique({ where: { id: userId }, select: { payment_plan: true, payment_plan_expires_at: true } });
  if (u?.payment_plan && u.payment_plan_expires_at && u.payment_plan_expires_at.getTime() > Date.now() && !(input?.extend === true && canExtend(u))) {
    return fail(409, 'These course matches are already unlocked.', { code: 'ALREADY_UNLOCKED' });
  }
  // Come back to the same career's courses, so the parent sees them unlock.
  const career = typeof input?.career === 'string' && /^[A-Za-z][A-Za-z /-]{0,39}$/.test(input.career) ? input.career : '';
  const back = `${siteUrl()}/report/${encodeURIComponent(token as string)}?unlocked=1${input?.extend === true ? '&extend=1' : ''}${career ? `&career=${encodeURIComponent(career)}` : ''}`;
  // 3 months (default) or a full year, chosen on the unlock card (20 Dec 2026).
  const plan = input?.plan === 'YEARLY' ? 'YEARLY' : 'QUARTERLY';
  const r = await initializeParentUnlock(userId, email, back, plan);
  return r.ok ? ok(r.data, r.message) : fail(r.status || 500, r.message);
}
