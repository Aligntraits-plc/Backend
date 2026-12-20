import { db } from '../../config/db';
import { EXAM_FIELDS_SELECT } from '../studentInsights';
import { livePartnerCourses } from '../university/core';
import { rankingOf, schoolDataFor } from './admissionDataService';
import { hasJamb, paid, realExams, SCHOOL_TYPE, scoreCourses, yearOneCost } from './courseMatchService';
import { getPredicted } from './predictedResults';
import type { Tier } from './chance';

/*
  School tab: Explore courses (20 Dec 2026).
  GET /career/explore?q=&field=&state=&type=&maxCost=&tier=&partner=&sort=&page=

  Search every course we list. The student's chance shows on each one when they are
  subscribed and have results (real or predicted); otherwise each card says why not.
  Filters: field of study, state, university type, year one cost, my chance, partner only.
  Sort: chance (best chance first), cost (lowest first), ranking, name.
*/

const PAGE = 12;
const MAX_ROWS = 3000;
const TYPES: Record<string, string> = { federal: 'FEDERAL_UNIVERSITY', state: 'PUBLIC_UNIVERSITY', private: 'PRIVATE_UNIVERSITY' };
const TIERS: Tier[] = ['safety', 'realistic', 'reach'];
const SORTS = ['chance', 'cost', 'ranking', 'name'] as const;
type Sort = (typeof SORTS)[number];

