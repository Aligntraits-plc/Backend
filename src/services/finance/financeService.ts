import crypto from 'crypto';
import { addMonths } from 'date-fns';
import { db } from '../../config/db';
import { logActivity, naira } from '../teamActivity';
import { bankPayments, checkOne, ensureFinanceTables, freshen, syncPaystack } from './paystackData';

/*
  Finance (23 Dec 2026). Super admins only: the routes refuse everyone else.

  Money in   every payment from students, parents and schools (Paystack), and university plans
             (bank transfers recorded by AlignTraits). Counted on the day it was paid.
  Fees       what Paystack kept, read from Paystack.
  Refunds    made in Paystack, read from Paystack.
  Money out  payouts to referral partners and costs typed in by the team.
  Left over  money in, less fees, refunds and money out.

  All days and months are Lagos time. Totals are in naira; a rare payment in another currency is
  listed but not added up.
*/

type Actor = { id: string; role: string; firstname?: string | null; lastname?: string | null; email?: string };
const ok = (data: unknown, message = 'OK') => ({ ok: true, status: 200, message, data });
const fail = (status: number, message: string, extra: Record<string, unknown> = {}) => ({ ok: false, status, message, ...extra });
const DAY = 24 * 60 * 60 * 1000;
const LAGOS = 60 * 60 * 1000; // UTC+1, no summer time
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const COST_TYPES = ['Hosting', 'Email', 'Marketing', 'People', 'Legal and fees', 'Other'] as const;

const PLAN: Record<string, string> = { QUARTERLY: '3 month plan', YEARLY: 'Full year plan', LOCAL_MONTHLY: 'Monthly plan', GLOBAL_MONTHLY: 'Monthly plan', BASIC_ONETIME: 'One time access', SCHOOL_PARTNER: 'School plan' };
const PLAN_MONTHS: Record<string, number> = { QUARTERLY: 3, YEARLY: 12, LOCAL_MONTHLY: 1, GLOBAL_MONTHLY: 1 };
const UNI_PLAN: Record<string, string> = { PILOT: 'Pilot plan', GROWTH: 'Growth plan', PARTNER: 'Partner plan' };

/* ----------------------------- days and periods ----------------------------- */

const lagos = (d: Date) => new Date(d.getTime() + LAGOS);
/** Midnight in Lagos. Month 0 is January; months and days may run over. */
const at = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m, d) - LAGOS);
const dayLabel = (d: Date, year = false) => `${lagos(d).getUTCDate()} ${SHORT[lagos(d).getUTCMonth()]}${year ? ` ${lagos(d).getUTCFullYear()}` : ''}`;
const monthKey = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, '0')}`;
const cap = (y: number, m: number, d: number) => Math.min(d, new Date(Date.UTC(y, m + 1, 0)).getUTCDate());

type Span = { from: Date; to: Date; label: string };
export const PERIODS = ['this_month', 'last_month', 'last_30', 'last_90', 'this_year', 'all'] as const;

function rangeLabel(from: Date, to: Date) {
  const last = new Date(to.getTime() - 1);
  const [a, b] = [lagos(from), lagos(last)];
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${dayLabel(from, true)} to ${dayLabel(last, true)}`;
  if (a.getUTCMonth() !== b.getUTCMonth()) return `${dayLabel(from)} to ${dayLabel(last)}`;
  return a.getUTCDate() === b.getUTCDate() ? dayLabel(last) : `${a.getUTCDate()} to ${dayLabel(last)}`;
}

/** The dates of a period, and the dates it is compared with. */
export function periodOf(raw: unknown, now = new Date()): { key: string; now: Span; before: Span | null } {
  const key = (PERIODS as readonly string[]).includes(String(raw)) ? String(raw) : 'this_month';
  const n = lagos(now);
  const [y, m, d] = [n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()];
  const span = (from: Date, to: Date): Span => ({ from, to, label: rangeLabel(from, to) });
  const tomorrow = at(y, m, d + 1);
  if (key === 'last_month') return { key, now: span(at(y, m - 1), at(y, m)), before: span(at(y, m - 2), at(y, m - 1)) };
  if (key === 'last_30' || key === 'last_90') {
    const days = key === 'last_30' ? 30 : 90;
    return { key, now: span(at(y, m, d + 1 - days), tomorrow), before: span(at(y, m, d + 1 - 2 * days), at(y, m, d + 1 - days)) };
  }
  if (key === 'this_year') return { key, now: span(at(y, 0), tomorrow), before: span(at(y - 1, 0), at(y - 1, m, cap(y - 1, m, d) + 1)) };
  if (key === 'all') return { key, now: { from: new Date(0), to: tomorrow, label: 'All time' }, before: null };
  const pm = lagos(at(y, m - 1));
  const [py, pmo] = [pm.getUTCFullYear(), pm.getUTCMonth()];
  return { key, now: span(at(y, m), tomorrow), before: span(at(py, pmo), at(py, pmo, cap(py, pmo, d) + 1)) };
}

/* ----------------------------- every payment, in one list ----------------------------- */

