import crypto from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../config/db';
import { isPanelStaff, roleLabel } from './roles';
import { ok } from './communityRules';

/*
  Team activity (22 Dec 2026).

  Everything staff do in the admin panel, for super admins: who did what, when, in which
  area. One row per action in "team_activity". Rows can't be edited or deleted (a database
  trigger refuses it) and are kept for 12 months, then removed by the daily clean up.

  How rows get written:
  - activityMiddleware wraps every POST, PUT, PATCH and DELETE. When the request ends with
    success and the person is admin panel staff, it writes one row.
  - A service that knows more (a course edit with the old and new tuition, a deletion with
    its reason) calls noteActivity() during the request; those notes are written instead.
  - Otherwise the RULES table below turns the address into a sentence ("deleted the course
    Nursing Science, Lakeside University"). Unknown admin addresses get a plain sentence.
  - Sign in to the admin panel is written by the rule for /auth/admin/login.
  Nothing is written for students, counsellors or university staff.
*/

export const AREAS = ['Students', 'Courses', 'Review queue', 'Community', 'Team', 'Automate', 'Sign in', 'Partners', 'Content', 'Website', 'Requests', 'Finance'] as const;
export type Area = (typeof AREAS)[number];
const KEEP_DAYS = 365;

type Summary = string | (() => Promise<string>);
export type ActivityNote = { area: Area; summary: Summary; link?: string | null; targetType?: string; targetId?: string; meta?: Record<string, unknown> };
type Ctx = { notes: ActivityNote[]; skip: boolean; body?: any; before?: any; actor?: { id: string; firstname?: string | null; lastname?: string | null; role: string } };
const als = new AsyncLocalStorage<Ctx>();

/** Adds a sentence for the current request. Written only if the request succeeds. */
export function noteActivity(note: ActivityNote) {
  const c = als.getStore();
  if (c) c.notes.push(note);
}
/** The current request should not be logged (for example, marking requests as seen). */
export function skipActivity() {
  const c = als.getStore();
  if (c) c.skip = true;
}
/** For requests without a signed in person on req.user (admin sign in). */
export function setActivityActor(actor: Ctx['actor']) {
  const c = als.getStore();
  if (c) c.actor = actor;
}

/* ----------------------------- table ----------------------------- */

let ready: Promise<void> | null = null;
export function ensureActivityTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "team_activity" (
        "id" TEXT NOT NULL,
        "actorId" TEXT NOT NULL,
        "actorName" TEXT NOT NULL,
        "actorRole" TEXT NOT NULL,
        "area" TEXT NOT NULL,
        "summary" TEXT NOT NULL,
        "link" TEXT,
        "targetType" TEXT,
        "targetId" TEXT,
        "meta" JSONB,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "team_activity_pkey" PRIMARY KEY ("id")
      )`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "team_activity_created" ON "team_activity" ("createdAt")`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "team_activity_actor" ON "team_activity" ("actorId", "createdAt")`);
      // Entries can't be changed, and can be removed only after 12 months.
      await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION team_activity_guard() RETURNS trigger AS $fn$
        BEGIN
          IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'Team activity entries cannot be changed'; END IF;
          IF OLD."createdAt" > NOW() - INTERVAL '${KEEP_DAYS} days' THEN RAISE EXCEPTION 'Team activity entries are kept for 12 months'; END IF;
          RETURN OLD;
        END $fn$ LANGUAGE plpgsql`);
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "team_activity_guard" ON "team_activity"`);
      await db.$executeRawUnsafe(`CREATE TRIGGER "team_activity_guard" BEFORE UPDATE OR DELETE ON "team_activity" FOR EACH ROW EXECUTE FUNCTION team_activity_guard()`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

const fullName = (u: { firstname?: string | null; lastname?: string | null } | null | undefined) =>
  [u?.firstname, u?.lastname].map((s) => (s || '').trim()).filter(Boolean).join(' ') || 'Someone';

/** Writes one entry now. Never throws: a failed log must not undo the action. */
export async function logActivity(actor: { id: string; firstname?: string | null; lastname?: string | null; role: string }, note: ActivityNote) {
  try {
    await ensureActivityTable();
    const summary = typeof note.summary === 'function' ? await note.summary() : note.summary;
    await db.$executeRawUnsafe(
      `INSERT INTO "team_activity" ("id", "actorId", "actorName", "actorRole", "area", "summary", "link", "targetType", "targetId", "meta")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      crypto.randomUUID(),
      actor.id,
      fullName(actor),
      actor.role,
      note.area,
      tidy(summary),
      note.link ?? null,
      note.targetType ?? null,
      note.targetId ?? null,
      note.meta ? JSON.stringify(note.meta) : null,
    );
  } catch (e) {
    console.error('[activity] could not write an entry', e);
  }
}

const tidy = (s: string) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

