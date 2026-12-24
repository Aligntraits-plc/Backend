import crypto from 'crypto';
import { db } from '../config/db';
import { applyAccessPlan, AccessPlan, ACCESS_PRICES_NAIRA, ensureAccessPlanEnum } from './monthlyPaymentService';
import { ensureFinanceTables } from './finance/paystackData';

/*
  Google Play payments (24 Dec 2026), for the Play Store version of the app only. The website and
  every other version of the app keep Paystack, which this file never touches.

  The phone pays Google and gets a purchase token. The app sends that token here, and this file asks
  Google about it. The app is never believed: only Google's answer switches a plan on.

    1. Google says it is paid, for this app, one of our two products, and bought by this student.
    2. The payment is written down under Google's own order number, so it can only count once.
    3. The plan goes on, the same way as a Paystack payment.
    4. Google is told the plan was given ("consume"). Without this Google refunds after 3 days.

  Every hour: anything step 4 missed is tried again, Google's fee is read, and refunds made by Google
  take back the time they paid for.

  It is off until GOOGLE_PLAY_KEY is set on Railway. The key is the service account file from Google
  Cloud, pasted whole. It must never be in the code or in the app.
*/

const PACKAGE = process.env.GOOGLE_PLAY_PACKAGE || 'com.aligntraits.app';
const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DAY = 24 * 60 * 60 * 1000;

/** The product names in Play Console. They can never be changed there once made. */
export const GOOGLE_PRODUCTS: Record<string, AccessPlan> = { full_year: 'YEARLY', three_months: 'QUARTERLY' };

const ok = (data: unknown, message = 'OK') => ({ ok: true, status: 200, message, data });
const fail = (status: number, message: string) => ({ ok: false, status, message });

/* ----------------------------- the key ----------------------------- */

type Key = { client_email: string; private_key: string };
function readKey(): Key | null {
  const raw = (process.env.GOOGLE_PLAY_KEY || '').trim();
  if (!raw) return null;
  try {
    const j = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    return typeof j.client_email === 'string' && typeof j.private_key === 'string' ? { client_email: j.client_email, private_key: j.private_key } : null;
  } catch {
    console.error('[google play] GOOGLE_PLAY_KEY is set but could not be read. Paste the whole file again.');
    return null;
  }
}
export const googlePlayReady = () => !!readKey();

class GoogleError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call(url: string, init: RequestInit, ms = 12000): Promise<any> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(url, { ...init, signal: stop.signal });
    const text = await r.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!r.ok) throw new GoogleError(r.status, String(body?.error?.message || body?.error_description || body?.error || '').slice(0, 200));
    return body;
  } catch (e: any) {
    throw e instanceof GoogleError ? e : new GoogleError(0, e?.name === 'AbortError' ? 'Google took too long' : String(e?.message || e).slice(0, 200));
  } finally {
    clearTimeout(timer);
  }
}

let pass: { token: string; until: number; who: string } | null = null;
async function accessToken(): Promise<string> {
  const key = readKey();
  if (!key) throw new GoogleError(0, 'GOOGLE_PLAY_KEY is not set');
  if (pass && pass.who === key.client_email && pass.until > Date.now()) return pass.token;
  const now = Math.floor(Date.now() / 1000);
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const words = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: key.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const signed = `${words}.${crypto.createSign('RSA-SHA256').update(words).sign(key.private_key).toString('base64url')}`;
  const r = await call('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signed }).toString(),
  });
  if (!r?.access_token) throw new GoogleError(0, 'Google gave no access');
  pass = { token: r.access_token, until: Date.now() + (Math.min(Number(r.expires_in) || 3600, 3600) - 300) * 1000, who: key.client_email };
  return pass.token;
}