/*
  state: paid | part_refunded | refunded | stuck (paid, plan not on) | waiting | failed | left (left
  without paying) | unmatched (paid in Paystack, not in our records).
*/
const PAY = `
WITH ref AS (
  SELECT "paystackId", SUM("amount")::float8 AS "refunded", MAX("refundedAt") AS "refundedAt" FROM "finance_refunds" WHERE "status" <> 'failed' GROUP BY "paystackId"
), raw AS (
  SELECT 'student'::text AS "kind", t."reference", t."userId" AS "personId", TRIM(CONCAT(u."firstname", ' ', u."lastname")) AS "who", u."email" AS "email",
    t."paymentPlan"::text AS "plan", t."amount"::float8 AS "amount", t."currency", t."createdAt" AS "startedAt", t."createdAt" AS "fallbackPaid",
    t."status"::text = 'SUCCESS' AS "done", t."status"::text = 'FAILED' AS "bad", NULL::int AS "seats"
  FROM "Transaction" t JOIN "User" u ON u."id" = t."userId"
  UNION ALL
  SELECT 'school', p."reference", p."schoolId", COALESCE(s."name", 'Partner school'), s."contactEmail", 'SEATS', p."amount"::float8, 'NGN', p."createdAt", COALESCE(p."paidAt", p."createdAt"),
    p."status" = 'paid', p."status" = 'failed', p."seats"
  FROM "school_seat_purchases" p LEFT JOIN "partner_schools" s ON s."id" = p."schoolId"
), pay AS (
  SELECT r."kind", r."reference", r."personId", r."who", r."email", r."plan", r."seats", r."amount", r."currency", r."startedAt",
    f."paystackId", f."fees", f."channel", f."card", f."last4", f."paidBy", f."foundAt", f."planEndedAt",
    CASE WHEN r."done" OR f."status" IN ('success', 'reversed', 'reversal_pending') THEN COALESCE(f."paidAt", r."fallbackPaid") END AS "paidAt",
    CASE WHEN COALESCE(f."status", '') IN ('reversed', 'reversal_pending') AND COALESCE(ref."refunded", 0) = 0 THEN r."amount" ELSE COALESCE(ref."refunded", 0) END AS "refunded",
    COALESCE(ref."refundedAt", f."reversedAt") AS "refundedAt",
    CASE
      WHEN f."status" IN ('reversed', 'reversal_pending') OR ((r."done" OR f."status" = 'success') AND COALESCE(ref."refunded", 0) >= r."amount" - 0.5 AND r."amount" > 0) THEN 'refunded'
      WHEN r."done" AND COALESCE(ref."refunded", 0) > 0 THEN 'part_refunded'
      WHEN r."done" THEN 'paid'
      WHEN f."status" = 'success' THEN 'stuck'
      WHEN f."status" = 'failed' OR r."bad" THEN 'failed'
      WHEN f."status" = 'abandoned' THEN CASE WHEN r."startedAt" > (NOW() AT TIME ZONE 'UTC') - INTERVAL '30 minutes' THEN 'waiting' ELSE 'left' END
      WHEN f."status" IS NULL THEN CASE WHEN r."startedAt" > (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 day' THEN 'waiting' ELSE 'left' END
      ELSE CASE WHEN r."startedAt" > (NOW() AT TIME ZONE 'UTC') - INTERVAL '3 days' THEN 'waiting' ELSE 'left' END
    END AS "state"
  FROM raw r LEFT JOIN "finance_payments" f ON f."reference" = r."reference" LEFT JOIN ref ON ref."paystackId" = f."paystackId"
  UNION ALL
  SELECT 'university', 'uni_' || p."id", p."universityId", COALESCE(u."name", 'Partner university'), NULL, p."plan", NULL, p."priceNaira"::float8, 'NGN', p."createdAt",
    NULL, 0::float8, 'bank_transfer', NULL, NULL, NULL, NULL, NULL, LEAST(COALESCE(p."startsAt", p."createdAt"), NOW() AT TIME ZONE 'UTC'), 0::float8, NULL, 'paid'
  FROM "uni_plans" p LEFT JOIN "partner_universities" u ON u."id" = p."universityId" WHERE p."status" IN ('ACTIVE', 'ENDED') AND p."reference" IS NOT NULL
  UNION ALL
  SELECT 'unknown', f."reference", NULL, COALESCE(f."email", 'Unknown payer'), f."email", NULL, NULL, f."amount", f."currency", COALESCE(f."startedAt", f."foundAt"),
    f."paystackId", f."fees", f."channel", f."card", f."last4", f."paidBy", f."foundAt", f."planEndedAt", f."paidAt", COALESCE(ref."refunded", 0), ref."refundedAt", 'unmatched'
  FROM "finance_payments" f LEFT JOIN ref ON ref."paystackId" = f."paystackId"
  WHERE f."status" = 'success' AND COALESCE(ref."refunded", 0) < f."amount" - 0.5 AND f."reference" NOT LIKE 'addcard\\_%' AND f."reference" NOT LIKE 'adddebit\\_%'
    AND NOT EXISTS (SELECT 1 FROM "Transaction" t WHERE t."reference" = f."reference")
    AND NOT EXISTS (SELECT 1 FROM "school_seat_purchases" p WHERE p."reference" = f."reference")
)`;
const GOT = `"state" IN ('paid', 'part_refunded', 'refunded', 'stuck') AND "currency" = 'NGN'`;
const TS = (c: string) => `to_char("${c}", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "${c}"`;
const COLS = `"kind", "reference", "personId", "who", "email", "plan", "seats", "amount", "currency", "fees", "channel", "card", "last4", "paidBy", "refunded", "state", ${['startedAt', 'paidAt', 'refundedAt', 'foundAt', 'planEndedAt'].map(TS).join(', ')}`;

type Pay = {
  kind: 'student' | 'school' | 'university' | 'unknown';
  reference: string;
  personId: string | null;
  who: string;
  email: string | null;
  plan: string | null;
  seats: number | null;
  amount: number;
  currency: string;
  fees: number | null;
  channel: string | null;
  card: string | null;
  last4: string | null;
  paidBy: string | null;
  refunded: number;
  state: string;
  startedAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  foundAt: string | null;
  planEndedAt: string | null;
};
const q = <T = any>(sql: string, ...args: unknown[]) => db.$queryRawUnsafe(sql, ...args) as Promise<T[]>;

const forLabel = (p: Pay) => (p.kind === 'school' ? 'School seats' : p.kind === 'university' ? 'University plan' : p.kind === 'unknown' ? 'Not in our records' : PLAN[p.plan || ''] || p.plan || 'Plan');
const present = (p: Pay) => ({
  reference: p.reference,
  kind: p.kind,
  who: p.who || p.email || 'Student',
  sub: p.kind === 'school' ? `${p.seats} ${p.seats === 1 ? 'seat' : 'seats'}` : p.kind === 'university' ? UNI_PLAN[p.plan || ''] || p.plan : p.kind === 'unknown' ? null : p.paidBy === 'parent' ? 'Paid by a parent' : p.email,
  forLabel: forLabel(p),
  channel: p.channel,
  amount: p.amount,
  currency: p.currency,
  state: p.state,
  at: p.paidAt || p.startedAt,
});

/* ----------------------------- totals ----------------------------- */

type Group = { kind: string; plan: string; count: number; people: number; seats: number; amount: number; fees: number; noFee: number };

