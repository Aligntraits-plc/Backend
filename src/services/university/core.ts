/*
  University partners: the rules shared by the student side, the university portal and the
  AlignTraits admin pages (built 5 December 2026, from the University partners designs).

  Decisions (Tosin, 5 December 2026):
    - Universities see the email, state and date of every student their course was shown to.
    - Easy apply needs the student's own consent only (no parent step).
    - Partner courses show to subscribed students only (course matches are paid).
    - The full career report goes with an application only when the student ticks it.

  When a university is "live" (its courses can be shown):
    status ACTIVE, data agreement accepted, an active plan with recommendations left,
    and no applicant waiting more than PAUSE_DAYS for a first reply.
  A qualified recommendation is a subscribed student who meets the course's subjects,
  O'level and score band (the normal match), fits their budget when they set one, and whose
  screen showed the card. It counts once per student, per course, per plan.
*/
import { db } from '../../config/db';
import { ensureUniversityTables } from './universityTables';

export const PLANS = {
  PILOT: { label: 'Pilot', quota: 100, price: 50000, courseLimit: 3 as number | null },
  GROWTH: { label: 'Growth', quota: 500, price: 200000, courseLimit: 10 as number | null },
  PARTNER: { label: 'Partner', quota: 1500, price: 525000, courseLimit: null as number | null },
} as const;
export type PlanKey = keyof typeof PLANS;
export const isPlanKey = (v: unknown): v is PlanKey => typeof v === 'string' && v in PLANS;

export const REPLY_DAYS = 7; // universities are asked to reply within this
export const PAUSE_DAYS = 9; // a NEW applicant waiting longer than this pauses the listing
export const PLAN_DAYS = 90; // default plan length
export const UNI_ROLES = ['OWNER', 'OFFICER', 'VIEWER'] as const;
export type UniRole = (typeof UNI_ROLES)[number];
export const UNI_ROLE_LABEL: Record<string, string> = { OWNER: 'Owner', OFFICER: 'Admissions officer', VIEWER: 'Viewer' };

export const APP_STATUSES = ['NEW', 'CONTACTED', 'OFFERED', 'NOT_SUITABLE', 'WITHDRAWN'] as const;
export const APP_STATUS_LABEL: Record<string, string> = {
  NEW: 'New',
  CONTACTED: 'Contacted',
  OFFERED: 'Offered',
  NOT_SUITABLE: 'Not suitable',
  WITHDRAWN: 'Withdrawn by student',
};

export const DAY = 24 * 60 * 60 * 1000;
export const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const cleanEmail = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
export const isEmail = (v: string) => v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
export const listOf = (raw: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
export const money = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(String(v).replace(/[^\d.]/g, '')));
  return Number.isFinite(n) && n >= 0 && n <= 100_000_000 ? n : null;
};

type Uni = { id: string; status: string; agreementAt: Date | null };

/** The plan a university is running now (ACTIVE, started, not ended), with how much of it is used. */
export async function currentPlan(universityId: string) {
  await ensureUniversityTables();
  const now = new Date();
  const plan = await db.uniPlan.findFirst({
    where: { universityId, status: 'ACTIVE', startsAt: { lte: now }, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
    orderBy: { startsAt: 'desc' },
  });
  if (!plan) return null;
  const used = await db.uniRecommendation.count({ where: { planId: plan.id } });
  return { ...plan, used, left: Math.max(0, plan.quota - used) };
}

/** Applicants still marked New after `days` days. */
export const waitingSince = (universityId: string, days: number) =>
  db.uniApplication.count({ where: { universityId, status: 'NEW', createdAt: { lt: new Date(Date.now() - days * DAY) } } });

export type LiveReason = 'archived' | 'paused' | 'agreement' | 'no-plan' | 'plan-used' | 'slow-replies' | null;
export const LIVE_REASON_TEXT: Record<string, string> = {
  archived: 'Archived by AlignTraits',
  paused: 'Paused by AlignTraits',
  agreement: 'Waiting for the data agreement',
  'no-plan': 'No active plan',
  'plan-used': 'Plan used up',
  'slow-replies': `Paused: applicants waiting more than ${PAUSE_DAYS} days`,
};

/** Whether a university's courses can be shown to students now, and if not, why. */
export async function liveState(uni: Uni) {
  const plan = await currentPlan(uni.id);
  let reason: LiveReason = null;
  if (uni.status === 'ARCHIVED') reason = 'archived';
  else if (uni.status === 'PAUSED') reason = 'paused';
  else if (!uni.agreementAt) reason = 'agreement';
  else if (!plan) reason = 'no-plan';
  else if (plan.left <= 0) reason = 'plan-used';
  else if ((await waitingSince(uni.id, PAUSE_DAYS)) > 0) reason = 'slow-replies';
  return { live: reason === null, reason, reasonText: reason ? LIVE_REASON_TEXT[reason] : null, plan };
}

/** Typical (median) days from applying to the university's first reply, over the last 90 days. */
export async function typicalReplyDays(universityId: string): Promise<number | null> {
  const rows = await db.uniApplication.findMany({
    where: { universityId, contactedAt: { not: null }, createdAt: { gte: new Date(Date.now() - 90 * DAY) } },
    select: { createdAt: true, contactedAt: true },
  });
  if (!rows.length) return null;
  const days = rows.map((r) => (r.contactedAt!.getTime() - r.createdAt.getTime()) / DAY).sort((a, b) => a - b);
  const mid = Math.floor(days.length / 2);
  const median = days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2;
  return Math.round(median * 10) / 10;
}

/**
 * Live partner courses by catalogue course id: only LIVE (or LIVE with changes pending)
 * courses of live universities. Used by the course matches.
 */
export async function livePartnerCourses(courseIds?: string[]) {
  await ensureUniversityTables();
  const out = new Map<string, { uniCourseId: string; universityId: string; university: string; planId: string }>();
  if (courseIds && !courseIds.length) return out;
  // Without a list, every live partner course (Explore courses looks at all 10,000 at once).
  const rows = await db.uniCourse.findMany({ where: { ...(courseIds ? { courseId: { in: courseIds } } : {}), status: 'LIVE' } });
  if (!rows.length) return out;
  const unis = await db.partnerUniversity.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.universityId))] } } });
  const state = new Map<string, Awaited<ReturnType<typeof liveState>>>();
  for (const u of unis) state.set(u.id, await liveState(u));
  for (const r of rows) {
    const u = unis.find((x) => x.id === r.universityId);
    const s = state.get(r.universityId);
    if (!u || !s?.live || !s.plan || !r.courseId) continue;
    out.set(r.courseId, { uniCourseId: r.id, universityId: u.id, university: u.name, planId: s.plan.id });
  }
  return out;
}

/** Student facing words for an application's status. */
export function studentStatus(a: { status: string; firstOpenedAt: Date | null }) {
  if (a.status === 'NEW') return a.firstOpenedAt ? 'Opened by the university' : 'Sent';
  if (a.status === 'CONTACTED') return 'The university contacted you';
  if (a.status === 'OFFERED') return 'Offered a place';
  if (a.status === 'NOT_SUITABLE') return 'Closed by the university';
  return 'Withdrawn';
}
