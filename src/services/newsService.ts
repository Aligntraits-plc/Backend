import { db } from '../config/db';
import { ensureGrowthTables, runOnce } from './growthTables';
import { fail, isHttpUrl, ok } from './communityRules';
import { isAdmin } from './roles';

/*
  Education news in Community (approved 2 and 3 December 2026).

    - Approved sources are fetched every 6 hours (RSS or Atom). New headlines wait for an admin.
    - An admin writes or edits a short summary in AlignTraits' words, picks the topic
      (education, careers, tech) and publishes. Nothing goes live on its own: fake JAMB news
      is common and one wrong headline would hurt trust.
    - Students see the summary on AlignTraits and can open the full story on the source's
      site. We never copy the article; the source's teaser (excerpt) is shown to admins only.
    - The Community carousel shows up to 3 published items, the latest approved first: stories
      from the last 30 days, and anything approved in the last 14 days even when the story itself
      is older (26 Dec 2026: an approved story could stay hidden because of its own date).

  Tech sources carry a lot that has nothing to do with students, so their headlines are only
  kept when they mention schools, students, skills, jobs or careers.
*/

type AnyUser = { id: string; role: string; firstname?: string };

export const NEWS_TOPICS = ['education', 'careers', 'tech'] as const;
const FRESH_DAYS = 30;
const JUST_APPROVED_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const RELEVANT = /(school|student|universit|polytechnic|college|exam|jamb|waec|neco|utme|admission|scholarship|educat|teacher|learn|skill|career|job|intern|graduate|youth|talent|edtech|training|nysc)/i;

/* ----------------------------- Feed reading ----------------------------- */

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#8217;|&#8216;/g, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&#8211;|&#8212;/g, ', ')
    .replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
};

export type FeedItem = { title: string; url: string; excerpt: string; publishedAt: Date | null };

/** Reads RSS <item> or Atom <entry> blocks. Exported for tests. */
export function parseFeed(xml: string): FeedItem[] {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks
    .map((b) => {
      const atomLink = b.match(/<link[^>]*href="([^"]+)"/i)?.[1] || '';
      const url = (tag(b, 'link') || atomLink).trim();
      const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
      const when = date ? new Date(date) : null;
      return {
        title: tag(b, 'title').slice(0, 300),
        url,
        excerpt: (tag(b, 'description') || tag(b, 'summary')).slice(0, 600),
        publishedAt: when && !Number.isNaN(when.getTime()) ? when : null,
      };
    })
    .filter((i) => i.title && isHttpUrl(i.url));
}