async function totals(s: Span) {
  const args = [s.from.toISOString(), s.to.toISOString()];
  const [groups, refunds, payouts, costs] = await Promise.all([
    q<Group>(
      `${PAY} SELECT "kind", COALESCE("plan", '') AS "plan", COUNT(*)::int AS "count", COUNT(DISTINCT "personId")::int AS "people", COALESCE(SUM("seats"), 0)::int AS "seats", SUM("amount")::float8 AS "amount",
         COALESCE(SUM("fees"), 0)::float8 AS "fees", COUNT(*) FILTER (WHERE "fees" IS NULL)::int AS "noFee"
       FROM pay WHERE ${GOT} AND "paidAt" >= $1::text::timestamp AND "paidAt" < $2::text::timestamp GROUP BY 1, 2`,
      ...args,
    ),
    q<{ amount: number; count: number }>(
      `${PAY} SELECT COALESCE(SUM("refunded"), 0)::float8 AS "amount", COUNT(*)::int AS "count" FROM pay WHERE ${GOT} AND "refunded" > 0 AND "refundedAt" >= $1::text::timestamp AND "refundedAt" < $2::text::timestamp`,
      ...args,
    ),
    q<{ amount: number; count: number }>(`SELECT COALESCE(SUM("amount"), 0)::float8 AS "amount", COUNT(*)::int AS "count" FROM "partner_payouts" WHERE "paidOn" >= $1::text::timestamp AND "paidOn" < $2::text::timestamp`, ...args),
    q<{ type: string; amount: number }>(`SELECT "type", SUM("amount")::float8 AS "amount" FROM "finance_costs" WHERE "deletedAt" IS NULL AND "paidOn" >= $1::text::date AND "paidOn" < $2::text::date GROUP BY 1 ORDER BY 2 DESC`, day(s.from), day(s.to)),
  ]);
  const add = (f: (g: Group) => number, only: (g: Group) => boolean = () => true) => groups.filter(only).reduce((x, g) => x + f(g), 0);
  const of = (kind: string) => ({ amount: add((g) => g.amount, (g) => g.kind === kind), count: add((g) => g.count, (g) => g.kind === kind) });
  const moneyIn = add((g) => g.amount);
  const fees = add((g) => g.fees);
  const cost = costs.reduce((x, c) => x + c.amount, 0);
  return {
    groups,
    moneyIn,
    fees,
    feesMissing: add((g) => g.noFee, (g) => g.kind !== 'university'),
    refunds: refunds[0],
    payouts: payouts[0],
    costs,
    cost,
    moneyOut: payouts[0].amount + cost,
    leftOver: moneyIn - fees - refunds[0].amount - payouts[0].amount - cost,
    students: of('student'),
    schools: { ...of('school'), seats: add((g) => g.seats, (g) => g.kind === 'school'), people: add((g) => g.people, (g) => g.kind === 'school') },
    universities: of('university'),
  };
}
/** The Lagos date, "2026-12-23". */
const day = (d: Date) => lagos(d).toISOString().slice(0, 10);

/* ----------------------------- how long plans last ----------------------------- */

type Term = { plan: string; reference: string; from: Date; to: Date };
/** Each payment adds its months to the end of the one before it, or starts on the day it was paid. */
export function termsOf(rows: { plan: string; reference: string; paidAt: Date }[]): Term[] {
  const out: Term[] = [];
  for (const r of [...rows].sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime())) {
    const months = PLAN_MONTHS[r.plan];
    if (!months) continue;
    const last = out[out.length - 1];
    const from = last && last.to.getTime() > r.paidAt.getTime() ? last.to : r.paidAt;
    out.push({ plan: r.plan, reference: r.reference, from, to: addMonths(from, months) });
  }
  return out;
}

async function paidTerms(where: string, ...args: unknown[]) {
  const rows = await q<{ personId: string; plan: string; reference: string; paidAt: string }>(
    `${PAY} SELECT "personId", "plan", "reference", ${TS('paidAt')} FROM pay WHERE "kind" = 'student' AND "state" IN ('paid', 'part_refunded') AND "personId" <> 'deleted-student' AND ${where}`,
    ...args,
  );
  const people = new Map<string, { plan: string; reference: string; paidAt: Date }[]>();
  for (const r of rows) people.set(r.personId, [...(people.get(r.personId) || []), { plan: r.plan, reference: r.reference, paidAt: new Date(r.paidAt) }]);
  return new Map([...people].map(([id, list]) => [id, termsOf(list)]));
}

async function plansNow(now: Date) {
  const [counts, terms] = await Promise.all([
    q<{ paid: number; school: number; ending: number }>(
      `SELECT COUNT(*) FILTER (WHERE "payment_plan"::text <> 'SCHOOL_PARTNER')::int AS "paid", COUNT(*) FILTER (WHERE "payment_plan"::text = 'SCHOOL_PARTNER')::int AS "school",
         COUNT(*) FILTER (WHERE "payment_plan"::text <> 'SCHOOL_PARTNER' AND "payment_plan_expires_at" < $2::text::timestamp)::int AS "ending"
       FROM "User" WHERE "payment_plan" IS NOT NULL AND "payment_plan"::text <> 'BASIC_ONETIME' AND "payment_plan_expires_at" > $1::text::timestamp`,
      now.toISOString(),
      new Date(now.getTime() + 14 * DAY).toISOString(),
    ),
    paidTerms(`"paidAt" > $1::text::timestamp`, new Date(now.getTime() - 800 * DAY).toISOString()),
  ]);
  let ended = 0;
  let again = 0;
  for (const list of terms.values()) {
    // The last time this student's paid time ran out in the past 30 days, and whether more was bought.
    const i = list.map((t) => t.to.getTime() <= now.getTime() && t.to.getTime() > now.getTime() - 30 * DAY).lastIndexOf(true);
    if (i < 0) continue;
    ended++;
    if (list[i + 1]) again++;
  }
  return { running: counts[0].paid + counts[0].school, paid: counts[0].paid, school: counts[0].school, ending: counts[0].ending, ended, again };
}

/** The date a student's paid time should end once a refunded payment no longer counts. Null when it is already right. */
async function endWithout(p: Pay) {
  if (p.kind !== 'student' || p.state !== 'refunded' || p.planEndedAt || !p.personId || p.personId === 'deleted-student' || !PLAN_MONTHS[p.plan || '']) return null;
  const u = await db.user.findUnique({ where: { id: p.personId }, select: { payment_plan: true, payment_plan_expires_at: true } });
  const now = Date.now();
  if (!u?.payment_plan || !PLAN_MONTHS[u.payment_plan] || !u.payment_plan_expires_at || u.payment_plan_expires_at.getTime() <= now) return null;
  const terms = (await paidTerms(`"personId" = $1`, p.personId)).get(p.personId) || [];
  const last = terms[terms.length - 1];
  const left = last && last.to.getTime() > now ? last : null;
  if (left && u.payment_plan_expires_at.getTime() <= left.to.getTime() + DAY) return null;
  return { keep: left };
}

/* ----------------------------- overview ----------------------------- */

const opened = new Map<string, number>();
/** Opening Finance is written down at most once an hour per person. */
function noteOpened(actor: Actor) {
  if (Date.now() - (opened.get(actor.id) || 0) < 60 * 60 * 1000) return;
  opened.set(actor.id, Date.now());
  void logActivity(actor, { area: 'Finance', summary: 'opened Finance', link: '/admin/finance' });
}
const note = (actor: Actor, summary: string, link = '/admin/finance', targetId?: string) => logActivity(actor, { area: 'Finance', summary, link, targetId });
const openPay = (reference: string) => `/admin/finance?tab=payments&payment=${encodeURIComponent(reference)}`;

async function partnersNow(actor: Actor) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { adminListPartnersService } = require('../partnerService');
  const r = await adminListPartnersService(actor);
  return ((r.data?.partners || []) as any[]).map((p) => ({ id: p.id as string, name: p.name as string, active: !!p.active, earned: p.earned as number, paidOut: p.paidOut as number, owed: p.balance as number }));
}