/** Removes entries older than 12 months. Run daily. */
export async function cleanOldActivity() {
  try {
    await ensureActivityTable();
    return await db.$executeRawUnsafe(`DELETE FROM "team_activity" WHERE "createdAt" < NOW() - INTERVAL '${KEEP_DAYS} days'`);
  } catch (e) {
    console.error('[activity] clean up failed', e);
    return 0;
  }
}

/* ----------------------------- names for sentences ----------------------------- */

export const naira = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? `₦${Math.round(n).toLocaleString('en-NG')}` : String(v ?? 'nothing');
};
const q = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : '');

export async function courseLabel(courseId: unknown): Promise<string> {
  if (typeof courseId !== 'string' || !courseId) return 'a course';
  try {
    const c = await db.course.findUnique({ where: { id: courseId }, select: { title: true, university: { select: { name: true } } } });
    return c ? `${c.title}${c.university?.name ? `, ${c.university.name}` : ''}` : 'a course';
  } catch {
    return 'a course';
  }
}
export async function schoolLabel(schoolId: unknown): Promise<string> {
  if (typeof schoolId !== 'string' || !schoolId) return 'a university';
  try {
    const s = await db.school.findUnique({ where: { id: schoolId }, select: { name: true } });
    return s?.name || 'a university';
  } catch {
    return 'a university';
  }
}
async function personLabel(userId: unknown): Promise<string> {
  if (typeof userId !== 'string' || !userId) return 'a student';
  try {
    const u = await db.user.findUnique({ where: { id: userId }, select: { firstname: true, lastname: true } });
    if (!u) return 'a student';
    const last = (u.lastname || '').trim();
    return `${(u.firstname || 'Student').trim()}${last ? ` ${last[0].toUpperCase()}.` : ''}`;
  } catch {
    return 'a student';
  }
}
async function rawOne(sql: string, ...args: unknown[]): Promise<any | null> {
  try {
    const rows = (await db.$queryRawUnsafe(sql, ...args)) as any[];
    return rows?.[0] ?? null;
  } catch {
    return null;
  }
}
const courseLink = async (courseId: unknown) => {
  if (typeof courseId !== 'string') return null;
  try {
    const c = await db.course.findUnique({ where: { id: courseId }, select: { schoolId: true } });
    return c ? `/admin/schools/${c.schoolId}/course-details/${courseId}` : null;
  } catch {
    return null;
  }
};

/** The sentence for a course edit, with the old and new values for tuition, acceptance fee and cut-off. */
export function noteCourseEdit(before: Record<string, any>, after: Record<string, any>) {
  const id = String(after?.id || before?.id || '');
  const money: [string, string][] = [['price', 'tuition'], ['acceptanceFee', 'acceptance fee']];
  const changes: string[] = [];
  for (const [k, label] of money) {
    if (after[k] !== undefined && String(before[k] ?? '') !== String(after[k] ?? '')) changes.push(`${label} from ${naira(before[k])} to ${naira(after[k])}`);
  }
  if (after.jambCutOffMark !== undefined && String(before.jambCutOffMark ?? '') !== String(after.jambCutOffMark ?? '')) {
    changes.push(`cut-off from ${before.jambCutOffMark ?? 'none'} to ${after.jambCutOffMark ?? 'none'}`);
  }
  noteActivity({
    area: 'Courses',
    targetType: 'course',
    targetId: id,
    link: before?.schoolId || after?.schoolId ? `/admin/schools/${after.schoolId || before.schoolId}/course-details/${id}` : null,
    summary: async () => {
      const name = await courseLabel(id);
      if (changes.length === 1) {
        const [label, rest] = changes[0].split(/ from (.*)/s);
        return `changed ${label} for ${name} from ${rest}`;
      }
      if (changes.length > 1) return `updated ${name}: ${changes.join(', ')}`;
      return `updated ${name}`;
    },
  });
}

/* ----------------------------- address rules ----------------------------- */

type RuleCtx = { req: Request; p: Record<string, string>; body: any; res: any; before: any };
type Rule = {
  m: string;
  path: string;
  area: Area;
  skip?: boolean;
  /** Runs before the request, for names that will be gone afterwards (a deleted course). */
  before?: (c: Omit<RuleCtx, 'res' | 'before'>) => Promise<any>;
  say: (c: RuleCtx) => string | Promise<string>;
  link?: (c: RuleCtx) => string | null | Promise<string | null>;
};

const onOff = (v: unknown) => (v ? 'on' : 'off');
const fileName = (req: Request) => (req as any).file?.originalname || (req as any).files?.[0]?.originalname || '';
const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const usd = (v: unknown) => `$${Number(v || 0).toFixed(2)}`;

