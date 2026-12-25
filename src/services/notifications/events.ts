import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import { db } from '../../config/db';
import { deviceOf } from '../teamActivity';
import { siteUrl } from '../rolesMail';
import { mailFor } from './backup';
import { ensureNotificationTables, notify, on, stamp, type Group } from './store';

/*
  Notifications sent the moment something happens. The timed ones are in ./schedule.ts.
  None of these throw, and callers do not wait for them.
*/

const TZ = 'Africa/Lagos';
export const lagosDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d); // YYYY-MM-DD
export const longDay = (d: Date, year = false) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'long', ...(year ? { year: 'numeric' as const } : {}) }).format(d);
export const clock = (d: Date) =>
  new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(d).replace(/\s?AM$/i, ' a.m.').replace(/\s?PM$/i, ' p.m.');

const quietly = (p: Promise<unknown>) => void p.catch((e) => console.error('[notifications]', e));

/**
 * An email for something that was never emailed before. Only for students who use the app: for them it
 * is the backup. Website-only students keep the emails they already get.
 */
async function appEmail(userId: string, group: Group, key: string, m: { headline: string; line: string; page: string; button: string }) {
  await ensureNotificationTables();
  const rows = (await db.$queryRawUnsafe(
    `SELECT u."email", u."firstname" FROM "User" u WHERE u."id" = $1 AND EXISTS (SELECT 1 FROM "known_sign_ins" k WHERE k."userId" = u."id" AND k."device" LIKE 'The AlignTraits app%')`, userId)) as { email: string; firstname: string }[];
  if (!rows[0]?.email) return;
  await mailFor({ userId, group, key })({
    recipients: [rows[0].email],
    subject: m.headline,
    templateName: 'communityNotice',
    templateInfo: {
      label: 'AlignTraits', name: rows[0].firstname || 'there', headline: m.headline, lines: [m.line], details: [], ctaLabel: m.button, ctaUrl: `${siteUrl()}${m.page}`, secondaryLabel: '', secondaryUrl: '',
      footer: 'You can choose which emails you get in the AlignTraits app, under Notifications in Profile and settings.',
    },
  });
}

/* ---------------- Dates ---------------- */

type Ev = { id: string; title: string; kind: string; startsAt: Date };
/** The day is part of the key, so an event that moves can remind again. */
export const eventKey = (e: Ev, stage: string) => `event:${e.id}:${lagosDay(e.startsAt)}:${stage}`;

export function eventSoon(userId: string, e: Ev, stage: 'day' | 'hour', now = new Date()) {
  const closes = e.kind === 'DEADLINE';
  const today = lagosDay(e.startsAt) === lagosDay(now);
  const title = stage === 'hour' ? (closes ? 'Closes in about an hour' : 'Starts in about an hour') : `${closes ? 'Closes' : 'Starts'} ${today ? 'today' : 'tomorrow'}`;
  quietly(
    notify(userId, {
      kind: 'event-soon', group: 'dates', title, link: { to: 'event', id: e.id }, key: eventKey(e, stage === 'hour' ? 'hour' : 'last'),
      body: e.kind === 'EXAM' ? `${e.title}.` : `${e.title}, ${stage === 'hour' ? '' : `${longDay(e.startsAt)}, `}${clock(e.startsAt)}`.replace(/\.?$/, '.'),
    }),
  );
}

export function eventCancelled(userId: string, e: Ev) {
  quietly(notify(userId, { kind: 'event-cancelled', group: 'dates', title: 'An event was cancelled', body: `${e.title}. We post new dates in Community.`, link: { to: 'event', id: e.id }, key: `event:${e.id}:cancelled`, again: true }));
}

/** An event moved: everyone who asked for a reminder hears the new time. */
export function eventMoved(e: Ev) {
  quietly(
    (async () => {
      const rows = (await db.$queryRawUnsafe(`SELECT "userId" FROM "community_event_reminders" WHERE "eventId" = $1`, e.id)) as { userId: string }[];
      const when = e.kind === 'EXAM' ? longDay(e.startsAt) : `${longDay(e.startsAt)}, ${clock(e.startsAt)}`;
      for (const r of rows) await notify(r.userId, { kind: 'event-moved', group: 'dates', title: 'An event has a new date', body: `${e.title} is now ${when}`.replace(/\.?$/, '.'), link: { to: 'event', id: e.id }, key: `event:${e.id}:moved`, again: true });
    })(),
  );
}

export const scholarshipKey = (s: { id: string; closesAt: Date }, stage: 'week' | 'day') => `scholarship:${s.id}:${lagosDay(s.closesAt)}:${stage}`;
export function scholarshipSoon(userId: string, s: { id: string; name: string; closesAt: Date }, stage: 'week' | 'day') {
  quietly(
    notify(userId, {
      kind: 'scholarship', group: 'dates', title: stage === 'day' ? 'A scholarship closes in a day' : 'A scholarship closes in a week',
      body: `${s.name} closes on ${longDay(s.closesAt)}. Apply only on the official page.`, link: { to: 'financing' }, key: scholarshipKey(s, stage),
    }),
  );
}

/* ---------------- Courses ---------------- */

const aboutApplication = async (userId: string, key: string, title: string, body: string) => {
  if (await notify(userId, { kind: 'application', group: 'courses', title, body, link: { to: 'applications' }, key })) await appEmail(userId, 'courses', key, { headline: title, line: body, page: '/dashboard', button: 'See my applications' });
};
export const applicationOpened = (a: { id: string; userId: string }, university: string, course: string) =>
  quietly(aboutApplication(a.userId, `apply:${a.id}:opened`, 'Your application was opened', `${university} opened your application for ${course}.`));