/** Older ones stay in Payments, under their status, so this list holds only what can still be put right. */
const recent = (days: number) => `"startedAt" > (NOW() AT TIME ZONE 'UTC') - INTERVAL '${days} days'`;

async function needsYou(actor: Actor) {
  const [stuck, unmatched, waiting, refunded, uni, partners] = await Promise.all([
    q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE "state" = 'stuck' AND ${recent(120)} ORDER BY "startedAt" DESC LIMIT 20`),
    q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE "state" = 'unmatched' AND ${recent(60)} ORDER BY "startedAt" DESC LIMIT 20`),
    q<{ n: number }>(`${PAY} SELECT COUNT(*)::int AS "n" FROM pay WHERE "state" = 'waiting' AND "startedAt" < (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 hour'`),
    q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE "state" = 'refunded' AND "kind" = 'student' AND "planEndedAt" IS NULL AND "refundedAt" > (NOW() AT TIME ZONE 'UTC') - INTERVAL '400 days' ORDER BY "refundedAt" DESC LIMIT 100`),
    q<{ universityId: string; name: string; plan: string; price: number }>(
      `SELECT p."universityId", u."name", p."plan", p."priceNaira"::float8 AS "price" FROM "uni_plans" p JOIN "partner_universities" u ON u."id" = p."universityId" WHERE p."status" = 'REQUESTED' ORDER BY p."createdAt" LIMIT 10`,
    ),
    partnersNow(actor),
  ]);
  const still: Pay[] = [];
  for (const p of refunded) if (await endWithout(p)) still.push(p);
  const owed = partners.filter((p) => p.owed > 0);
  return {
    stuck: stuck.map(present),
    unmatched: unmatched.map(present),
    refundedPlanOn: still.map(present),
    waiting: waiting[0].n,
    universities: uni.map((u) => ({ id: u.universityId, name: u.name, plan: (UNI_PLAN[u.plan] || u.plan).replace(/ plan$/, ''), amount: u.price })),
    partnersOwed: { count: owed.length, amount: owed.reduce((x, p) => x + p.owed, 0) },
  };
}

async function byMonth(now: Date) {
  const n = lagos(now);
  const [y, m] = [n.getUTCFullYear(), n.getUTCMonth()];
  const rows = await q<{ month: string; kind: string; amount: number }>(
    `${PAY} SELECT to_char("paidAt" + INTERVAL '1 hour', 'YYYY-MM') AS "month", "kind", SUM("amount")::float8 AS "amount" FROM pay WHERE ${GOT} AND "paidAt" >= $1::text::timestamp GROUP BY 1, 2`,
    at(y, m - 5).toISOString(),
  );
  return Array.from({ length: 6 }, (_x, i) => {
    const d = new Date(Date.UTC(y, m - 5 + i, 1));
    const key = monthKey(d.getUTCFullYear(), d.getUTCMonth());
    const of = (kind: string) => rows.find((r) => r.month === key && r.kind === kind)?.amount || 0;
    return { month: key, label: SHORT[d.getUTCMonth()], students: of('student'), schools: of('school'), universities: of('university') };
  });
}

/** Each student counts once, by the best thing that happened to their payments in the period. */
async function checkout(s: Span) {
  const rows = await q<{ best: number; n: number }>(
    `${PAY} SELECT "best"::int AS "best", COUNT(*)::int AS "n" FROM (
       SELECT "personId", MIN(CASE WHEN "state" IN ('paid', 'part_refunded', 'refunded', 'stuck') THEN 1 WHEN "state" = 'waiting' THEN 2 WHEN "state" = 'failed' THEN 3 ELSE 4 END) AS "best"
       FROM pay WHERE "kind" = 'student' AND "startedAt" >= $1::text::timestamp AND "startedAt" < $2::text::timestamp GROUP BY 1) x GROUP BY 1`,
    s.from.toISOString(),
    s.to.toISOString(),
  );
  const of = (b: number) => rows.find((r) => r.best === b)?.n || 0;
  return { opened: rows.reduce((x, r) => x + r.n, 0), paid: of(1), waiting: of(2), failed: of(3), left: of(4) };
}

export async function financeOverviewService(actor: Actor, query: Record<string, unknown>) {
  await ensureFinanceTables();
  const sync = await freshen();
  await addRepeats();
  noteOpened(actor);
  const p = periodOf(query.period);
  const now = new Date();
  const [t, prev, needs, months, funnel, plans, bank] = await Promise.all([totals(p.now), p.before ? totals(p.before) : null, needsYou(actor), byMonth(now), checkout(p.now), plansNow(now), bankPayments()]);
  const group = (plan: string) => t.groups.filter((g) => g.kind === 'student' && g.plan === plan).reduce((x, g) => ({ amount: x.amount + g.amount, count: x.count + g.count }), { amount: 0, count: 0 });
  const older = t.groups.filter((g) => g.kind === 'student' && !['YEARLY', 'QUARTERLY'].includes(g.plan)).reduce((x, g) => ({ amount: x.amount + g.amount, count: x.count + g.count }), { amount: 0, count: 0 });
  return ok({
    period: { key: p.key, label: p.now.label },
    sync,
    tiles: {
      moneyIn: t.moneyIn,
      change: p.before && prev ? { label: p.before.label, before: prev.moneyIn } : null,
      fees: t.fees,
      feesMissing: t.feesMissing,
      refunds: t.refunds.amount,
      refundCount: t.refunds.count,
      partners: t.payouts.amount,
      costs: t.cost,
      moneyOut: t.moneyOut,
      leftOver: t.leftOver,
    },
    needs,
    months,
    sources: { yearly: group('YEARLY'), quarterly: group('QUARTERLY'), older, seats: { amount: t.schools.amount, seats: t.schools.seats, schools: t.schools.people }, universities: t.universities, total: t.moneyIn },
    checkout: funnel,
    plans,
    bank,
  });
}

/** Students whose paid plan ends in the next 14 days, soonest first. */
export async function endingSoonService() {
  const now = new Date();
  const rows = await db.user.findMany({
    where: { payment_plan: { in: ['QUARTERLY', 'YEARLY', 'LOCAL_MONTHLY', 'GLOBAL_MONTHLY'] as any }, payment_plan_expires_at: { gt: now, lt: new Date(now.getTime() + 14 * DAY) } },
    orderBy: { payment_plan_expires_at: 'asc' },
    take: 200,
    select: { id: true, firstname: true, lastname: true, email: true, payment_plan: true, payment_plan_expires_at: true },
  });
  return ok(rows.map((u) => ({ id: u.id, name: `${u.firstname || ''} ${u.lastname || ''}`.trim() || u.email, email: u.email, plan: PLAN[u.payment_plan as string], endsAt: u.payment_plan_expires_at })));
}

/* ----------------------------- payments ----------------------------- */

const STATUS: Record<string, string[]> = { paid: ['paid', 'part_refunded'], waiting: ['waiting'], stuck: ['stuck'], refunded: ['refunded', 'part_refunded'], not_paid: ['failed', 'left'], unmatched: ['unmatched'] };
const KIND: Record<string, string> = { quarterly: `"plan" = 'QUARTERLY'`, yearly: `"plan" = 'YEARLY'`, older: `"kind" = 'student' AND "plan" NOT IN ('QUARTERLY', 'YEARLY')`, school: `"kind" = 'school'`, university: `"kind" = 'university'` };

function filterOf(f: Record<string, unknown>) {
  const p = periodOf(f.period);
  const args: unknown[] = [p.now.from.toISOString(), p.now.to.toISOString()];
  const parts = [`COALESCE("paidAt", "startedAt") >= $1::text::timestamp`, `COALESCE("paidAt", "startedAt") < $2::text::timestamp`];
  if (typeof f.type === 'string' && Object.hasOwn(KIND, f.type)) parts.push(KIND[f.type]);
  if (typeof f.status === 'string' && Object.hasOwn(STATUS, f.status)) parts.push(`"state" IN (${STATUS[f.status].map((s) => `'${s}'`).join(', ')})`);
  if (f.channel === 'card') parts.push(`"channel" = 'card'`);
  if (f.channel === 'transfer') parts.push(`"channel" IN ('bank_transfer', 'bank', 'dedicated_nuban')`);
  if (typeof f.search === 'string' && f.search.trim()) {
    args.push(`%${f.search.trim().slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    parts.push(`("who" ILIKE $${args.length} OR "email" ILIKE $${args.length} OR "reference" ILIKE $${args.length})`);
  }
  return { where: parts.join(' AND '), args, period: p };
}

const PAGE = 20;
export async function financePaymentsService(actor: Actor, query: Record<string, unknown>) {
  await ensureFinanceTables();
  const sync = await freshen(3000);
  noteOpened(actor);
  const f = filterOf(query);
  const page = Math.max(1, Math.min(10000, Math.floor(Number(query.page)) || 1));
  const [rows, total] = await Promise.all([
    q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE ${f.where} ORDER BY COALESCE("paidAt", "startedAt") DESC, "reference" LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, ...f.args),
    q<{ n: number }>(`${PAY} SELECT COUNT(*)::int AS "n" FROM pay WHERE ${f.where}`, ...f.args),
  ]);
  return ok({ rows: rows.map(present), total: total[0].n, page, pageSize: PAGE, period: { key: f.period.key, label: f.period.now.label }, sync });
}