async function featureLabel(key: string) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { FEATURES } = require('./automation/features');
    return (FEATURES as any[]).find((f) => f.key === key)?.label || key;
  } catch {
    return key;
  }
}
async function draftLabel(id: string) {
  const d = await rawOne(`SELECT "feature", "title" FROM "automation_drafts" WHERE "id" = $1`, id);
  if (!d) return 'a draft';
  return `the ${String(await featureLabel(d.feature)).toLowerCase()} draft "${String(d.title).slice(0, 100)}"`;
}
async function channelLabel(id: string) {
  const c = await rawOne(`SELECT "slug", "name" FROM "community_channels" WHERE "id" = $1`, id);
  return c ? `#${c.slug || c.name}` : 'a channel';
}
async function messageChannel(id: string) {
  const c = await rawOne(`SELECT ch."slug" FROM "community_messages" m JOIN "community_channels" ch ON ch."id" = m."channelId" WHERE m."id" = $1`, id);
  return c ? `#${c.slug}` : 'a channel';
}

const RULES: Rule[] = [
  // Sign in
  { m: 'POST', path: '/auth/admin/login', area: 'Sign in', say: ({ req }) => `signed in on ${deviceOf(req)}` },
  // Courses and universities
  { m: 'POST', path: '/school/add-school', area: 'Courses', say: ({ body, res }) => `added the university ${q(body?.name) || q(res?.data?.name) || ''}`.trim() },
  { m: 'POST', path: '/school/add-course', area: 'Courses', say: async ({ body }) => `added the course ${q(body?.title) || 'a course'} to ${await schoolLabel(body?.schoolId)}`, link: ({ body }) => (body?.schoolId ? `/admin/schools/${body.schoolId}/courses` : null) },
  { m: 'PATCH', path: '/school/course/:id', area: 'Courses', say: async ({ p }) => `updated ${await courseLabel(p.id)}`, link: ({ p }) => courseLink(p.id) },
  { m: 'DELETE', path: '/school/course/delete/:id', area: 'Courses', before: ({ p }) => courseLabel(p.id), say: ({ before }) => `deleted the course ${before}` },
  { m: 'PATCH', path: '/school/update/:id', area: 'Courses', say: async ({ p }) => `updated ${await schoolLabel(p.id)}`, link: ({ p }) => `/admin/schools/${p.id}/courses` },
  { m: 'DELETE', path: '/school/delete/:schoolId', area: 'Courses', before: ({ p }) => schoolLabel(p.schoolId), say: ({ before }) => `deleted the university ${before}` },
  { m: 'PATCH', path: '/admission-logic/course/:id', area: 'Courses', say: async ({ p }) => `updated admission requirements for ${await courseLabel(p.id)}`, link: ({ p }) => courseLink(p.id) },
  { m: 'PUT', path: '/admission-logic/bulk-update-admission-logic', area: 'Courses', say: () => 'updated admission requirements in bulk' },
  { m: 'POST', path: '/admission-data/upload', area: 'Courses', say: ({ req }) => `uploaded admission data${fileName(req) ? ` from ${fileName(req)}` : ''}`, link: () => '/admin/admission-data' },
  { m: 'POST', path: '/bulk/bulk-add-schools', area: 'Courses', say: ({ req, body }) => `added universities in bulk${fileName(req) ? ` from ${fileName(req)}` : count(body) ? ` (${count(body)})` : ''}`, link: () => '/admin/bulk-center' },
  { m: 'PUT', path: '/bulk/bulk-update-schools', area: 'Courses', say: () => 'updated universities in bulk', link: () => '/admin/bulk-center' },
  { m: 'DELETE', path: '/bulk/bulk-delete-schools', area: 'Courses', say: ({ body }) => `deleted ${count(body?.ids || body?.schoolIds) ? plural(count(body?.ids || body?.schoolIds), 'university', 'universities') : 'universities'} in bulk` },
  { m: 'POST', path: '/bulk/csv/bulk-add-courses', area: 'Courses', say: ({ req }) => `uploaded courses${fileName(req) ? ` from ${fileName(req)}` : ''}`, link: () => '/admin/bulk-center' },
  { m: 'PUT', path: '/bulk/bulk-update-courses', area: 'Courses', say: () => 'updated courses in bulk', link: () => '/admin/bulk-center' },
  { m: 'DELETE', path: '/bulk/bulk-delete-courses', area: 'Courses', say: ({ body }) => `deleted ${count(body?.ids || body?.courseIds) ? plural(count(body?.ids || body?.courseIds), 'course') : 'courses'} in bulk` },
  { m: 'DELETE', path: '/bulk/bulk-failures', area: 'Courses', say: () => 'cleared the bulk upload errors' },
  { m: 'POST', path: '/images/bulk-upload-course-images', area: 'Courses', say: () => 'uploaded course images' },
  { m: 'POST', path: '/images/bulk-upload-school-images', area: 'Courses', say: () => 'uploaded university images' },
  { m: 'POST', path: '/categories/course', area: 'Courses', say: ({ body }) => `added the course category ${q(body?.name) || ''}`.trim() },
  { m: 'PUT', path: '/categories/course/:categoryId', area: 'Courses', say: ({ body }) => `updated the course category ${q(body?.name) || ''}`.trim() },
  { m: 'POST', path: '/skill/create-skill', area: 'Content', say: ({ body }) => `added the skill ${q(body?.name) || ''}`.trim() },
  { m: 'DELETE', path: '/skill/delete/:id', area: 'Content', say: () => 'deleted a skill' },
  // Review queue and Automate
  { m: 'POST', path: '/admin/automation/drafts/:id/approve', area: 'Review queue', say: async ({ p }) => `approved ${await draftLabel(p.id)}`, link: () => '/admin/website?tab=review' },
  { m: 'POST', path: '/admin/automation/drafts/:id/reject', area: 'Review queue', say: async ({ p }) => `rejected ${await draftLabel(p.id)}`, link: () => '/admin/website?tab=review' },
  { m: 'POST', path: '/admin/automation/drafts/:id/undo', area: 'Review queue', say: async ({ p }) => `undid ${await draftLabel(p.id)}`, link: () => '/admin/website?tab=review' },
  { m: 'POST', path: '/admin/automation/run/:feature', area: 'Automate', say: async ({ p }) => `ran ${await featureLabel(p.feature)} now`, link: () => '/admin/website?tab=automate' },
  {
    m: 'PUT',
    path: '/admin/automation',
    area: 'Automate',
    before: async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { getSettings } = require('./automation/store');
        return await getSettings();
      } catch {
        return null;
      }
    },
    say: async ({ body, before }) => {
      const parts: string[] = [];
      if (body?.budgetUsd !== undefined) {
        const old = Number(before?.budgetUsd ?? 0);
        const now = Number(body.budgetUsd);
        parts.push(`${now > old ? 'raised' : now < old ? 'lowered' : 'kept'} the monthly budget ${now === old ? `at ${usd(now)}` : `from ${usd(old)} to ${usd(now)}`}`);
      }
      if (body?.creditAddedUsd !== undefined) parts.push(`noted ${usd(body.creditAddedUsd)} of credit added`);
      if (typeof body?.enabled === 'boolean') parts.push(`turned Automate ${onOff(body.enabled)}`);
      if (body?.features && typeof body.features === 'object') {
        for (const [k, v] of Object.entries(body.features as Record<string, any>)) {
          const label = await featureLabel(k);
          if (typeof v?.on === 'boolean') parts.push(`switched ${label} ${onOff(v.on)}`);
          if (typeof v?.auto === 'boolean') parts.push(`turned auto approve ${onOff(v.auto)} for ${label}`);
          if (v?.parts && typeof v.parts === 'object') {
            for (const [pk, pv] of Object.entries(v.parts)) parts.push(`switched the ${pk} part of ${label} ${onOff(pv)}`);
          }
        }
      }
      return parts.length ? parts.join(' and ') : 'changed Automate settings';
    },
    link: () => '/admin/website?tab=automate',
  },
  // Community
  { m: 'POST', path: '/community/admin/events', area: 'Community', say: ({ body }) => `added the event ${q(body?.title) || ''}`.trim(), link: () => '/admin/community' },
  { m: 'PATCH', path: '/community/admin/events/:id', area: 'Community', say: ({ body }) => `updated the event ${q(body?.title) || ''}`.trim(), link: () => '/admin/community' },
  { m: 'POST', path: '/community/admin/events/:id/cancel', area: 'Community', say: () => 'cancelled an event', link: () => '/admin/community' },
  { m: 'DELETE', path: '/community/admin/events/:id', area: 'Community', say: () => 'deleted an event', link: () => '/admin/community' },
  { m: 'PATCH', path: '/community/admin/channels/:id', area: 'Community', say: async ({ p }) => `updated ${await channelLabel(p.id)}`, link: () => '/admin/community' },
  { m: 'POST', path: '/community/admin/channels/:id/messages', area: 'Community', say: async ({ p }) => `posted in ${await channelLabel(p.id)}`, link: () => '/admin/community' },
  { m: 'POST', path: '/community/admin/messages/:id/pin', area: 'Community', say: async ({ p, body }) => `${body?.pinned === false ? 'unpinned' : 'pinned'} a message in ${await messageChannel(p.id)}`, link: () => '/admin/community' },
  { m: 'POST', path: '/community/admin/messages/:id/keep', area: 'Community', say: async ({ p }) => `kept a reported message in ${await messageChannel(p.id)}`, link: () => '/admin/community' },
  { m: 'DELETE', path: '/community/admin/messages/:id', area: 'Community', before: ({ p }) => messageChannel(p.id), say: ({ before }) => `deleted a message in ${before}`, link: () => '/admin/community' },
  {
    m: 'POST',
    path: '/community/admin/users/:userId/mute',
    area: 'Community',
    say: async ({ p, body }) => {
      const days = Number(body?.days ?? 0);
      const who = await personLabel(p.userId);
      return days > 0 ? `muted ${who} for ${plural(days, 'day')}` : `let ${who} post again`;
    },
    link: () => '/admin/community',
  },
  {
    m: 'POST',
    path: '/community/admin/inbox/:id',
    area: 'Community',
    say: async ({ p }) => {
      const t = await rawOne(`SELECT "userId" FROM "community_team_threads" WHERE "id" = $1`, p.id);
      return `replied to ${await personLabel(t?.userId ?? p.id)} in Team messages`;
    },
    link: () => '/admin/community',
  },
  { m: 'POST', path: '/community/admin/direct-reports/:id/close', area: 'Community', say: () => 'closed a reported private chat', link: () => '/admin/community' },
  // Partners
  { m: 'POST', path: '/school-codes', area: 'Partners', say: ({ body, res }) => `created a ${Number(body?.days) > 0 ? `${Number(body.days)} day ` : ''}school code for ${q(res?.data?.schoolName) || q(body?.schoolName) || 'a school'}`, link: () => '/admin/school-codes' },
  { m: 'PATCH', path: '/school-codes/:id', area: 'Partners', say: ({ body }) => `${body?.active === false ? 'switched off' : 'switched on'} a school code`, link: () => '/admin/school-codes' },
  { m: 'POST', path: '/partner-schools/admin', area: 'Partners', say: ({ body }) => `added the partner school ${q(body?.name)}`, link: () => '/admin/partner-schools' },
  { m: 'PATCH', path: '/partner-schools/admin/:id', area: 'Partners', say: ({ body }) => `updated the partner school ${q(body?.name) || ''}`.trim(), link: () => '/admin/partner-schools' },
  { m: 'POST', path: '/partner-schools/admin/:id/archive', area: 'Partners', before: ({ p }) => rawOne(`SELECT "name" FROM "partner_schools" WHERE "id" = $1`, p.id), say: ({ before }) => `archived the partner school ${before?.name || ''}`.trim(), link: () => '/admin/partner-schools' },
  { m: 'POST', path: '/partner-schools/admin/:id/delete', area: 'Partners', before: ({ p }) => rawOne(`SELECT "name" FROM "partner_schools" WHERE "id" = $1`, p.id), say: ({ before }) => `deleted the partner school ${before?.name || ''}`.trim(), link: () => '/admin/partner-schools' },
  { m: 'POST', path: '/ambassadors/admin', area: 'Partners', say: ({ body }) => `made ${q(body?.email) || 'a student'} an ambassador`, link: () => '/admin/ambassadors' },
  { m: 'PATCH', path: '/ambassadors/admin/:id', area: 'Partners', say: ({ body }) => `${body?.active === false ? 'paused' : 'switched back on'} an ambassador`, link: () => '/admin/ambassadors' },
  { m: 'POST', path: '/admin/partners', area: 'Partners', say: ({ body }) => `added the referral partner ${q(body?.name)}`, link: () => '/admin/referral-partners' },
  { m: 'PATCH', path: '/admin/partners/:id', area: 'Partners', say: ({ body }) => `updated the referral partner ${q(body?.name) || ''}`.trim(), link: ({ p }) => `/admin/referral-partners/${p.id}` },
  { m: 'POST', path: '/admin/partners/:id/payouts', area: 'Partners', say: ({ body }) => `recorded a payout${Number(body?.amount) > 0 ? ` of ${naira(body.amount)}` : ''} to a referral partner`, link: ({ p }) => `/admin/referral-partners/${p.id}` },
  { m: 'POST', path: '/admin/universities', area: 'Partners', say: ({ body }) => `added the partner university ${q(body?.name)}`, link: () => '/admin/partner-universities' },
  { m: 'PATCH', path: '/admin/universities/:id', area: 'Partners', say: () => 'updated a partner university', link: ({ p }) => `/admin/partner-universities/${p.id}` },
  { m: 'POST', path: '/admin/universities/:id/plan', area: 'Partners', say: () => 'changed the plan of a partner university', link: ({ p }) => `/admin/partner-universities/${p.id}` },
  { m: 'POST', path: '/admin/universities/:id/courses/:courseId/review', area: 'Partners', say: () => 'reviewed a partner university course', link: ({ p }) => `/admin/partner-universities/${p.id}` },
  { m: 'POST', path: '/admin/universities/:id/remind', area: 'Partners', say: () => 'sent a reminder to a partner university', link: ({ p }) => `/admin/partner-universities/${p.id}` },
  { m: 'POST', path: '/admin/universities/:id/invites', area: 'Partners', say: ({ body }) => `invited ${q(body?.email) || 'someone'} to a partner university portal`, link: ({ p }) => `/admin/partner-universities/${p.id}` },
  { m: 'POST', path: '/admin/universities/:id/invites/:inviteId/resend', area: 'Partners', say: () => 'sent a partner university invitation again', link: ({ p }) => `/admin/partner-universities/${p.id}` },
  // Requests
  { m: 'POST', path: '/requests/seen', area: 'Requests', skip: true, say: () => '' },
  { m: 'PATCH', path: '/requests/:kind/:id', area: 'Requests', say: ({ p, body }) => `marked a ${p.kind.replace(/[-_]/g, ' ')} request as ${q(body?.status) ? String(body.status).toLowerCase() : 'handled'}`, link: () => '/admin/requests' },
  // Content
  { m: 'POST', path: '/admin/news/sources', area: 'Content', say: ({ body }) => `saved the news source ${q(body?.name) || q(body?.url) || ''}`.trim() },
  { m: 'POST', path: '/admin/news/fetch', area: 'Content', say: () => 'fetched education news now' },
  { m: 'POST', path: '/admin/news/:id/publish', area: 'Content', say: () => 'published a news item' },
  { m: 'POST', path: '/admin/news/:id/status', area: 'Content', say: ({ body }) => `marked a news item as ${q(body?.status).toLowerCase() || 'changed'}` },
  { m: 'POST', path: '/admin/quiz/upload', area: 'Content', say: ({ req }) => `uploaded practice questions${fileName(req) ? ` from ${fileName(req)}` : ''}`, link: () => '/admin/quiz' },
  { m: 'PUT', path: '/admin/quiz/questions/:id', area: 'Content', say: () => 'edited a practice question', link: () => '/admin/quiz' },
  { m: 'POST', path: '/admin/quiz/questions/:id/active', area: 'Content', say: ({ body }) => `${body?.active === false ? 'switched off' : 'switched on'} a practice question`, link: () => '/admin/quiz' },
  { m: 'POST', path: '/admin/quiz/reports/:id/close', area: 'Content', say: () => 'closed a practice question report', link: () => '/admin/quiz' },
  { m: 'POST', path: '/scholarships/admin', area: 'Content', say: ({ body }) => `added the scholarship ${q(body?.name) || q(body?.title)}`, link: () => '/admin/scholarships' },
  { m: 'PATCH', path: '/scholarships/admin/:id', area: 'Content', say: ({ body }) => `updated the scholarship ${q(body?.name) || q(body?.title) || ''}`.trim(), link: () => '/admin/scholarships' },
  // Website
  { m: 'PUT', path: '/admin/site-settings', area: 'Website', say: () => 'changed the website sections', link: () => '/admin/website' },
  { m: 'POST', path: '/admin/app/upload', area: 'Website', say: () => 'sent a new app file to be checked', link: () => '/admin/website?tab=app' },
  { m: 'POST', path: '/admin/app/:id/live', area: 'Website', say: ({ body }) => `put a new version of the app live${body?.mustUpdate === true ? ', which students must install' : ''}`, link: () => '/admin/website?tab=app' },
  { m: 'DELETE', path: '/admin/app/:id', area: 'Website', say: () => 'removed an app file that was waiting', link: () => '/admin/website?tab=app' },
  { m: 'PUT', path: '/admin/app/offer', area: 'Website', say: ({ body }) => (body?.on === false ? 'stopped offering the app on the website' : 'offered the app on the website'), link: () => '/admin/website?tab=app' },
  // Team (invitations and role changes also note themselves with names)
  { m: 'POST', path: '/staff/invites', area: 'Team', say: ({ body }) => `invited ${q(body?.email) || 'someone'}${body?.role ? ` as ${roleLabel(String(body.role)).toLowerCase()}` : ''}`, link: () => '/admin/team' },
  { m: 'POST', path: '/staff/invites/:id/resend', area: 'Team', say: () => 'sent an invitation again', link: () => '/admin/team' },
  { m: 'DELETE', path: '/staff/invites/:id', area: 'Team', say: () => 'cancelled an invitation', link: () => '/admin/team' },
  { m: 'POST', path: '/super-admin/admin/profiles', area: 'Team', say: ({ body }) => `added ${q(body?.email) || 'someone'} to the team`, link: () => '/admin/team' },
  {
    m: 'PATCH',
    path: '/super-admin/admin/profiles/:id',
    area: 'Team',
    before: ({ p }) => db.user.findUnique({ where: { id: p.id }, select: { firstname: true, lastname: true, role: true } }).catch(() => null),
    say: ({ before, body }) =>
      body?.role && before?.role && body.role !== before.role
        ? `changed ${fullName(before)}'s role from ${roleLabel(before.role).toLowerCase()} to ${roleLabel(body.role).toLowerCase()}`
        : `updated ${fullName(before)}'s details`,
    link: () => '/admin/team',
  },
  {
    m: 'DELETE',
    path: '/super-admin/admin/profiles/:id',
    area: 'Team',
    before: ({ p }) => db.user.findUnique({ where: { id: p.id }, select: { firstname: true, lastname: true } }).catch(() => null),
    say: ({ before }) => `removed ${fullName(before)} from the team`,
    link: () => '/admin/team',
  },
  { m: 'POST', path: '/auth/admin/register', area: 'Team', say: ({ body }) => `added ${q(body?.email) || 'someone'} to the team`, link: () => '/admin/team' },
  { m: 'PATCH', path: '/auth/admin/add-password', area: 'Team', say: () => 'set a staff password', link: () => '/admin/team' },
];

