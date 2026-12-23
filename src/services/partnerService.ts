import { Prisma } from '@prisma/client';
import { ensureFinanceTables } from './finance/paystackData';
import { db } from '../config/db';
import { ensureGrowthTables } from './growthTables';
import { fail, ok } from './communityRules';
import { isAdmin } from './roles';
import { sendNotice, siteUrl } from './rolesMail';

/*
  Referral partners (Tosin's rules, 2 and 3 December 2026).

    - An admin creates a partner: a name, the email of their AlignTraits account and a link
      name. The link is aligntraits.com/p/<SLUG>.
    - A student who signs up through the link is tied to that partner for good. The first
      link they used wins; it can never be changed, and students never see it.
    - The partner is owed 30% of the student's FIRST monthly payment on the Local (₦3,700)
      or Global (₦5,500) plan, paid through Paystack. Renewals and school codes never count.
    - Nothing here touches payments. Earnings are read from the transactions table.
    - Payouts are made by bank transfer, by hand; an admin records each one here.
    - Ambassadors are separate (ambassadorService) and are never paid per referral.

  Money is kept in whole naira. A rare payment in another currency is listed with its
  currency but left out of the naira totals.
*/

type AnyUser = { id: string; role: string; email: string; firstname: string; lastname: string; createdAt?: Date };

export const PARTNER_SHARE = 0.3;
const PAID_PLANS = ['LOCAL_MONTHLY', 'GLOBAL_MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
const PLAN_LABEL: Record<string, string> = { LOCAL_MONTHLY: 'Local', GLOBAL_MONTHLY: 'Global', QUARTERLY: '3 months', YEARLY: 'Full year' };
const CLAIM_WINDOW_DAYS = 14; // a link is only credited to an account made in the last 14 days
const DAY = 24 * 60 * 60 * 1000;
const SLUG = /^[A-Z0-9]{3,20}$/;

const linkFor = (slug: string) => `${siteUrl()}/p/${slug}`;
const shortName = (u?: { firstname?: string | null; lastname?: string | null } | null) =>
  u ? `${(u.firstname || 'Student').trim()} ${(u.lastname || '').trim().charAt(0)}${u.lastname ? '.' : ''}`.trim() : 'Student';

/* ----------------------------- Earnings ----------------------------- */

export type Earning = {
  userId: string;
  student: string;
  plan: string;
  amount: number;
  currency: string;
  share: number;
  reference: string;
  paidAt: Date;
  status?: 'owed' | 'paid out';
};

/** Payments refunded in full in Paystack. */
async function refundedReferences(): Promise<Set<string>> {
  try {
    await ensureFinanceTables();
    const rows = (await db.$queryRawUnsafe(
      `SELECT f."reference" FROM "finance_payments" f LEFT JOIN "finance_refunds" r ON r."paystackId" = f."paystackId" AND r."status" <> 'failed'
       GROUP BY f."reference", f."status", f."amount" HAVING f."status" IN ('reversed', 'reversal_pending') OR (f."amount" > 0 AND COALESCE(SUM(r."amount"), 0) >= f."amount" - 0.5)`
    )) as { reference: string }[];
    return new Set(rows.map((r) => r.reference));
  } catch (e) {
    console.error('Refunded payments could not be read:', e);
    return new Set();
  }
}

/** What a partner earned from one payment, for the Finance page. */
export async function partnerEarningFor(partnerId: string, reference: string) {
  const t = await totalsFor(partnerId);
  return t.earnings.find((e) => e.reference === reference) || null;
}

/** Each referred student's first monthly payment, oldest first. */
async function earningsFor(partnerId: string): Promise<{ referrals: { userId: string; createdAt: Date }[]; earnings: Earning[] }> {
  const referrals = await db.partnerReferral.findMany({ where: { partnerId }, select: { userId: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
  if (!referrals.length) return { referrals, earnings: [] };
  const ids = referrals.map((r) => r.userId);
  const [all, users, back] = await Promise.all([
    db.transaction.findMany({
      where: { userId: { in: ids }, status: 'SUCCESS', paymentPlan: { in: [...PAID_PLANS] } },
      orderBy: { createdAt: 'asc' },
      select: { userId: true, paymentPlan: true, amount: true, currency: true, reference: true, createdAt: true },
    }),
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstname: true, lastname: true } }),
    refundedReferences(),
  ]);
  // Money that was given back earns nothing (23 Dec 2026).
  const txs = all.filter((t) => !back.has(t.reference));
  const names = new Map(users.map((u) => [u.id, shortName(u)]));
  const seen = new Set<string>();
  const earnings: Earning[] = [];
  for (const t of txs) {
    if (seen.has(t.userId)) continue; // only the first monthly payment counts
    seen.add(t.userId);
    earnings.push({
      userId: t.userId,
      student: names.get(t.userId) || 'Student',
      plan: PLAN_LABEL[t.paymentPlan] || t.paymentPlan,
      amount: Math.round(t.amount),
      currency: t.currency || 'NGN',
      share: Math.round(t.amount * PARTNER_SHARE),
      reference: t.reference,
      paidAt: t.createdAt,
    });
  }
  return { referrals, earnings };
}

const naira = (rows: Earning[]) => rows.filter((e) => e.currency === 'NGN');
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Marks the oldest earnings "paid out" up to the total paid so far; the rest are "owed". */
function markStatus(earnings: Earning[], paidOut: number) {
  let left = paidOut;
  for (const e of earnings) {
    if (e.currency !== 'NGN') continue;
    if (left >= e.share) {
      e.status = 'paid out';
      left -= e.share;
    } else e.status = 'owed';
  }
  return earnings;
}

async function totalsFor(partnerId: string) {
  const [{ referrals, earnings }, payouts] = await Promise.all([
    earningsFor(partnerId),
    db.partnerPayout.findMany({ where: { partnerId }, orderBy: { paidOn: 'asc' } }),
  ]);
  const ngn = naira(earnings);
  const earned = sum(ngn.map((e) => e.share));
  const paidOut = sum(payouts.map((p) => p.amount));
  markStatus(earnings, paidOut);
  return {
    signedUp: referrals.length,
    paid: earnings.length,
    payments: sum(ngn.map((e) => e.amount)),
    earned,
    paidOut,
    balance: Math.max(0, earned - paidOut),
    earnings,
    payouts,
    referrals,
  };
}

/* ----------------------------- Admin ----------------------------- */

const presentPartner = (p: { id: string; name: string; slug: string; email: string; userId: string | null; active: boolean; createdAt: Date }) => ({
  id: p.id,
  name: p.name,
  slug: p.slug,
  email: p.email,
  hasAccount: !!p.userId,
  active: p.active,
  createdAt: p.createdAt,
  link: linkFor(p.slug),
});

export async function adminListPartnersService(admin: AnyUser) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can see referral partners.');
  const rows = await db.referralPartner.findMany({ orderBy: { createdAt: 'asc' } });
  const partners = await Promise.all(
    rows.map(async (p) => {
      const t = await totalsFor(p.id);
      return { ...presentPartner(p), signedUp: t.signedUp, paid: t.paid, payments: t.payments, earned: t.earned, paidOut: t.paidOut, balance: t.balance };
    })
  );
  const totals = {
    partners: partners.length,
    signedUp: sum(partners.map((p) => p.signedUp)),
    paid: sum(partners.map((p) => p.paid)),
    balance: sum(partners.map((p) => p.balance)),
  };
  return ok({ partners, totals, share: PARTNER_SHARE });
}