async function one(reference: unknown): Promise<Pay | null> {
  if (typeof reference !== 'string' || !reference || reference.length > 200) return null;
  await ensureFinanceTables();
  return (await q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE "reference" = $1 LIMIT 1`, reference))[0] || null;
}

async function partnerOf(p: Pay) {
  if (p.kind !== 'student' || !p.personId) return null;
  const link = await db.partnerReferral.findUnique({ where: { userId: p.personId } }).catch(() => null);
  if (!link) return null;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { partnerEarningFor } = require('../partnerService');
  const partner = await db.referralPartner.findUnique({ where: { id: link.partnerId }, select: { id: true, name: true } });
  const e = partner ? await partnerEarningFor(partner.id, p.reference) : null;
  return partner ? { id: partner.id, name: partner.name, share: e?.share ?? 0, status: e?.status ?? null } : null;
}

export async function financePaymentService(_actor: Actor, reference: string) {
  const p = await one(reference);
  if (!p) return fail(404, 'Payment not found.');
  const uni = p.kind === 'university' ? await db.uniPlan.findUnique({ where: { id: p.reference.slice(4) } }) : null;
  return ok({
    ...present(p),
    email: p.email,
    personId: p.personId,
    paidBy: p.paidBy === 'parent' ? 'parent' : 'student',
    card: p.card,
    last4: p.last4,
    fees: p.fees,
    refunded: p.refunded,
    refundedAt: p.refundedAt,
    startedAt: p.startedAt,
    paidAt: p.paidAt,
    foundAt: p.foundAt,
    planEndedAt: p.planEndedAt,
    transferReference: uni?.reference ?? null,
    partner: await partnerOf(p),
    planStillOn: !!(await endWithout(p)),
    canReceipt: p.kind === 'student' && ['paid', 'part_refunded'].includes(p.state) && p.personId !== 'deleted-student',
  });
}

/* ----------------------------- putting a payment right ----------------------------- */

/** Paystack has the money: switch the plan on, or make the school's code. Asks Paystack again first. */
async function finishPayment(p: Pay): Promise<{ done: boolean; message: string }> {
  if (p.kind === 'school') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { fulfilSeatPurchase } = require('../partnerSchoolService');
    const r = await fulfilSeatPurchase(p.reference, Math.round((await paidAmount(p.reference)) * 100));
    return { done: !!r.ok, message: r.message };
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { verifySubscriptionPaymentService } = require('../monthlyPaymentService');
  const r = await verifySubscriptionPaymentService(p.reference, 'charge.success');
  return { done: !!r?.ok, message: r?.message || '' };
}
const paidAmount = async (reference: string) => (await q<{ a: number }>(`SELECT "amount" AS "a" FROM "finance_payments" WHERE "reference" = $1 AND "status" = 'success'`, reference))[0]?.a || 0;

export async function switchOnService(actor: Actor, reference: string) {
  const p = await one(reference);
  if (!p || (p.kind !== 'student' && p.kind !== 'school')) return fail(404, 'Payment not found.');
  if (p.state === 'paid') return ok({ state: 'paid' }, p.kind === 'school' ? 'The code is already made.' : 'The plan is already on.');
  const said = await checkOne(reference);
  if (said === null) return fail(502, 'We could not reach Paystack. Please try again in a moment.');
  if (said !== 'success') return fail(409, 'Paystack says this payment has not gone through, so the plan stays off.');
  const r = await finishPayment(p);
  if (!r.done) return fail(409, /does not match/i.test(r.message) ? 'The amount paid is less than the price, so the plan stays off. Refund it in Paystack or ask for the rest.' : 'The plan could not be switched on. Please try again.');
  await note(actor, p.kind === 'school' ? `made the seat code for ${p.who}'s payment of ${naira(p.amount)}` : `switched on ${p.who}'s ${forLabel(p)} after a payment of ${naira(p.amount)}`, openPay(reference), reference);
  return ok({ state: 'paid' }, p.kind === 'school' ? `The code for ${p.who} is ready.` : `${p.who}'s plan is on.`);
}

/** Asks Paystack what happened. A payment that went through switches its plan on, as Paystack's own notice does. */
async function look(p: Pay): Promise<'on' | 'waiting' | 'not_paid' | 'unknown' | 'same' | 'stuck'> {
  const said = await checkOne(p.reference);
  if (said === null) return 'unknown';
  if (said === 'success') {
    if (!['waiting', 'failed', 'left', 'stuck'].includes(p.state)) return 'same';
    return (await finishPayment(p)).done ? 'on' : 'stuck';
  }
  return ['failed', 'abandoned', 'reversed'].includes(said) ? 'not_paid' : 'waiting';
}

export async function checkPaymentService(actor: Actor, reference: string) {
  const p = await one(reference);
  if (!p || p.kind === 'university') return fail(404, 'Payment not found.');
  const r = await look(p);
  if (r === 'unknown') return fail(502, 'We could not reach Paystack. Please try again in a moment.');
  if (r === 'on') await note(actor, `checked a payment with Paystack, which switched on ${p.who}'s ${forLabel(p)}`, openPay(reference), reference);
  const said = {
    on: p.kind === 'school' ? 'It went through. The code is ready.' : 'It went through. The plan is now on.',
    waiting: 'Paystack is still waiting for this payment.',
    not_paid: 'Paystack says this was not paid.',
    stuck: 'Paystack has the money, but the plan is not on. Use Switch on plan.',
    same: 'This matches Paystack.',
  }[r];
  return ok({ result: r }, said);
}

export async function checkWaitingService(actor: Actor) {
  await ensureFinanceTables();
  const rows = await q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE "state" = 'waiting' AND "startedAt" < (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 hour' ORDER BY "startedAt" DESC LIMIT 25`);
  const n = { on: 0, waiting: 0, not_paid: 0, unknown: 0, same: 0, stuck: 0 };
  for (const p of rows) n[await look(p)]++;
  if (rows.length && n.unknown === rows.length) return fail(502, 'We could not reach Paystack. Please try again in a moment.');
  if (n.on) await note(actor, `checked waiting payments with Paystack, which switched on ${n.on} ${n.on === 1 ? 'plan' : 'plans'}`);
  const bits = [n.on && `${n.on} went through and ${n.on === 1 ? 'is' : 'are'} on`, n.waiting + n.unknown && `${n.waiting + n.unknown} still waiting`, n.not_paid && `${n.not_paid} not paid`, n.stuck && `${n.stuck} paid with the plan not on`].filter(Boolean);
  return ok(n, bits.length ? `${bits.join(', ')}.` : 'No payments are waiting.');
}

export async function resendReceiptService(actor: Actor, reference: string) {
  const p = await one(reference);
  if (!p || p.kind !== 'student' || !p.personId) return fail(404, 'Payment not found.');
  if (!['paid', 'part_refunded'].includes(p.state)) return fail(409, 'There is no receipt to send, because this payment is not complete.');
  const u = await db.user.findUnique({ where: { id: p.personId }, select: { email: true, firstname: true, lastname: true, payment_plan: true, payment_plan_expires_at: true } });
  if (!u || p.personId === 'deleted-student') return fail(409, 'This student no longer has an account.');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { sendMail } = require('../mailServices');
  const names: Record<string, string> = { YEARLY: 'Full Year Access Plan (12 months)', QUARTERLY: 'Quarterly Access Plan (3 months)' };
  const sent = await sendMail({
    from: 'AlignTraits <no-reply@aligntraits.com>',
    recipients: [u.email],
    subject: 'Payment Successful - AlignTraits',
    templateName: 'payment-successful-email',
    templateInfo: { name: `${u.firstname} ${u.lastname}`, transactionReference: p.reference, planType: names[p.plan || ''] || PLAN[p.plan || ''], expiresAt: u.payment_plan === p.plan ? u.payment_plan_expires_at : null, host: process.env.WEBSITE_URL || 'https://aligntraits.com' },
  }).catch((e: any) => ({ error: e }));
  if (sent?.error || sent?.ok === false) return fail(502, 'The receipt could not be sent. Please try again.');
  await note(actor, `sent ${p.who}'s receipt again`, openPay(reference), reference);
  return ok(null, `Receipt sent to ${u.email}.`);
}

/** Takes back the time a refunded payment bought. */
async function takeBack(p: Pay) {
  const e = await endWithout(p);
  if (e && p.personId) await db.user.update({ where: { id: p.personId }, data: { payment_plan: (e.keep ? e.keep.plan : null) as any, payment_plan_expires_at: e.keep ? e.keep.to : new Date() } });
  await db.$executeRawUnsafe(`UPDATE "finance_payments" SET "planEndedAt" = CURRENT_TIMESTAMP WHERE "reference" = $1 AND "planEndedAt" IS NULL`, p.reference);
  return e;
}

/** Google Play refunds happen at Google, often by the student, so no one here presses End plan (24 Dec 2026). */
export async function endAfterGoogleRefund(reference: string) {
  const p = await one(reference);
  if (p && p.kind === 'student' && p.state === 'refunded' && !p.planEndedAt) await takeBack(p);
}

/** After a full refund in Paystack: takes back the time that payment bought. Time from other payments stays. */
export async function endPlanService(actor: Actor, reference: string) {
  const p = await one(reference);
  if (!p || p.kind !== 'student' || !p.personId) return fail(404, 'Payment not found.');
  if (p.state !== 'refunded') return fail(409, 'A plan can be ended here only after the payment is refunded in full.');
  const e = await takeBack(p);
  if (!e) return ok(null, 'This plan has already ended.');
  await note(actor, `ended ${p.who}'s ${forLabel(p)} after a refund of ${naira(p.refunded)}`, openPay(reference), reference);
  return ok(null, e.keep ? `The refunded time is removed. Another payment keeps the plan on until ${dayLabel(e.keep.to, true)}.` : 'The plan has ended.');
}

/* ----------------------------- costs ----------------------------- */

type Cost = { id: string; seriesId: string; what: string; type: string; amount: number; paidOn: string; repeats: boolean; dayOfMonth: number };
const COST = `"id", "seriesId", "what", "type", "amount", to_char("paidOn", 'YYYY-MM-DD') AS "paidOn", "repeats", "dayOfMonth"`;

/** Adds this month's copy of each repeating cost once its day comes. Safe to run any number of times. */
export async function addRepeats(now = new Date()) {
  await ensureFinanceTables();
  const today = day(now);
  const latest = await q<Cost & { stopped: boolean }>(`SELECT DISTINCT ON ("seriesId") ${COST}, "deletedAt" IS NOT NULL AS "stopped" FROM "finance_costs" ORDER BY "seriesId", "paidOn" DESC`);
  for (const c of latest) {
    if (!c.repeats || c.stopped) continue;
    let [y, m] = c.paidOn.split('-').map(Number);
    for (let i = 0; i < 60; i++) {
      m += 1;
      if (m > 12) (m = 1), (y += 1);
      const next = `${y}-${String(m).padStart(2, '0')}-${String(cap(y, m - 1, c.dayOfMonth)).padStart(2, '0')}`;
      if (next > today) break;
      await db.$executeRawUnsafe(
        `INSERT INTO "finance_costs" ("id", "seriesId", "what", "type", "amount", "paidOn", "repeats", "dayOfMonth", "addedById", "addedByName")
         SELECT $1, "seriesId", "what", "type", "amount", $2::text::date, true, "dayOfMonth", "addedById", "addedByName" FROM "finance_costs" WHERE "id" = $3 ON CONFLICT DO NOTHING`,
        crypto.randomUUID(),
        next,
        c.id,
      );
    }
  }
}

function costFrom(body: Record<string, unknown>) {
  const what = typeof body.what === 'string' ? body.what.trim().replace(/\s+/g, ' ').slice(0, 120) : '';
  const amount = Math.round(Number(String(body.amount ?? '').replace(/[₦,\s]/g, '')));
  const paidOn = typeof body.paidOn === 'string' ? body.paidOn : '';
  const real = /^\d{4}-\d{2}-\d{2}$/.test(paidOn) && !Number.isNaN(Date.parse(`${paidOn}T00:00:00Z`)) && new Date(`${paidOn}T00:00:00Z`).toISOString().slice(0, 10) === paidOn;
  const fields: Record<string, string> = {};
  if (what.length < 2) fields.what = 'Say what the cost was for.';
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) fields.amount = 'Enter the amount in naira.';
  if (!real || paidOn < '2023-01-01') fields.paidOn = 'Enter the date you paid.';
  else if (paidOn > day(new Date())) fields.paidOn = 'Enter a date that has passed.';
  if (!(COST_TYPES as readonly string[]).includes(String(body.type))) fields.type = 'Choose a type.';
  return { value: { what, amount, paidOn, type: String(body.type), repeats: body.repeats === true }, fields };
}

export async function addCostService(actor: Actor, body: Record<string, unknown>) {
  await ensureFinanceTables();
  const { value: v, fields } = costFrom(body);
  if (Object.keys(fields).length) return fail(400, Object.values(fields)[0], { fields });
  const id = crypto.randomUUID();
  await db.$executeRawUnsafe(
    `INSERT INTO "finance_costs" ("id", "seriesId", "what", "type", "amount", "paidOn", "repeats", "dayOfMonth", "addedById", "addedByName") VALUES ($1, $1, $2, $3, $4::text::int, $5::text::date, $6::boolean, $7::text::int, $8, $9)`,
    id, v.what, v.type, String(v.amount), v.paidOn, v.repeats, v.paidOn.slice(8), actor.id, `${actor.firstname || ''} ${actor.lastname || ''}`.trim() || 'Super admin',
  );
  await addRepeats();
  await note(actor, `added the cost "${v.what}", ${naira(v.amount)}${v.repeats ? ' every month' : ''}`, '/admin/finance?tab=money-out', id);
  return ok({ id }, 'Cost added.');
}

export async function editCostService(actor: Actor, id: string, body: Record<string, unknown>) {
  await ensureFinanceTables();
  const old = (await q<Cost>(`SELECT ${COST} FROM "finance_costs" WHERE "id" = $1 AND "deletedAt" IS NULL`, id))[0];
  if (!old) return fail(404, 'Cost not found.');
  const { value: v, fields } = costFrom(body);
  if (Object.keys(fields).length) return fail(400, Object.values(fields)[0], { fields });
  if (v.paidOn.slice(0, 7) !== old.paidOn.slice(0, 7)) {
    const clash = await q(`SELECT 1 FROM "finance_costs" WHERE "seriesId" = $1 AND "id" <> $2 AND to_char("paidOn", 'YYYY-MM') = $3`, old.seriesId, id, v.paidOn.slice(0, 7));
    if (clash.length) return fail(409, 'This cost is already recorded for that month.', { fields: { paidOn: 'Already recorded for that month.' } });
  }
  await db.$executeRawUnsafe(`UPDATE "finance_costs" SET "what" = $2, "type" = $3, "amount" = $4::text::int, "paidOn" = $5::text::date, "dayOfMonth" = CASE WHEN "paidOn" = $5::text::date THEN "dayOfMonth" ELSE $6::text::int END WHERE "id" = $1`, id, v.what, v.type, String(v.amount), v.paidOn, v.paidOn.slice(8));
  // Repeating belongs to the whole series, so it can be stopped from any month.
  await db.$executeRawUnsafe(`UPDATE "finance_costs" SET "repeats" = $2::boolean WHERE "seriesId" = $1`, old.seriesId, v.repeats);
  await addRepeats();
  await note(actor, `changed the cost "${v.what}"${old.amount !== v.amount ? ` from ${naira(old.amount)} to ${naira(v.amount)}` : ''}${old.repeats !== v.repeats ? (v.repeats ? ', now every month' : ', no longer every month') : ''}`, '/admin/finance?tab=money-out', id);
  return ok({ id }, 'Cost saved.');
}

export async function deleteCostService(actor: Actor, id: string) {
  await ensureFinanceTables();
  const old = (await q<Cost>(`SELECT ${COST} FROM "finance_costs" WHERE "id" = $1 AND "deletedAt" IS NULL`, id))[0];
  if (!old) return fail(404, 'Cost not found.');
  await db.$executeRawUnsafe(`UPDATE "finance_costs" SET "deletedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`, id);
  await note(actor, `deleted the cost "${old.what}", ${naira(old.amount)}`, '/admin/finance?tab=money-out', id);
  return ok(null, 'Cost deleted.');
}

/* ----------------------------- money out ----------------------------- */

async function allySpend() {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const store = require('../automation/store');
  const [s, spent] = await Promise.all([store.getSettings(), store.spendSince(store.monthStart())]);
  return { spent: spent as number, budget: s.budgetUsd as number };
}

export async function moneyOutService(actor: Actor, query: Record<string, unknown>) {
  await addRepeats();
  noteOpened(actor);
  const p = periodOf(query.period);
  const [payouts, costs, partners, ally] = await Promise.all([
    q<{ amount: number; count: number }>(`SELECT COALESCE(SUM("amount"), 0)::float8 AS "amount", COUNT(*)::int AS "count" FROM "partner_payouts" WHERE "paidOn" >= $1::text::timestamp AND "paidOn" < $2::text::timestamp`, p.now.from.toISOString(), p.now.to.toISOString()),
    q<Cost>(`SELECT ${COST} FROM "finance_costs" WHERE "deletedAt" IS NULL AND "paidOn" >= $1::text::date AND "paidOn" < $2::text::date ORDER BY "paidOn" DESC, "createdAt" DESC`, day(p.now.from), day(p.now.to)),
    partnersNow(actor),
    allySpend().catch(() => null),
  ]);
  const cost = costs.reduce((x, c) => x + c.amount, 0);
  const owed = partners.filter((x) => x.owed > 0);
  return ok({
    period: { key: p.key, label: p.now.label },
    total: payouts[0].amount + cost,
    payouts: payouts[0],
    owed: { amount: owed.reduce((x, o) => x + o.owed, 0), count: owed.length },
    partners: partners.filter((x) => x.earned > 0 || x.paidOut > 0).sort((a, b) => b.owed - a.owed || b.earned - a.earned),
    partnerCount: partners.length,
    costs: costs.map(({ seriesId: _s, dayOfMonth: _d, ...c }) => c),
    costTotal: cost,
    ally,
  });
}

/* ----------------------------- monthly statements ----------------------------- */

async function firstMonth() {
  const r = await q<{ d: string | null }>(
    `${PAY} SELECT to_char(LEAST((SELECT MIN("paidAt") FROM pay WHERE ${GOT}), (SELECT MIN("paidOn")::timestamp FROM "finance_costs" WHERE "deletedAt" IS NULL), (SELECT MIN("paidOn") FROM "partner_payouts")) + INTERVAL '1 hour', 'YYYY-MM') AS "d"`,
  );
  return r[0]?.d || null;
}

export async function statementMonthsService() {
  await ensureFinanceTables();
  await freshen(3000);
  const n = lagos(new Date());
  const now = monthKey(n.getUTCFullYear(), n.getUTCMonth());
  const first = (await firstMonth()) || now;
  const months: { month: string; label: string; finished: boolean }[] = [];
  for (let i = 0; i < 60; i++) {
    const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - i, 1));
    const key = monthKey(d.getUTCFullYear(), d.getUTCMonth());
    if (key < first) break;
    months.push({ month: key, label: `${LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`, finished: key < now });
  }
  return ok(months);
}