async function google(path: string, method: 'GET' | 'POST' = 'GET') {
  const token = await accessToken();
  return call(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Length': '0' } : {}) } });
}
const purchasePath = (productId: string, token: string) => `/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`;

/* ----------------------------- what we keep ----------------------------- */

let ready: Promise<void> | null = null;
export function ensurePlayTable() {
  if (!ready) {
    ready = (async () => {
      await ensureFinanceTables();
      // No student is named here. The Transaction says whose it is, and follows account deletion.
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "play_purchases" (
        "reference" TEXT NOT NULL, "productId" TEXT NOT NULL, "token" TEXT NOT NULL, "orderId" TEXT, "test" BOOLEAN NOT NULL DEFAULT false,
        "consumedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "play_purchases_pkey" PRIMARY KEY ("reference"))`);
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "play_purchases_token_key" ON "play_purchases"("token")`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}
type Row = { reference: string; productId: string; token: string; orderId: string | null };
const rows = (where: string, ...args: unknown[]) => db.$queryRawUnsafe(`SELECT "reference", "productId", "token", "orderId" FROM "play_purchases" WHERE ${where}`, ...args) as Promise<Row[]>;

/** Ties a purchase to one AlignTraits account without telling Google who the student is. */
export const accountTag = (userId: string) => crypto.createHmac('sha256', process.env.JWT_SECRET || '').update(`google-play:${userId}`).digest('hex');

/* ----------------------------- the money, in Google's words ----------------------------- */

const money = (m: any): { amount: number; currency: string } | null =>
  m && typeof m.currencyCode === 'string' ? { amount: Math.round((Number(m.units || 0) + Number(m.nanos || 0) / 1e9) * 100) / 100, currency: m.currencyCode } : null;

/** What the student paid, and what reaches us after Google's fee and any tax. Null while Google cannot say. */
async function orderMoney(orderId: string | null) {
  if (!orderId) return null;
  try {
    const o = await google(`/orders/${encodeURIComponent(orderId)}`);
    const total = money(o?.total);
    if (!total || total.amount <= 0) return null;
    const kept = money(o?.developerRevenueInBuyerCurrency);
    return { ...total, fees: kept && kept.currency === total.currency && kept.amount > 0 ? Math.max(0, Math.round((total.amount - kept.amount) * 100) / 100) : null };
  } catch (e: any) {
    console.error('[google play] could not read an order:', e?.status, e?.message);
    return null;
  }
}

/** Shows the payment in Admin, Finance, next to the Paystack ones. */
async function saveForFinance(reference: string, m: { amount: number; currency: string; fees: number | null }, paidAt: Date) {
  await db.$executeRawUnsafe(
    `INSERT INTO "finance_payments" ("reference", "paystackId", "status", "amount", "currency", "fees", "channel", "startedAt", "paidAt")
     VALUES ($1, $2, 'success', $3::text::float8, $4, $5::text::float8, 'google_play', $6::text::timestamp, $6::text::timestamp)
     ON CONFLICT ("reference") DO UPDATE SET "fees" = COALESCE(EXCLUDED."fees", "finance_payments"."fees"), "checkedAt" = CURRENT_TIMESTAMP`,
    reference,
    `google:${reference}`,
    String(m.amount),
    m.currency,
    m.fees === null ? null : String(m.fees),
    paidAt.toISOString(),
  );
}

/* ----------------------------- one purchase ----------------------------- */

/** Tells Google the plan was given. Safe to repeat. */
async function consume(r: Row): Promise<boolean> {
  try {
    await google(`${purchasePath(r.productId, r.token)}:consume`, 'POST');
  } catch (e: any) {
    // An earlier try may have reached Google although its answer never came back.
    const now = await google(purchasePath(r.productId, r.token)).catch(() => null);
    if (now?.consumptionState !== 1) {
      console.error('[google play] could not finish a purchase, trying again within the hour:', r.reference, e?.status, e?.message);
      return false;
    }
  }
  await db.$executeRawUnsafe(`UPDATE "play_purchases" SET "consumedAt" = CURRENT_TIMESTAMP WHERE "reference" = $1 AND "consumedAt" IS NULL`, r.reference);
  return true;
}

/** Whether the app may sell with Google Play now, and what it needs to do so. */
export function googlePlayInfoService(userId: string) {
  const on = googlePlayReady();
  return ok({ ready: on, account: on ? accountTag(userId) : null, products: on ? Object.fromEntries(Object.entries(GOOGLE_PRODUCTS).map(([id, plan]) => [plan, id])) : {} });
}

const LATER = 'We could not check this payment with Google just now. We will try again the next time you open the app.';

/** The app says a purchase happened. Google says whether it did. */
export async function confirmGooglePurchaseService(userId: string, body: Record<string, unknown>) {
  const productId = typeof body?.productId === 'string' ? body.productId : '';
  const token = typeof body?.purchaseToken === 'string' ? body.purchaseToken.trim() : '';
  if (!Object.hasOwn(GOOGLE_PRODUCTS, productId) || !/^[\w.:-]{10,2000}$/.test(token)) return fail(400, 'This payment could not be read. Please try again.');
  if (!googlePlayReady()) return fail(503, LATER);
  await ensurePlayTable();

  let p: any;
  try {
    p = await google(purchasePath(productId, token));
  } catch (e: any) {
    if ([400, 404, 410].includes(e?.status)) return fail(400, 'Google has no record of this payment.');
    console.error('[google play] could not check a purchase:', e?.status, e?.message);
    return fail(502, LATER);
  }
  if (p?.purchaseState === 2) return ok({ state: 'waiting' }, 'Google is still waiting for this payment.');
  if (p?.purchaseState !== 0 || p?.refundableQuantity === 0) return ok({ state: 'failed' }, 'This payment was cancelled or refunded.');
  const owner = p.obfuscatedExternalAccountId;
  if (owner && owner !== accountTag(userId)) return fail(409, 'This payment was made from another AlignTraits account. Sign in to that account to use it.');

  const plan = GOOGLE_PRODUCTS[productId];
  const orderId = typeof p.orderId === 'string' && p.orderId ? p.orderId : null;
  const reference = orderId ? `google_${orderId}` : `google_${crypto.createHash('sha256').update(token).digest('hex').slice(0, 32)}`;
  const row: Row = { reference, productId, token, orderId };
  const paidAt = new Date(Number(p.purchaseTimeMillis) || Date.now());

  let t = await db.transaction.findUnique({ where: { reference } });
  if (!t) {
    // Finished at Google, but not by us: this token has been used before.
    if (p.consumptionState === 1) return fail(409, 'This payment has already been used.');
    const free = p.purchaseType === 0 || p.purchaseType === 1; // a test account, or a promo code
    const m = free ? { amount: 0, currency: 'NGN', fees: 0 } : (await orderMoney(orderId)) || { amount: ACCESS_PRICES_NAIRA[plan], currency: 'NGN', fees: null };
    await ensureAccessPlanEnum();
    await db.$executeRawUnsafe(`INSERT INTO "play_purchases" ("reference", "productId", "token", "orderId", "test") VALUES ($1, $2, $3, $4, $5::boolean) ON CONFLICT DO NOTHING`, reference, productId, token, orderId, free);
    try {
      t = await db.transaction.create({ data: { userId, paymentPlan: plan as any, amount: m.amount, currency: m.currency, reference, schoolLocation: 'Nigeria', status: 'PENDING' as any, createdAt: paidAt } });
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e; // sent twice at the same moment: the first one is used
      t = await db.transaction.findUnique({ where: { reference } });
    }
    if (!free) await saveForFinance(reference, m, paidAt).catch((e) => console.error('[google play] finance:', e?.message || e));
  }
  if (!t || t.userId !== userId) return fail(409, 'This payment was made from another AlignTraits account. Sign in to that account to use it.');

  const given = await applyAccessPlan(reference);
  if (!given.ok) return fail(502, LATER);
  if (p.consumptionState !== 1) await consume(row);
  return ok({ state: 'paid', plan }, 'Your plan is on.');
}

/* ----------------------------- every hour ----------------------------- */

async function finishAll() {
  const todo = (await db.$queryRawUnsafe(
    `SELECT p."reference", p."productId", p."token", p."orderId" FROM "play_purchases" p JOIN "Transaction" t ON t."reference" = p."reference"
     WHERE p."consumedAt" IS NULL AND t."status"::text = 'SUCCESS' AND p."createdAt" > CURRENT_TIMESTAMP - INTERVAL '10 days' LIMIT 100`,
  )) as Row[];
  for (const r of todo) await consume(r);
}

async function readFees() {
  const todo = await rows(
    `NOT "test" AND "orderId" IS NOT NULL AND "createdAt" > CURRENT_TIMESTAMP - INTERVAL '30 days' AND EXISTS (SELECT 1 FROM "finance_payments" f WHERE f."reference" = "play_purchases"."reference" AND f."fees" IS NULL) LIMIT 100`,
  );
  for (const r of todo) {
    const m = await orderMoney(r.orderId);
    if (m && m.fees !== null) await db.$executeRawUnsafe(`UPDATE "finance_payments" SET "fees" = $2::text::float8, "checkedAt" = CURRENT_TIMESTAMP WHERE "reference" = $1 AND "currency" = $3`, r.reference, String(m.fees), m.currency);
  }
}

/** Money Google gave back takes its time off the plan. Time from other payments stays. */
async function readRefunds() {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { endAfterGoogleRefund } = require('./finance/financeService');
  let next = '';
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ startTime: String(Date.now() - 29 * DAY), maxResults: '1000', ...(next ? { token: next } : {}) });
    const r = await google(`/purchases/voidedpurchases?${q}`);
    for (const v of (r?.voidedPurchases || []) as any[]) {
      const [mine] = await rows(`"token" = $1`, String(v.purchaseToken || ''));
      if (!mine) continue;
      const t = await db.transaction.findUnique({ where: { reference: mine.reference }, select: { amount: true, status: true } });
      if (!t || t.status !== 'SUCCESS' || t.amount <= 0) continue;
      await db.$executeRawUnsafe(
        `INSERT INTO "finance_refunds" ("id", "paystackId", "amount", "status", "refundedAt") VALUES ($1, $1, $2::text::float8, 'processed', $3::text::timestamp) ON CONFLICT ("id") DO NOTHING`,
        `google:${mine.reference}`,
        String(t.amount),
        new Date(Number(v.voidedTimeMillis) || Date.now()).toISOString(),
      );
      await endAfterGoogleRefund(mine.reference);
    }
    next = r?.tokenPagination?.nextPageToken || '';
    if (!next) break;
  }
}

let running = false;
export async function googlePlayHourly() {
  if (running || !googlePlayReady()) return;
  running = true;
  try {
    await ensurePlayTable();
    // One that fails must not stop the others.
    for (const [name, job] of [['finish', finishAll], ['fees', readFees], ['refunds', readRefunds]] as const) await job().catch((e: any) => console.error(`[google play] ${name}:`, e?.status ?? '', e?.message || e));
  } finally {
    running = false;
  }
}

/** For tests. */
export const resetGooglePlay = () => {
  pass = null;
};