async function fetchSource(src: { id: string; name: string; feedUrl: string; topic: string }) {
  try {
    const res = await fetch(src.feedUrl, { headers: { 'User-Agent': 'AlignTraits news reader (+https://aligntraits.com)' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`The feed answered ${res.status}`);
    const items = parseFeed(await res.text()).slice(0, 30);
    if (!items.length) throw new Error('No headlines found. Is this an RSS feed address?');
    let added = 0;
    for (const it of items) {
      if (src.topic === 'tech' && !RELEVANT.test(`${it.title} ${it.excerpt}`)) continue;
      if (it.publishedAt && Date.now() - it.publishedAt.getTime() > FRESH_DAYS * DAY) continue;
      const exists = await db.newsItem.findUnique({ where: { url: it.url }, select: { id: true } });
      if (exists) continue;
      await db.newsItem.create({ data: { sourceName: src.name, url: it.url, title: it.title, excerpt: it.excerpt, topic: src.topic, publishedAt: it.publishedAt } }).catch(() => undefined);
      added++;
    }
    await db.newsSource.update({ where: { id: src.id }, data: { lastFetchedAt: new Date(), lastError: null } });
    return added;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read the feed.';
    await db.newsSource.update({ where: { id: src.id }, data: { lastFetchedAt: new Date(), lastError: message.slice(0, 200) } }).catch(() => undefined);
    return 0;
  }
}

export async function fetchAllNews() {
  await ensureGrowthTables();
  await seedNews();
  const sources = await db.newsSource.findMany({ where: { active: true } });
  let added = 0;
  for (const s of sources) added += await fetchSource(s);
  return added;
}

/** Starts the 6-hourly fetch. Called once at server start. */
export function startNewsSchedule() {
  if (process.env.NEWS_FETCH === 'off') return;
  const run = () => fetchAllNews().catch((e) => console.error('News fetch failed:', e));
  setTimeout(run, 60 * 1000); // a minute after start, so start up stays quick
  setInterval(run, 6 * 60 * 60 * 1000);
}

/* ----------------------------- Seed data (runs once) ----------------------------- */

const STARTER_SOURCES = [
  { name: 'Punch, Education', feedUrl: 'https://punchng.com/topics/education/feed/', topic: 'education' },
  { name: 'The Nigeria Education News', feedUrl: 'https://thenigeriaeducationnews.com/feed/', topic: 'education' },
  { name: 'MySchoolGist', feedUrl: 'https://myschoolgist.com/feed/', topic: 'education' },
  { name: 'TechCabal', feedUrl: 'https://techcabal.com/feed/', topic: 'tech' },
];

// Real stories, checked on 3 December 2026, with summaries written for students.
const STARTER_NEWS = [
  {
    sourceName: 'Legit.ng',
    url: 'https://www.legit.ng/education/1741957-2027-wassce-registration-opens-waec-announces-hybrid-examination-format/',
    title: 'WAEC opens 2027 WASSCE registration for school candidates',
    topic: 'education',
    publishedAt: '2026-11-18T09:00:00+01:00',
    summary:
      'WAEC has opened registration for the 2027 WASSCE for school candidates. Your school registers you, so ask your school when its deadline is.\n\nThe 2027 exam is hybrid: multiple choice questions are answered on a computer screen, while essays and practicals stay on paper. WAEC first used this format for private candidates in 2024.\n\nWAEC has not yet said what registration costs or when it closes.',
    action: 'Check with your school that you are registered, and practise answering objective questions on a screen.',
  },
  {
    sourceName: 'Daily Trust, via allAfrica',
    url: 'https://allafrica.com/stories/202612020612.html',
    title: 'Why Nigeria must prepare teachers for digital classrooms',
    topic: 'tech',
    publishedAt: '2026-12-01T09:00:00+01:00',
    summary:
      "Pearson, the education company, says Nigeria's push for digital learning will fall short unless teachers are trained to use digital materials well. It argues that teacher skill matters more than the number of devices.\n\nIt wants colleges of education to give trainee teachers regular hands-on practice with digital resources and AI, and to train their lecturers too.",
    action: '',
  },
  {
    sourceName: 'Legit.ng',
    url: 'https://www.legit.ng/education/1736319-027-waec-neco-jamb-exams-fg-discloses-plan-results/',
    title: 'Proposed 2027 exam calendar: UTME in March, WASSCE in May and June',
    topic: 'education',
    publishedAt: '2026-10-15T09:00:00+01:00',
    summary:
      "The Federal Ministry of Education has proposed one calendar for the 2027 exams: UTME 15 to 25 March, NECO SSCE 1 April to 14 May, WASSCE 11 May to 18 June and NABTEB 1 June to 5 July.\n\nThe aim is to release WAEC, NECO and NABTEB results in August so admission applications can start in September. These dates are proposals until each exam body confirms its own timetable.",
    action: 'Plan your revision around March for the UTME, and watch jamb.gov.ng and waecnigeria.org for the confirmed dates.',
  },
  {
    sourceName: 'Legit.ng',
    url: 'https://www.legit.ng/education/1730714-jamb-2027-utme-arrival-time-candidates/',
    title: 'JAMB moves first-session arrival for the 2027 UTME to 7:30 a.m.',
    topic: 'education',
    publishedAt: '2026-09-14T09:00:00+01:00',
    summary:
      'JAMB says candidates in the first session of the 2027 UTME should arrive by 7:30 a.m., not 6:30 a.m., so they do not travel before dawn. The first session now runs from 8:30 a.m. to 10:30 a.m. Other sessions keep their times.',
    action: 'If you are in the first session, plan to reach your CBT centre by 7:30 a.m.',
  },
  {
    sourceName: 'The Nigeria Education News',
    url: 'https://thenigeriaeducationnews.com/2026/10/02/fg-sets-december-15-deadline-for-national-ranking-of-tertiary-institutions/',
    title: 'New national ranking of universities, polytechnics and colleges due by 15 December',
    topic: 'careers',
    publishedAt: '2026-10-02T09:00:00+01:00',
    summary:
      "The Federal Ministry of Education has asked a committee chaired by Prof. Peter Okebukola to rank Nigeria's universities, polytechnics and colleges of education by 15 December 2026. Universities will be judged on 22 indicators, with a separate ranking for each type of school.",
    action: '',
  },
  {
    sourceName: 'Nairametrics',
    url: 'https://nairametrics.com/2026/10/04/nelfund-student-loan-disbursements-hit-n372-62-billion/',
    title: 'NELFUND student loans pass ₦372 billion',
    topic: 'careers',
    publishedAt: '2026-10-04T09:00:00+01:00',
    summary:
      'The Nigerian Education Loan Fund says it has paid out ₦372.62 billion since May 2024: ₦192.89 billion in fees to 319 institutions and ₦179.73 billion in upkeep to students. It has processed about 1.66 million applications.\n\nNELFUND also plans to replace direct fee payments with a digital token that students control.',
    action: 'If cost is a worry, read how NELFUND loans work before you choose a course and school.',
  },
];

let seeded = false;
async function seedNews() {
  if (seeded) return;
  seeded = true;
  await runOnce('news-starter-2026-12-03', async () => {
    for (const s of STARTER_SOURCES) await db.newsSource.upsert({ where: { feedUrl: s.feedUrl }, update: {}, create: s });
    for (const n of STARTER_NEWS) {
      await db.newsItem.upsert({
        where: { url: n.url },
        update: {},
        create: { ...n, publishedAt: new Date(n.publishedAt), status: 'published', approvedAt: new Date() },
      });
    }
  });
}

/* ----------------------------- Students ----------------------------- */

const presentItem = (n: { id: string; title: string; sourceName: string; url: string; summary: string; action: string; topic: string; publishedAt: Date | null; approvedAt: Date | null }) => ({
  id: n.id,
  title: n.title,
  source: n.sourceName,
  url: n.url,
  summary: n.summary,
  action: n.action,
  topic: n.topic,
  date: n.publishedAt ?? n.approvedAt,
});

/** For the Community carousel: up to 3 published items, the latest approved first. */
export async function latestNewsService() {
  await ensureGrowthTables();
  await seedNews();
  const since = new Date(Date.now() - FRESH_DAYS * DAY);
  const rows = await db.newsItem.findMany({
    where: { status: 'published', OR: [{ publishedAt: { gte: since } }, { publishedAt: null, approvedAt: { gte: since } }, { approvedAt: { gte: new Date(Date.now() - JUST_APPROVED_DAYS * DAY) } }] },
    orderBy: [{ approvedAt: 'desc' }, { publishedAt: 'desc' }],
    take: 3,
  });
  return ok(rows.map(presentItem));
}

export async function newsItemService(id: string) {
  await ensureGrowthTables();
  const n = await db.newsItem.findUnique({ where: { id } });
  if (!n || n.status !== 'published') return fail(404, 'This story is no longer available.');
  return ok(presentItem(n));
}

/* ----------------------------- Admins ----------------------------- */

export async function adminNewsService(admin: AnyUser) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can manage news.');
  await seedNews();
  const [pending, published, sources] = await Promise.all([
    db.newsItem.findMany({ where: { status: 'pending' }, orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }], take: 50 }),
    db.newsItem.findMany({ where: { status: 'published' }, orderBy: [{ approvedAt: 'desc' }], take: 30 }),
    db.newsSource.findMany({ orderBy: { createdAt: 'asc' } }),
  ]);
  return ok({
    pending: pending.map((n) => ({ ...presentItem(n), excerpt: n.excerpt })),
    published: published.map((n) => ({ ...presentItem(n), approvedAt: n.approvedAt })),
    sources: sources.map((s) => ({ id: s.id, name: s.name, feedUrl: s.feedUrl, topic: s.topic, active: s.active, lastFetchedAt: s.lastFetchedAt, lastError: s.lastError })),
  });
}