type Line = { label: string; amount: number; minus?: boolean };
async function statement(rawMonth: unknown) {
  const now = new Date();
  const n = lagos(now);
  if (typeof rawMonth !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(rawMonth) || rawMonth > monthKey(n.getUTCFullYear(), n.getUTCMonth())) return null;
  await addRepeats();
  const [y, m] = rawMonth.split('-').map(Number);
  const end = at(y, m);
  const finished = end.getTime() <= now.getTime();
  const to = finished ? end : at(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1);
  const t = await totals({ from: at(y, m - 1), to, label: '' });
  const plural = (c: number, one: string, many = `${one}s`) => `${c} ${c === 1 ? one : many}`;
  const inLines: Line[] = [
    { label: `Student plans, ${plural(t.students.count, 'payment')}`, amount: t.students.amount },
    { label: `School seats, ${plural(t.schools.count, 'payment')}`, amount: t.schools.amount },
    { label: `University plans, ${plural(t.universities.count, 'payment')}`, amount: t.universities.amount },
  ];
  const back: Line[] = [
    { label: 'Paystack fees', amount: t.fees, minus: true },
    { label: `Refunds, ${t.refunds.count}`, amount: t.refunds.amount, minus: true },
  ];
  const out: Line[] = [{ label: `Referral partners, ${plural(t.payouts.count, 'payout')}`, amount: t.payouts.amount, minus: true }, ...t.costs.map((c) => ({ label: c.type, amount: c.amount, minus: true }))];
  const last = lagos(new Date(to.getTime() - 1)).getUTCDate();
  return {
    month: rawMonth,
    title: `${LONG[m - 1]} ${y}`,
    range: last === 1 ? `1 ${LONG[m - 1]}` : `1 to ${last} ${LONG[m - 1]}`,
    finished,
    printed: dayLabel(now, true),
    in: inLines,
    totalIn: t.moneyIn,
    back,
    out,
    leftOver: t.leftOver,
    feesMissing: t.feesMissing,
  };
}

