import { db } from '../../config/db';
import { EXAM_FIELDS_SELECT } from '../studentInsights';

/*
  Every course, kept in memory (24 December 2026).

  Explore courses used to read the first 3,000 courses from the database on every visit. The
  site had 3,921 and now has more than 10,000, so UNILAG and UI could be missing until a student
  searched for them. All courses are now read once and kept, so Explore can count, filter and
  sort every one of them without asking the database for thousands of rows each time.

  Freshness: at most every 20 seconds we ask the database how many courses and schools there are
  and when one last changed. If anything moved, the list is read again (at most once a minute, so
  a bulk upload does not cause a reload for every batch).
*/

const load = (cursor?: string) =>
  db.course.findMany({
    select: {
      id: true,
      title: true,
      price: true,
      currency: true,
      acceptanceFee: true,
      acceptanceFeeCurrency: true,
      jambCutOffMark: true,
      duration: true,
      programLevel: true,
      // For the public search page's filters and order.
      scholarship: true,
      categoryId: true,
      updatedAt: true,
      ...EXAM_FIELDS_SELECT,
      category: { select: { name: true } },
      university: { select: { id: true, name: true, schoolType: true, region: true, country: true, websiteUrl: true, logo: true } },
    },
    orderBy: { id: 'asc' },
    take: PAGE,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
export type CatalogueCourse = Awaited<ReturnType<typeof load>>[number];

const PAGE = 2500;
const CHECK_MS = 20_000;
const RELOAD_MS = 60_000;

let rows: CatalogueCourse[] | null = null;
let stamp = '';
let loadedAt = 0;
let checkedAt = 0;
let working: Promise<CatalogueCourse[]> | null = null;

async function currentStamp() {
  const [c, s] = await Promise.all([
    db.course.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
    db.school.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }),
  ]);
  return [c._count._all, c._max.updatedAt?.getTime() || 0, s._count._all, s._max.updatedAt?.getTime() || 0].join('|');
}

async function readAll(newStamp: string) {
  // The same subject lists repeat on hundreds of courses, so equal texts and schools are kept once.
  const texts = new Map<string, string>();
  const schools = new Map<string, CatalogueCourse['university']>();
  const fields = new Map<string, CatalogueCourse['category']>();
  const all: CatalogueCourse[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await load(cursor);
    for (const c of page) {
      const row = c as Record<string, any>;
      for (const k of Object.keys(EXAM_FIELDS_SELECT)) {
        const v = row[k];
        if (typeof v !== 'string') continue;
        const kept = texts.get(v);
        if (kept === undefined) texts.set(v, v);
        else row[k] = kept;
      }
      if (!schools.has(c.university.id)) schools.set(c.university.id, c.university);
      c.university = schools.get(c.university.id)!;
      if (c.category) {
        if (!fields.has(c.category.name)) fields.set(c.category.name, c.category);
        c.category = fields.get(c.category.name)!;
      }
      all.push(c);
    }
    if (page.length < PAGE) break;
    cursor = page[page.length - 1].id;
  }
  rows = all;
  stamp = newStamp;
  loadedAt = Date.now();
  return all;
}

/** Every course on AlignTraits. Treat the rows as read only: they are shared by every request. */
export async function allCourses(): Promise<CatalogueCourse[]> {
  if (rows && Date.now() - checkedAt < CHECK_MS) return rows;
  if (rows && Date.now() - loadedAt < RELOAD_MS) return rows;
  if (working) return rows || working; // someone else is already reading: use what we have
  working = (async () => {
    try {
      const now = await currentStamp();
      checkedAt = Date.now();
      if (rows && now === stamp) return rows;
      return await readAll(now);
    } catch (e) {
      if (!rows) throw e;
      console.error('[catalogue] could not refresh the courses, using the last list', e);
      checkedAt = Date.now();
      return rows;
    } finally {
      working = null;
    }
  })();
  return working;
}