export async function adminCreatePartnerService(admin: AnyUser, input: Record<string, unknown>) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can add referral partners.');
  const name = String(input?.name ?? '').trim();
  const email = String(input?.email ?? '').trim().toLowerCase();
  const slug = String(input?.slug ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const errors: Record<string, string> = {};
  if (name.length < 2 || name.length > 120) errors.name = 'Enter the partner name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.';
  if (!SLUG.test(slug)) errors.slug = 'Use 3 to 20 letters or numbers, no spaces.';
  if (Object.keys(errors).length) return fail(400, 'Please check the form.', { fields: errors });

  const account = await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true, role: true, firstname: true } });
  if (account && account.role !== 'USER') return fail(400, 'That email belongs to a staff or school account. Partners use a normal AlignTraits account.', { fields: { email: 'Use a normal AlignTraits account.' } });
  try {
    const p = await db.referralPartner.create({ data: { name, email, slug, userId: account?.id ?? null, createdById: admin.id } });
    // Let them know where their link and figures are. No account yet: ask them to create one.
    sendNotice({
      to: email,
      subject: account ? 'Your AlignTraits referral link is ready' : 'Create your AlignTraits account to see your referrals',
      label: 'REFERRAL PARTNER',
      headline: `You're an AlignTraits referral partner`,
      name: account?.firstname || name,
      lines: [
        `Your link is ${linkFor(slug)}. Students who create an account with it are counted for you.`,
        `You earn ${Math.round(PARTNER_SHARE * 100)}% of each student's first monthly payment on the Local or Global plan.`,
        account
          ? 'Sign in to AlignTraits and open Referral in the menu to see sign ups, payments and what you are owed.'
          : `Create your AlignTraits account with this email (${email}). Your Referral tab appears once you sign in.`,
      ],
      ctaUrl: account ? `${siteUrl()}/login` : `${siteUrl()}/signup`,
      ctaLabel: account ? 'Sign in' : 'Create my account',
    }).catch(() => undefined);
    return ok(presentPartner(p), 'Partner added');
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return fail(409, 'That link name is taken. Pick another.', { fields: { slug: 'That link name is taken.' } });
    }
    throw error;
  }
}