const str = (v: unknown, max = 80) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v: unknown) => str(v, 200).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const initials = (name: string) =>
  name
    .replace(/\b(of|and|the|for)\b/gi, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

let fieldCache: { at: number; names: string[] } | null = null;
async function fieldNames() {
  if (fieldCache && Date.now() - fieldCache.at < 10 * 60_000) return fieldCache.names;
  const rows = await db.courseCategory.findMany({ select: { name: true }, orderBy: { name: 'asc' } });
  const names = [...new Set(rows.map((r) => r.name.trim()).filter(Boolean))];
  fieldCache = { at: Date.now(), names };
  return names;
}

let stateCache: { at: number; names: string[] } | null = null;
async function stateNames() {
  if (stateCache && Date.now() - stateCache.at < 10 * 60_000) return stateCache.names;
  const rows = await db.school.findMany({ select: { region: true }, distinct: ['region'] });
  const names = rows.map((r) => (r.region || '').trim()).filter(Boolean).sort((a, b) => a.localeCompare(b));
  stateCache = { at: Date.now(), names };
  return names;
}

export async function exploreCoursesService(me: { id: string }, query: Record<string, unknown>) {
  const q = str(query.q);
  const field = str(query.field, 120);
  const state = str(query.state);
  const types = list(query.type).map((t) => TYPES[t]).filter(Boolean);
  const maxCost = Number(query.maxCost) > 0 ? Math.round(Number(query.maxCost)) : null;
  const tiers = list(query.tier).filter((t): t is Tier => (TIERS as string[]).includes(t));
  const partnerOnly = query.partner === 'true' || query.partner === '1';
  const page = Math.max(1, Math.min(500, Math.floor(Number(query.page) || 1)));

  const [account, rows, fields, states] = await Promise.all([
    db.user.findUnique({ where: { id: me.id }, select: { payment_plan: true, payment_plan_expires_at: true } }),
    db.course.findMany({
      where: {
        AND: [
          q ? { OR: [{ title: { contains: q, mode: 'insensitive' as const } }, { university: { name: { contains: q, mode: 'insensitive' as const } } }] } : {},
          field ? { category: { name: { equals: field, mode: 'insensitive' as const } } } : {},
          state ? { university: { region: { equals: state, mode: 'insensitive' as const } } } : {},
          types.length ? { university: { schoolType: { in: types as any } } } : {},
        ],
      },
      select: {
        id: true,
        title: true,
        price: true,
        currency: true,
        acceptanceFee: true,
        acceptanceFeeCurrency: true,
        jambCutOffMark: true,
        duration: true,
        ...EXAM_FIELDS_SELECT,
        university: { select: { id: true, name: true, schoolType: true, region: true, logo: true } },
      },
      take: MAX_ROWS,
    }),
    fieldNames(),
    stateNames(),
  ]);
  const subscribed = paid(account);

  // Year one cost filter first: it needs no lookups.
  let pool = maxCost ? rows.filter((c) => {
    const y = yearOneCost(c);
    return y !== null && y <= maxCost;
  }) : rows;

  const [liveMap, dataMap, saved] = await Promise.all([
    livePartnerCourses(pool.map((c) => c.id)),
    schoolDataFor([...new Set(pool.map((c) => c.university.id))]),
    db.shortlistItem.findMany({ where: { userId: me.id }, select: { courseId: true, tier: true } }),
  ]);
  if (partnerOnly) pool = pool.filter((c) => liveMap.has(c.id));

  // The student's chance, only for subscribers with results.
  let results: 'real' | 'predicted' | null = null;
  const chanceOf = new Map<string, { tier: Tier; tierLabel: string; chance: number }>();
  if (subscribed && pool.length) {
    const real = await realExams(me.id);
    const predicted = hasJamb(real) ? null : await getPredicted(me.id);
    results = hasJamb(real) ? 'real' : predicted ? 'predicted' : null;
    if (results) {
      const scored = await scoreCourses(pool as any, results === 'real' ? real : null, predicted, '');
      for (const m of scored) chanceOf.set(m.courseId, { tier: m.tier, tierLabel: m.tierLabel, chance: m.chance });
    }
  }
  if (tiers.length && results) pool = pool.filter((c) => {
    const ch = chanceOf.get(c.id);
    return !!ch && tiers.includes(ch.tier);
  });

  const requested = str(query.sort) as Sort;
  const sort: Sort = SORTS.includes(requested) ? (requested === 'chance' && !results ? 'ranking' : requested) : results ? 'chance' : 'ranking';
  const rankOrder = (c: (typeof pool)[number]) => rankingOf(dataMap.get(c.university.id))?.order ?? 9999;
  const cost = (c: (typeof pool)[number]) => yearOneCost(c) ?? Number.MAX_SAFE_INTEGER;
  const sorted = [...pool].sort((a, b) => {
    if (sort === 'chance') return (chanceOf.get(b.id)?.chance ?? -1) - (chanceOf.get(a.id)?.chance ?? -1) || rankOrder(a) - rankOrder(b);
    if (sort === 'cost') return cost(a) - cost(b) || rankOrder(a) - rankOrder(b);
    if (sort === 'name') return a.title.localeCompare(b.title) || a.university.name.localeCompare(b.university.name);
    return rankOrder(a) - rankOrder(b) || a.title.localeCompare(b.title);
  });

  const savedTier = new Map(saved.map((s) => [s.courseId, s.tier as Tier]));
  const items = sorted.slice((page - 1) * PAGE, page * PAGE).map((c) => {
    const rank = rankingOf(dataMap.get(c.university.id));
    const ch = chanceOf.get(c.id);
    return {
      courseId: c.id,
      title: c.title,
      school: { id: c.university.id, name: c.university.name, initials: initials(c.university.name), logo: c.university.logo || null, type: SCHOOL_TYPE[c.university.schoolType] || '', state: c.university.region || null },
      ranking: rank ? { label: rank.label, source: rank.source } : null,
      yearOneCost: yearOneCost(c),
      partner: liveMap.has(c.id),
      saved: savedTier.get(c.id) || null,
      // locked: not subscribed; noResults: subscribed without results; notFit: results don't fit; ready: chance shown
      chance: !subscribed ? { state: 'locked' as const } : !results ? { state: 'noResults' as const } : ch ? { state: 'ready' as const, ...ch } : { state: 'notFit' as const },
    };
  });

  return {
    status: 200,
    ok: true,
    data: {
      total: sorted.length,
      page,
      pageSize: PAGE,
      sort,
      items,
      access: { subscribed, results },
      options: { fields, states, types: ['Federal', 'State', 'Private'], costs: [250000, 500000, 1000000] },
    },
  };
}