export async function statementService(actor: Actor, month: unknown) {
  await ensureFinanceTables();
  noteOpened(actor);
  const s = await statement(month);
  return s ? ok(s) : fail(404, 'There is no statement for that month.');
}

/* ----------------------------- CSV ----------------------------- */

/** One value for a CSV. Text that a spreadsheet would run as a formula gets a leading apostrophe. */
export const cell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(Math.round(v * 100) / 100);
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: unknown[][]) => `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
const STATE: Record<string, string> = { paid: 'Paid', part_refunded: 'Part refunded', refunded: 'Refunded', stuck: 'Paid, plan not on', waiting: 'Waiting', failed: 'Not paid', left: 'Not paid', unmatched: 'Not in our records' };
const stamp = (s: string | null) => (s ? lagos(new Date(s)).toISOString().slice(0, 16).replace('T', ' ') : '');

export async function exportPaymentsService(actor: Actor, query: Record<string, unknown>) {
  await ensureFinanceTables();
  const f = filterOf(query);
  const rows = await q<Pay>(`${PAY} SELECT ${COLS} FROM pay WHERE ${f.where} ORDER BY COALESCE("paidAt", "startedAt") DESC, "reference" LIMIT 50000`, ...f.args);
  const how = (c: string | null) => (c === 'card' ? 'Card' : c && /bank|nuban|transfer/.test(c) ? 'Bank transfer' : c || '');
  const text = csv([
    ['Started (Lagos)', 'Paid (Lagos)', 'Who', 'Email', 'For', 'Paid with', 'Amount', 'Currency', 'Paystack fee', 'Refunded', 'Status', 'Reference'],
    ...rows.map((p) => [stamp(p.startedAt), stamp(p.paidAt), p.who, p.email, p.kind === 'school' ? `School seats, ${p.seats}` : p.kind === 'university' ? `University, ${UNI_PLAN[p.plan || ''] || p.plan}` : forLabel(p), how(p.channel), p.amount, p.currency, p.fees, p.refunded, STATE[p.state], p.reference]),
  ]);
  await note(actor, `downloaded ${rows.length} ${rows.length === 1 ? 'payment' : 'payments'} as a CSV (${f.period.now.label})`);
  return ok({ csv: text, filename: `AlignTraits payments ${f.period.now.label}.csv`, count: rows.length });
}

export async function exportStatementService(actor: Actor, month: unknown) {
  await ensureFinanceTables();
  const s = await statement(month);
  if (!s) return fail(404, 'There is no statement for that month.');
  const line = (section: string) => (l: Line) => [section, l.label, l.minus ? -l.amount : l.amount];
  const text = csv([
    ['ALIGNTRAITS LIMITED', `Statement, ${s.title}`, s.finished ? s.range : `${s.range}, the month is not finished`],
    ['Section', 'Item', 'Naira'],
    ...s.in.map(line('Money in')),
    ['Money in', 'Total in', s.totalIn],
    ...s.back.map(line('Fees and refunds')),
    ...s.out.map(line('Money out')),
    ['Left over', 'Left over', s.leftOver],
  ]);
  await note(actor, `downloaded the ${s.title} statement`, '/admin/finance?tab=statements');
  return ok({ csv: text, filename: `AlignTraits statement ${s.title}.csv` });
}

/** Every night: read Paystack and add the day's repeating costs, so the page is ready in the morning. */
export async function nightly() {
  await syncPaystack();
  await addRepeats();
}