export async function adminUpdatePartnerService(admin: AnyUser, id: string, input: Record<string, unknown>) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can change referral partners.');
  const p = await db.referralPartner.findUnique({ where: { id } });
  if (!p) return fail(404, 'Partner not found.');
  const data: { active?: boolean; name?: string } = {};
  if (typeof input?.active === 'boolean') data.active = input.active;
  if (typeof input?.name === 'string' && input.name.trim().length >= 2) data.name = input.name.trim().slice(0, 120);
  const saved = await db.referralPartner.update({ where: { id }, data });
  return ok(presentPartner(saved), data.active === false ? 'Link paused' : data.active === true ? 'Link active again' : 'Saved');
}

export async function adminPartnerDetailService(admin: AnyUser, id: string) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can see referral partners.');
  const p = await db.referralPartner.findUnique({ where: { id } });
  if (!p) return fail(404, 'Partner not found.');
  const t = await totalsFor(p.id);
  return ok({
    partner: presentPartner(p),
    totals: { signedUp: t.signedUp, paid: t.paid, payments: t.payments, earned: t.earned, paidOut: t.paidOut, balance: t.balance },
    earnings: [...t.earnings].reverse(),
    payouts: [...t.payouts].reverse().map((x) => ({ id: x.id, amount: x.amount, paidOn: x.paidOn, reference: x.reference, recordedBy: x.recordedByName })),
    share: PARTNER_SHARE,
  });
}

export async function adminRecordPayoutService(admin: AnyUser, id: string, input: Record<string, unknown>) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can record payouts.');
  const p = await db.referralPartner.findUnique({ where: { id } });
  if (!p) return fail(404, 'Partner not found.');
  const amount = Math.round(Number(String(input?.amount ?? '').replace(/[^0-9.]/g, '')));
  const paidOn = input?.paidOn ? new Date(String(input.paidOn)) : new Date();
  const reference = String(input?.reference ?? '').trim().slice(0, 80) || null;
  if (!Number.isFinite(amount) || amount <= 0) return fail(400, 'Enter the amount you paid.', { fields: { amount: 'Enter the amount you paid.' } });
  if (Number.isNaN(paidOn.getTime()) || paidOn.getTime() > Date.now() + DAY) return fail(400, 'Enter the date you paid.', { fields: { paidOn: 'Enter a date that has passed.' } });
  const t = await totalsFor(p.id);
  if (amount > t.balance) return fail(400, `That is more than the ₦${t.balance.toLocaleString('en-NG')} still owed.`, { fields: { amount: 'More than the balance owed.' } });
  const saved = await db.partnerPayout.create({
    data: { partnerId: p.id, amount, paidOn, reference, recordedById: admin.id, recordedByName: `${admin.firstname || ''} ${admin.lastname || ''}`.trim() || 'Admin' },
  });
  return ok({ id: saved.id }, 'Payout recorded');
}

/* ----------------------------- Statements ----------------------------- */

/** A month's statement ("2026-11"). Opening balance, first payments earned, payouts, closing balance. */
async function statementFor(partnerId: string, rawMonth: unknown) {
  const now = new Date();
  const month = typeof rawMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth) ? rawMonth : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [y, m] = month.split('-').map(Number);
  // Months in Lagos time (UTC+1).
  const start = new Date(Date.UTC(y, m - 1, 1, -1));
  const end = new Date(Date.UTC(y, m, 1, -1));
  const t = await totalsFor(partnerId);
  const ngn = naira(t.earnings);
  const before = (d: Date) => d.getTime() < start.getTime();
  const within = (d: Date) => d.getTime() >= start.getTime() && d.getTime() < end.getTime();
  const opening = sum(ngn.filter((e) => before(e.paidAt)).map((e) => e.share)) - sum(t.payouts.filter((p) => before(p.paidOn)).map((p) => p.amount));
  const rows = t.earnings.filter((e) => within(e.paidAt));
  const payouts = t.payouts.filter((p) => within(p.paidOn));
  const earned = sum(naira(rows).map((e) => e.share));
  const paid = sum(payouts.map((p) => p.amount));
  return {
    month,
    opening,
    earned,
    paidOut: paid,
    closing: opening + earned - paid,
    payments: sum(naira(rows).map((e) => e.amount)),
    rows: rows.map(({ userId: _u, status: _s, ...r }) => r),
    payouts: payouts.map((p) => ({ amount: p.amount, paidOn: p.paidOn, reference: p.reference, recordedBy: p.recordedByName })),
    months: monthsSince(t.referrals[0]?.createdAt ?? now),
    generatedAt: now,
  };
}