export async function adminPublishNewsService(admin: AnyUser, id: string, input: Record<string, unknown>) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can publish news.');
  const n = await db.newsItem.findUnique({ where: { id } });
  if (!n) return fail(404, 'News item not found.');
  const summary = String(input?.summary ?? n.summary).trim();
  const action = String(input?.action ?? n.action).trim().slice(0, 300);
  const topic = NEWS_TOPICS.includes(String(input?.topic) as any) ? String(input?.topic) : n.topic;
  const title = String(input?.title ?? n.title).trim().slice(0, 300) || n.title;
  const words = summary.split(/\s+/).filter(Boolean).length;
  if (words < 25) return fail(400, 'Write a summary of at least 25 words in our own words before publishing.');
  if (words > 200) return fail(400, 'Keep the summary under 200 words. Students can read the rest on the source site.');
  await db.newsItem.update({ where: { id }, data: { summary, action, topic, title, status: 'published', approvedById: admin.id, approvedAt: new Date() } });
  return ok({ id }, 'Published');
}

export async function adminSetNewsStatusService(admin: AnyUser, id: string, status: unknown) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can manage news.');
  if (status !== 'skipped' && status !== 'pending') return fail(400, 'Unknown status.');
  const n = await db.newsItem.findUnique({ where: { id } });
  if (!n) return fail(404, 'News item not found.');
  await db.newsItem.update({ where: { id }, data: { status } });
  return ok({ id }, status === 'skipped' ? 'Skipped' : 'Unpublished');
}