export const applicationAnswered = (a: { id: string; userId: string }, university: string, course: string, status: string) =>
  quietly(aboutApplication(a.userId, `apply:${a.id}:${status}`, 'A university answered you', `${university} updated your application for ${course}. See what it says.`));

/* ---------------- Family ---------------- */

/** Once for each link the student shares. We cannot know who opened it, so we do not say. */
export function reportOpened(userId: string, linkMadeAt: number) {
  quietly(
    (async () => {
      const key = `report:${linkMadeAt}`;
      const title = 'Your shared report was opened';
      const body = 'Someone opened the link you shared.';
      // Email is off for this group unless the student turns it on.
      if (await notify(userId, { kind: 'report-opened', group: 'family', title, body, link: { to: 'share' }, key })) await appEmail(userId, 'family', key, { headline: title, line: body, page: '/dashboard', button: 'Open AlignTraits' });
    })(),
  );
}

/* ---------------- Messages ---------------- */

export const teamReplied = (userId: string) =>
  quietly(notify(userId, { kind: 'team', group: 'messages', title: 'The AlignTraits team replied', body: 'Open the chat to read it.', link: { to: 'team' }, key: 'team', again: true }));
export const chatInvite = (userId: string, name: string, threadId: string) =>
  quietly(notify(userId, { kind: 'chat', group: 'messages', title: `${name} wants to chat with you`, body: 'You are in the same school. You decide who can message you.', link: { to: 'classmates' }, key: `chat:${threadId}`, again: true }));
export const chatAccepted = (userId: string, name: string, threadId: string) =>
  quietly(notify(userId, { kind: 'chat', group: 'messages', title: `${name} accepted your invitation`, body: 'You can now chat.', link: { to: 'chat', id: threadId }, key: `chat:${threadId}`, again: true }));
export const chatMessage = (userId: string, name: string, threadId: string) =>
  quietly(notify(userId, { kind: 'chat', group: 'messages', title: `New message from ${name}`, body: 'Open the chat to read it.', link: { to: 'chat', id: threadId }, key: `chat:${threadId}`, again: true }));

/* ---------------- Account ---------------- */

const PLAN: Record<string, string> = { YEARLY: 'Full year', QUARTERLY: '3 months' };
export function planPaid(userId: string, p: { reference: string; plan: string; ends: Date; naira: number; byParent: boolean }) {
  const what = `${PLAN[p.plan] || 'Your plan'}, until ${longDay(p.ends, true)}.`;
  quietly(
    notify(userId, {
      kind: 'payment', group: p.byParent ? 'family' : 'account', link: { to: 'billing' }, key: `pay:${p.reference}`,
      title: p.byParent ? 'Your plan was paid for' : 'Payment received',
      body: p.byParent ? `Your parent or guardian paid. ${what}` : `${PLAN[p.plan] || 'Your plan'}, ₦${p.naira.toLocaleString('en-NG')}. Your receipt is in Plan and billing.`,
    }),
  );
}
export const schoolCodeAdded = (userId: string, school: string, ends: Date) =>
  quietly(notify(userId, { kind: 'school-code', group: 'account', title: 'School code added', body: `${school} covers your plan until ${longDay(ends, true)}.`, link: { to: 'billing' }, key: 'school-code', again: true }));
export const schoolCodeEnded = (userId: string) =>
  quietly(notify(userId, { kind: 'school-code', group: 'account', title: 'Your school no longer covers your plan', body: 'Your results and saved courses stay on your account.', link: { to: 'billing' }, key: 'school-code', again: true }));
export const passwordChanged = (userId: string) =>
  quietly(notify(userId, { kind: 'security', group: 'account', title: 'Your password was changed', body: 'Your other phones and browsers were signed out. Not you? Reset your password now.', link: { to: 'security' }, key: 'password', again: true }));
export const accountClosing = (userId: string, when: string) =>
  quietly(notify(userId, { kind: 'security', group: 'account', title: 'Your account is set to be deleted', body: `It will be deleted on ${when}`.replace(/\.?$/, '.') + ' You can still keep it.', link: { to: 'security' }, key: 'closing', again: true }));

/** Only for a kind of device this account has not used before. The first one ever is not news. */
export function signedIn(token: unknown, req: Request) {
  if (!on() || typeof token !== 'string') return;
  quietly(
    (async () => {
      const userId = (jwt.decode(token) as { userId?: string } | null)?.userId;
      if (!userId) return;
      const ua = String(req.headers['user-agent'] || '');
      const device = /^AlignTraits app/.test(ua) ? `The AlignTraits app${/Android/.test(ua) ? ', Android' : /iOS/.test(ua) ? ', iPhone' : ''}` : deviceOf(req).replace(/^a /, 'A ');
      await ensureNotificationTables();
      const others = (await db.$queryRawUnsafe(`SELECT "device" FROM "known_sign_ins" WHERE "userId" = $1`, userId)) as { device: string }[];
      if (others.some((o) => o.device === device)) return;
      await db.$executeRawUnsafe(`INSERT INTO "known_sign_ins" ("userId", "device", "at") VALUES ($1, $2, $3::text::timestamp) ON CONFLICT DO NOTHING`, userId, device, stamp(new Date()));
      if (others.length) await notify(userId, { kind: 'security', group: 'account', title: 'New sign in to your account', body: `${device}. Not you? Change your password.`, link: { to: 'security' }, key: `signin:${device}` });
    })(),
  );
}
