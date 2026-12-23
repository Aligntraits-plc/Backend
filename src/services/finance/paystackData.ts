import { db } from '../../config/db';

/*
  What Paystack knows about each payment (23 Dec 2026), for the Finance page.

  Our own records say who paid and for what. Paystack adds the fee it kept, card or transfer,
  the exact time, refunds and money sent to the bank. This file copies those facts into two
  tables. It only reads from Paystack: it never charges, refunds or changes anything there,
  and it never switches a plan on.

  Refunds are made in Paystack (decided 23 Dec 2026). They show here by themselves.
*/

const BASE = 'https://api.paystack.co';
const DAY = 24 * 60 * 60 * 1000;
const PER_PAGE = 100;
const MAX_PAGES = 400;
// Paystack lists payments from the last 3 years only.
const OLDEST = 3 * 365 * DAY - 5 * DAY;

let ready: Promise<void> | null = null;
export function ensureFinanceTables() {
  if (!ready) {
    ready = (async () => {
      for (const sql of [
        `CREATE TABLE IF NOT EXISTS "finance_payments" (
          "reference" TEXT NOT NULL, "paystackId" TEXT, "status" TEXT NOT NULL, "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
          "currency" TEXT NOT NULL DEFAULT 'NGN', "fees" DOUBLE PRECISION, "channel" TEXT, "card" TEXT, "last4" TEXT,
          "email" TEXT, "paidBy" TEXT, "startedAt" TIMESTAMP(3), "paidAt" TIMESTAMP(3), "reversedAt" TIMESTAMP(3), "planEndedAt" TIMESTAMP(3),
          "foundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "finance_payments_pkey" PRIMARY KEY ("reference"))`,
        `CREATE INDEX IF NOT EXISTS "finance_payments_paystackId_idx" ON "finance_payments"("paystackId")`,
        `CREATE TABLE IF NOT EXISTS "finance_refunds" (
          "id" TEXT NOT NULL, "paystackId" TEXT NOT NULL, "amount" DOUBLE PRECISION NOT NULL, "status" TEXT NOT NULL, "refundedAt" TIMESTAMP(3) NOT NULL,
          CONSTRAINT "finance_refunds_pkey" PRIMARY KEY ("id"))`,
        `CREATE INDEX IF NOT EXISTS "finance_refunds_paystackId_idx" ON "finance_refunds"("paystackId")`,
        `CREATE TABLE IF NOT EXISTS "finance_costs" (
          "id" TEXT NOT NULL, "seriesId" TEXT NOT NULL, "what" TEXT NOT NULL, "type" TEXT NOT NULL, "amount" INTEGER NOT NULL, "paidOn" DATE NOT NULL,
          "repeats" BOOLEAN NOT NULL DEFAULT false, "dayOfMonth" INTEGER NOT NULL, "addedById" TEXT, "addedByName" TEXT, "deletedAt" TIMESTAMP(3),
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "finance_costs_pkey" PRIMARY KEY ("id"))`,
        `CREATE INDEX IF NOT EXISTS "finance_costs_paidOn_idx" ON "finance_costs"("paidOn")`,
        // One copy of a repeating cost per month, even if two servers add it at the same moment.
        `CREATE UNIQUE INDEX IF NOT EXISTS "finance_costs_series_month" ON "finance_costs"("seriesId", (EXTRACT(YEAR FROM "paidOn")), (EXTRACT(MONTH FROM "paidOn")))`,
        `CREATE TABLE IF NOT EXISTS "finance_sync" ("key" TEXT NOT NULL, "at" TIMESTAMP(3) NOT NULL, CONSTRAINT "finance_sync_pkey" PRIMARY KEY ("key"))`,
      ])
        await db.$executeRawUnsafe(sql);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

/* ----------------------------- asking Paystack ----------------------------- */

async function ask(path: string, ms = 15000): Promise<any> {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw new Error('PAYSTACK_SECRET_KEY is not set');
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${key}` }, signal: stop.signal });
    const body: any = await r.json().catch(() => null);
    if (!r.ok || !body?.status) throw new Error(`Paystack answered ${r.status}: ${String(body?.message || '').slice(0, 200)}`);
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

const iso = (v: unknown) => {
  const d = v ? new Date(String(v)) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};
const words = (v: unknown, max = 60) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const isReversed = (s: string) => s === 'reversed' || s === 'reversal_pending';

function metaOf(raw: unknown): any {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return {};
}

/** Saves one payment as Paystack describes it. Works for lists, checks and notices. Amounts come in kobo. */
export async function savePayment(d: any) {
  const reference = words(d?.reference, 200);
  if (!reference) return;
  const status = String(d.status || 'unknown').toLowerCase().replace(/\s+/g, '_');
  const a = d.authorization || {};
  const channel = words(d.channel) || words(a.channel);
  const card = channel === 'card' ? words(a.brand) || words(a.card_type) : words(a.bank);
  const fees = d.fees === null || d.fees === undefined ? null : Number(d.fees) / 100;
  const paidAt = iso(d.paid_at || d.paidAt) || (status === 'success' || isReversed(status) ? iso(d.created_at || d.createdAt) : null);
  await db.$executeRawUnsafe(
    `INSERT INTO "finance_payments" ("reference", "paystackId", "status", "amount", "currency", "fees", "channel", "card", "last4", "email", "paidBy", "startedAt", "paidAt", "reversedAt")
     VALUES ($1, $2, $3, $4::text::float8, $5, $6::text::float8, $7, $8, $9, $10, $11, $12::text::timestamp, $13::text::timestamp, CASE WHEN $14::boolean THEN CURRENT_TIMESTAMP END)
     ON CONFLICT ("reference") DO UPDATE SET
       "paystackId" = COALESCE(EXCLUDED."paystackId", "finance_payments"."paystackId"), "status" = EXCLUDED."status", "amount" = EXCLUDED."amount", "currency" = EXCLUDED."currency",
       "fees" = COALESCE(EXCLUDED."fees", "finance_payments"."fees"), "channel" = COALESCE(EXCLUDED."channel", "finance_payments"."channel"),
       "card" = COALESCE(EXCLUDED."card", "finance_payments"."card"), "last4" = COALESCE(EXCLUDED."last4", "finance_payments"."last4"),
       "email" = COALESCE(EXCLUDED."email", "finance_payments"."email"), "paidBy" = COALESCE(EXCLUDED."paidBy", "finance_payments"."paidBy"),
       "startedAt" = COALESCE(EXCLUDED."startedAt", "finance_payments"."startedAt"), "paidAt" = COALESCE(EXCLUDED."paidAt", "finance_payments"."paidAt"),
       "reversedAt" = COALESCE("finance_payments"."reversedAt", EXCLUDED."reversedAt"),
       "foundAt" = CASE WHEN EXCLUDED."status" = 'success' AND "finance_payments"."status" <> 'success' THEN CURRENT_TIMESTAMP ELSE "finance_payments"."foundAt" END,
       "checkedAt" = CURRENT_TIMESTAMP`,
    reference,
    d.id === undefined || d.id === null ? null : String(d.id),
    status,
    String((Number(d.amount) || 0) / 100),
    words(d.currency, 5) || 'NGN',
    Number.isFinite(fees as number) && fees !== null ? String(fees) : null,
    channel,
    card,
    channel === 'card' ? words(a.last4, 4) : null,
    words(d.customer?.email, 200),
    metaOf(d.metadata).paidBy === 'parent' ? 'parent' : null,
    iso(d.created_at || d.createdAt),
    paidAt,
    isReversed(status),
  );
}

async function saveRefund(d: any) {
  // The payment comes as its number, or as the whole payment.
  const tx = d?.transaction && typeof d.transaction === 'object' ? d.transaction.id : d?.transaction;
  if (d?.id === undefined || tx === undefined || tx === null) return;
  await db.$executeRawUnsafe(
    `INSERT INTO "finance_refunds" ("id", "paystackId", "amount", "status", "refundedAt") VALUES ($1, $2, $3::text::float8, $4, COALESCE($5::text::timestamp, CURRENT_TIMESTAMP))
     ON CONFLICT ("id") DO UPDATE SET "amount" = EXCLUDED."amount", "status" = EXCLUDED."status", "refundedAt" = CASE WHEN $5::text IS NULL THEN "finance_refunds"."refundedAt" ELSE EXCLUDED."refundedAt" END`,
    String(d.id),
    String(tx),
    String((Number(d.amount) || 0) / 100),
    String(d.status || 'pending').toLowerCase(),
    iso(d.refunded_at || d.createdAt || d.created_at),
  );
}

/** Refunds, newest first. A quick look reads 2 pages, a full one reads them all. */
export async function syncRefunds(full = false) {
  await ensureFinanceTables();
  for (let page = 1; page <= (full ? MAX_PAGES : 2); page++) {
    const rows = (await ask(`/refund?perPage=${PER_PAGE}&page=${page}`)) || [];
    for (const r of rows) await saveRefund(r);
    if (rows.length < PER_PAGE) break;
  }
}

async function lastSync(): Promise<Date | null> {
  const rows = (await db.$queryRawUnsafe(`SELECT to_char("at", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at" FROM "finance_sync" WHERE "key" = 'payments'`)) as { at: string }[];
  return rows[0] ? new Date(rows[0].at) : null;
}

let running: Promise<void> | null = null;
let failedAt = 0;

/** Reads new and changed payments. The first time, everything from the last 3 years. */
export function syncPaystack(full = false): Promise<void> {
  if (!running) {
    running = (async () => {
      await ensureFinanceTables();
      const started = new Date();
      const last = full ? null : await lastSync();
      // 4 days back each time, because a waiting bank transfer can still change.
      const from = new Date(last ? last.getTime() - 4 * DAY : Date.now() - OLDEST);
      for (let page = 1; page <= MAX_PAGES; page++) {
        const rows = (await ask(`/transaction?perPage=${PER_PAGE}&page=${page}&from=${from.toISOString()}&to=${started.toISOString()}`)) || [];
        for (const r of rows) await savePayment(r);
        if (rows.length < PER_PAGE) break;
      }
      await syncRefunds(!last);
      await db.$executeRawUnsafe(`INSERT INTO "finance_sync" ("key", "at") VALUES ('payments', $1::text::timestamp) ON CONFLICT ("key") DO UPDATE SET "at" = EXCLUDED."at"`, started.toISOString());
      failedAt = 0;
    })()
      .catch((e) => {
        failedAt = Date.now();
        console.error('[finance] could not read Paystack:', e?.message || e);
      })
      .finally(() => {
        running = null;
      });
  }
  return running;
}

export type SyncState = { at: string | null; reading: boolean; failed: boolean };

/** Reads Paystack when the last read is over 10 minutes old. Waits a few seconds, then answers with what we have. */
export async function freshen(waitMs = 6000): Promise<SyncState> {
  await ensureFinanceTables();
  const last = await lastSync();
  const old = !last || Date.now() - last.getTime() > 10 * 60 * 1000;
  if (running || (old && Date.now() - failedAt > 60 * 1000)) await Promise.race([syncPaystack(), new Promise((r) => setTimeout(r, waitMs))]);
  const at = await lastSync();
  return { at: at ? at.toISOString() : null, reading: !!running, failed: !!failedAt };
}

/** Asks Paystack about one payment now. Null when Paystack does not know it or cannot be reached. */
export async function checkOne(reference: string): Promise<string | null> {
  try {
    const d = await ask(`/transaction/verify/${encodeURIComponent(reference)}`);
    await savePayment(d);
    return String(d?.status || '').toLowerCase();
  } catch (e: any) {
    console.error('[finance] could not check a payment:', e?.message || e);
    return null;
  }
}

/** Keeps the Finance page up to date from Paystack's own notices. Never throws and never slows a payment down. */
export function noteWebhook(event: any) {
  const name = String(event?.event || '');
  if (!name.startsWith('charge.') && !name.startsWith('refund.')) return;
  (async () => {
    await ensureFinanceTables();
    if (name.startsWith('refund.')) await syncRefunds();
    else if (name === 'charge.success' || name === 'charge.failed') await savePayment(event.data);
  })().catch((e) => console.error('[finance] could not save a notice:', e?.message || e));
}

/* ----------------------------- paid into the bank ----------------------------- */

export type BankRow = { date: string; amount: number; state: 'in' | 'coming' };
let bank: { at: number; rows: BankRow[] } | null = null;

export async function bankPayments(): Promise<BankRow[] | null> {
  if (bank && Date.now() - bank.at < 10 * 60 * 1000) return bank.rows;
  try {
    const rows = ((await ask('/settlement?perPage=20&page=1', 6000)) || []) as any[];
    const list = rows
      .filter((r) => (r.currency || 'NGN') === 'NGN' && iso(r.settlement_date) && r.status !== 'failed')
      .map((r) => ({ date: iso(r.settlement_date) as string, amount: (Number(r.effective_amount ?? r.total_amount) || 0) / 100, state: r.status === 'success' ? ('in' as const) : ('coming' as const) }))
      .sort((x, y) => y.date.localeCompare(x.date))
      .slice(0, 5);
    bank = { at: Date.now(), rows: list };
    return list;
  } catch (e: any) {
    console.error('[finance] could not read bank payments:', e?.message || e);
    return bank?.rows ?? null;
  }
}

/** For tests. */
export const resetFinanceCache = () => {
  bank = null;
  failedAt = 0;
};