export async function adminSaveSourceService(admin: AnyUser, input: Record<string, unknown>) {
  await ensureGrowthTables();
  if (!isAdmin(admin)) return fail(403, 'Only admins can manage news sources.');
  const id = typeof input?.id === 'string' ? input.id : '';
  if (id) {
    const data: { active?: boolean; topic?: string } = {};
    if (typeof input.active === 'boolean') data.active = input.active;
    if (NEWS_TOPICS.includes(String(input.topic) as any)) data.topic = String(input.topic);
    await db.newsSource.update({ where: { id }, data });
    return ok({ id }, 'Saved');
  }
  const name = String(input?.name ?? '').trim();
  const feedUrl = String(input?.feedUrl ?? '').trim();
  const topic = NEWS_TOPICS.includes(String(input?.topic) as any) ? String(input?.topic) : 'education';
  if (name.length < 2) return fail(400, 'Enter the source name.');
  if (!isHttpUrl(feedUrl)) return fail(400, 'Enter the RSS feed address, starting with https://');
  const existing = await db.newsSource.findUnique({ where: { feedUrl } });
  if (existing) return fail(409, 'That feed is already a source.');
  const s = await db.newsSource.create({ data: { name, feedUrl, topic } });
  fetchSource(s).catch(() => undefined); // try it straight away; any error shows on the source
  return ok({ id: s.id }, 'Source added. Its headlines appear here in a minute if the feed works.');
}

export async function adminFetchNowService(admin: AnyUser) {
  if (!isAdmin(admin)) return fail(403, 'Only admins can fetch news.');
  const added = await fetchAllNews();
  return ok({ added }, added ? `${added} new headline${added === 1 ? '' : 's'}` : 'No new headlines');
}