const compiled = RULES.map((r) => {
  const keys: string[] = [];
  const re = new RegExp(`^${r.path.replace(/\/$/, '').replace(/:(\w+)/g, (_s, k) => (keys.push(k), '([^/]+)'))}/?$`);
  return { ...r, re, keys };
});

function findRule(method: string, path: string) {
  for (const r of compiled) {
    if (r.m !== method) continue;
    const m = r.re.exec(path);
    if (m) return { rule: r, p: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) as Record<string, string> };
  }
  return null;
}

/** "Chrome, Windows" from the browser's user agent. No location is looked up. */
export function deviceOf(req: Request) {
  const ua = String(req.headers['user-agent'] || '');
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser}, ${os}` : browser;
}

const apiPath = (req: Request) => (req.originalUrl || req.url).split('?')[0].replace(/^\/api\/v1/, '').replace(/\/+$/, '') || '/';

/** Wraps every change request. Mounted once in app.ts, before the API. */
export function activityMiddleware(req: Request, res: Response, next: NextFunction) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const ctx: Ctx = { notes: [], skip: false };
  const path = apiPath(req);
  const found = findRule(req.method, path);
  const json = res.json.bind(res);
  res.json = (b: any) => {
    ctx.body = b;
    return json(b);
  };
  res.on('finish', () => {
    finish(req, res, ctx, path, found).catch((e) => console.error('[activity]', e));
  });
  als.run(ctx, () => {
    if (found?.rule.before && !found.rule.skip) {
      // The person is not known yet; looking a name up is harmless for everyone.
      found.rule
        .before({ req, p: found.p, body: req.body })
        .then((b) => (ctx.before = b))
        .catch(() => undefined)
        .finally(() => next());
    } else next();
  });
}

async function finish(req: Request, res: Response, ctx: Ctx, path: string, found: ReturnType<typeof findRule>) {
  if (res.statusCode >= 400 || ctx.skip || found?.rule.skip) return;
  let actor = (req as any).user as Ctx['actor'] | undefined;
  if (!actor && path === '/auth/admin/login') {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (email) actor = (await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true, firstname: true, lastname: true, role: true } }).catch(() => null)) as any;
  }
  actor = ctx.actor || actor;
  if (!actor || !isPanelStaff(actor)) return;

  if (ctx.notes.length) {
    for (const n of ctx.notes) await logActivity(actor, n);
    return;
  }
  if (found) {
    const c: RuleCtx = { req, p: found.p, body: req.body, res: ctx.body, before: ctx.before };
    const summary = await found.rule.say(c);
    if (!summary) return;
    const link = found.rule.link ? await found.rule.link(c) : null;
    await logActivity(actor, { area: found.rule.area, summary, link });
    return;
  }
  // Finance writes its own entries, with names and amounts.
  if (/(^|\/)admin(\/|$)/.test(path) && !path.startsWith('/admin/finance')) {
    await logActivity(actor, { area: 'Website', summary: `made a change in the admin panel (${req.method} ${path.slice(0, 120)})` });
  }
}

/* ----------------------------- reading (super admins) ----------------------------- */

type Filters = { person?: unknown; area?: unknown; when?: unknown; search?: unknown; before?: unknown; limit?: unknown };
const WHEN: Record<string, number> = { today: 1, '7d': 7, '30d': 30, '90d': 90, '12m': 365 };

function whereOf(f: Filters) {
  const parts: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    parts.push(sql.replace('?', `$${args.length}`));
  };
  if (typeof f.person === 'string' && f.person && f.person !== 'all') add(`"actorId" = ?`, f.person);
  if (typeof f.area === 'string' && (AREAS as readonly string[]).includes(f.area)) add(`"area" = ?`, f.area);
  const when = typeof f.when === 'string' && WHEN[f.when] ? f.when : '7d';
  if (when === 'today') {
    // Today in Lagos.
    parts.push(`"createdAt" >= (date_trunc('day', NOW() AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos')`);
  } else add(`"createdAt" >= NOW() - (? || ' days')::interval`, String(WHEN[when]));
  if (typeof f.search === 'string' && f.search.trim()) {
    const s = `%${f.search.trim().slice(0, 80).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    args.push(s);
    parts.push(`("summary" ILIKE $${args.length} OR "actorName" ILIKE $${args.length})`);
  }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
}

type Row = { id: string; actorId: string; actorName: string; actorRole: string; area: string; summary: string; link: string | null; createdAt: Date };

export async function listActivityService(f: Filters) {
  await ensureActivityTable();
  const { sql, args } = whereOf(f);
  const limit = Math.min(Math.max(Number(f.limit) || 50, 1), 200);
  const extra: string[] = [];
  const a = [...args];
  if (typeof f.before === 'string' && f.before) {
    const d = new Date(f.before);
    if (!Number.isNaN(d.getTime())) {
      a.push(d);
      extra.push(`"createdAt" < $${a.length}`);
    }
  }
  const where = [sql.replace(/^WHERE /, ''), ...extra].filter(Boolean).join(' AND ');
  a.push(limit + 1);
  const rows = (await db.$queryRawUnsafe(
    `SELECT "id", "actorId", "actorName", "actorRole", "area", "summary", "link", "createdAt" FROM "team_activity"
     ${where ? `WHERE ${where}` : ''} ORDER BY "createdAt" DESC, "id" DESC LIMIT $${a.length}`,
    ...a,
  )) as Row[];
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return ok({
    entries: page.map((r) => ({ ...r, roleLabel: roleLabel(r.actorRole) })),
    more,
    next: more ? new Date(page[page.length - 1].createdAt).toISOString() : null,
  });
}

/** Staff cards: last active and actions in the last 7 days. */
export async function activityPeopleService() {
  await ensureActivityTable();
  const staff = await db.user.findMany({
    where: { role: { in: ['SUPER_ADMIN', 'ADMIN', 'CONTENT_MANAGER', 'ANALYST'] as any } },
    select: { id: true, firstname: true, lastname: true, email: true, role: true, lastLoginAt: true },
  });
  if (!staff.length) return ok([]);
  const ids = staff.map((s) => s.id);
  const stats = (await db.$queryRawUnsafe(
    `SELECT "actorId", COUNT(*) FILTER (WHERE "createdAt" >= NOW() - INTERVAL '7 days')::int AS "week", MAX("createdAt") AS "last"
     FROM "team_activity" WHERE "actorId" = ANY($1::text[]) GROUP BY "actorId"`,
    ids,
  )) as { actorId: string; week: number; last: Date | null }[];
  let seen: { userId: string; at: Date }[] = [];
  try {
    seen = (await db.$queryRawUnsafe(`SELECT "userId", "at" FROM "user_last_seen" WHERE "userId" = ANY($1::text[])`, ids)) as any[];
  } catch {
    seen = [];
  }
  const students = await staffStudentIds();
  const byId = new Map(stats.map((s) => [s.actorId, s]));
  const seenBy = new Map(seen.map((s) => [s.userId, new Date(s.at)]));
  const latest = (...d: (Date | null | undefined)[]) => {
    const t = d.filter(Boolean).map((x) => new Date(x as Date).getTime());
    return t.length ? new Date(Math.max(...t)) : null;
  };
  const out = staff.map((s) => {
    const st = byId.get(s.id);
    return {
      id: s.id,
      firstname: s.firstname,
      lastname: s.lastname,
      email: s.email,
      role: s.role,
      roleLabel: roleLabel(s.role),
      alsoStudent: students.has(s.id),
      lastActive: latest(st?.last, seenBy.get(s.id), s.lastLoginAt),
      week: Number(st?.week || 0),
    };
  });
  out.sort((a, b) => (b.lastActive?.getTime() ?? 0) - (a.lastActive?.getTime() ?? 0));
  return ok(out);
}

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // never a formula in a spreadsheet
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function activityCsvService(f: Filters) {
  await ensureActivityTable();
  const { sql, args } = whereOf(f);
  const rows = (await db.$queryRawUnsafe(
    `SELECT "actorName", "actorRole", "area", "summary", "createdAt" FROM "team_activity" ${sql} ORDER BY "createdAt" DESC LIMIT 20000`,
    ...args,
  )) as Row[];
  const lines = [['Date', 'Time', 'Person', 'Role', 'Area', 'What they did'].join(',')];
  for (const r of rows) {
    const d = new Date(r.createdAt);
    const date = d.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: '2-digit', month: '2-digit', year: 'numeric' });
    const time = d.toLocaleTimeString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' });
    lines.push([date, time, r.actorName, roleLabel(r.actorRole), r.area, r.summary].map(csvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

export const activityAreasService = () => ok(AREAS);

/* ----------------------------- staff who are also students ----------------------------- */

let staffReady: Promise<void> | null = null;
export function ensureStaffStudentsTable(): Promise<void> {
  if (!staffReady) {
    staffReady = db
      .$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "staff_students" ("userId" TEXT NOT NULL, "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "staff_students_pkey" PRIMARY KEY ("userId"))`,
      )
      .then(() => undefined)
      .catch((e) => {
        staffReady = null;
        throw e;
      });
  }
  return staffReady;
}
export async function staffStudentIds(): Promise<Set<string>> {
  try {
    await ensureStaffStudentsTable();
    const rows = (await db.$queryRawUnsafe(`SELECT "userId" FROM "staff_students"`)) as { userId: string }[];
    return new Set(rows.map((r) => r.userId));
  } catch {
    return new Set();
  }
}
export async function markStaffStudent(userId: string) {
  await ensureStaffStudentsTable();
  await db.$executeRawUnsafe(`INSERT INTO "staff_students" ("userId") VALUES ($1) ON CONFLICT ("userId") DO NOTHING`, userId);
}
export async function unmarkStaffStudent(userId: string) {
  await ensureStaffStudentsTable();
  return db.$executeRawUnsafe(`DELETE FROM "staff_students" WHERE "userId" = $1`, userId);
}