function monthsSince(from: Date) {
  const out: string[] = [];
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  const now = new Date();
  while (d.getTime() <= now.getTime() && out.length < 60) {
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out.reverse();
}

export async function adminPartnerStatementService(admin: AnyUser, id: string, month: unknown) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can see statements.');
  const p = await db.referralPartner.findUnique({ where: { id } });
  if (!p) return fail(404, 'Partner not found.');
  return ok({ partner: presentPartner(p), share: PARTNER_SHARE, ...(await statementFor(p.id, month)) });
}

/* ----------------------------- Students and partners ----------------------------- */

/** The partner record for this account, linking it by email the first time. */
async function partnerOf(user: AnyUser) {
  const byId = await db.referralPartner.findFirst({ where: { userId: user.id } });
  if (byId) return byId;
  const byEmail = await db.referralPartner.findFirst({ where: { email: { equals: user.email, mode: 'insensitive' }, userId: null } });
  if (!byEmail || user.role !== 'USER') return null;
  return db.referralPartner.update({ where: { id: byEmail.id }, data: { userId: user.id } });
}

/** A new student who came through a partner link. First link wins; never changes. */
export async function claimPartnerService(user: AnyUser, rawSlug: unknown) {
  await ensureGrowthTables();
  const slug = typeof rawSlug === 'string' ? rawSlug.trim().toUpperCase() : '';
  if (!SLUG.test(slug)) return ok({ credited: false });
  if (user.role !== 'USER') return ok({ credited: false });
  const created = user.createdAt ? new Date(user.createdAt).getTime() : 0;
  if (!created || Date.now() - created > CLAIM_WINDOW_DAYS * DAY) return ok({ credited: false });
  const partner = await db.referralPartner.findUnique({ where: { slug } });
  if (!partner || !partner.active) return ok({ credited: false });
  if (partner.userId === user.id || partner.email.toLowerCase() === user.email.toLowerCase()) return ok({ credited: false });
  try {
    await db.partnerReferral.create({ data: { partnerId: partner.id, userId: user.id } });
    return ok({ credited: true });
  } catch (error) {
    // Already tied to a partner: the first link stays.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return ok({ credited: false });
    throw error;
  }
}

/** For the Referral tab. 404 when this account is not a partner (the tab stays hidden). */
export async function myPartnerService(user: AnyUser) {
  await ensureGrowthTables();
  const p = await partnerOf(user);
  if (!p) return fail(404, 'Not a referral partner.');
  const t = await totalsFor(p.id);
  const signups = t.referrals.slice(-20);
  const users = await db.user.findMany({ where: { id: { in: signups.map((r) => r.userId) } }, select: { id: true, firstname: true, lastname: true } });
  const names = new Map(users.map((u) => [u.id, shortName(u)]));
  const paidIds = new Set(t.earnings.map((e) => e.userId));
  const recent = [
    ...t.earnings.map((e) => ({ kind: 'paid' as const, who: e.student, plan: e.plan, amount: e.share, currency: e.currency, at: e.paidAt })),
    ...signups.map((r) => ({ kind: 'signup' as const, who: names.get(r.userId) || 'Student', plan: null, amount: 0, currency: 'NGN', at: r.createdAt, paidYet: paidIds.has(r.userId) })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 12);
  return ok({
    name: p.name,
    link: linkFor(p.slug),
    active: p.active,
    share: PARTNER_SHARE,
    totals: { signedUp: t.signedUp, paid: t.paid, earned: t.earned, paidOut: t.paidOut, balance: t.balance },
    recent,
  });
}

export async function myPartnerStatementService(user: AnyUser, month: unknown) {
  await ensureGrowthTables();
  const p = await partnerOf(user);
  if (!p) return fail(404, 'Not a referral partner.');
  return ok({ partner: presentPartner(p), share: PARTNER_SHARE, ...(await statementFor(p.id, month)) });
}
