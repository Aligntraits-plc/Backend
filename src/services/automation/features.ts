import jwt from 'jsonwebtoken';
import { db } from '../../config/db';
import { sendNotice, siteUrl } from '../rolesMail';
import { ALLY_ID, ensureAlly, postAsAlly, removeAllyMessage } from './ally';
import { removeAllyTeamMessage } from './allyTeam';
import { ALLY_RULES, askClaude, askJson } from './claude';
import { createDraft, DraftRow, FeatureKey, getSettings, getState, isOptedOut, listDrafts, noteRun, patchState, Run, skip } from './store';

/*
  The Automate features (21 Dec 2026; Ally in team messages added the same day). Each has:
  - when it runs (West Africa Time),
  - what it does with Claude,
  - what it does in default mode (Automate off or out of credit), which for most features
    is nothing, the way AlignTraits works today,
  - and, for features that make drafts, how an approved draft goes live and how to undo it.

  Facts that change what students see (course data, dates, news, scholarships, practice
  explanations, posts) become drafts. Each draft is checked here before it is saved:
  links must be on the allowed official sites, dates in the future, numbers in a sane range.
*/

export type AddDraft = (d: Parameters<typeof createDraft>[0]) => Promise<string>;
export type Ctx = { run: Run; mode: 'claude' | 'default'; manual: boolean; addDraft: AddDraft };
export type Applied = Record<string, unknown>;
export type FeatureDef = {
  key: FeatureKey;
  label: string;
  cron: string;
  when: string;
  what: string;
  whenOff: string;
  /** Makes drafts that can wait for review (and can be auto approved). */
  drafts: boolean;
  /** Runs (in a simpler way) when Automate is off. */
  hasDefault: boolean;
  run: (ctx: Ctx) => Promise<void>;
  apply?: (d: DraftRow, deciderId: string | null) => Promise<Applied>;
  undo?: (d: DraftRow) => Promise<void>;
  /** Fields an admin may change before approving. */
  editable?: string[];
  /** Runs when something happens (a message), not on a schedule. */
  event?: boolean;
};

/* ----------------------------- helpers ----------------------------- */

const lagosDate = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short' });
const lagosDateLong = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'long', year: 'numeric' });
const lagosHour = (d = new Date()) => (d.getUTCHours() + 1) % 24;

export function hostOf(url: unknown): string | null {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}
const onDomains = (url: unknown, domains: string[]) => {
  const h = hostOf(url);
  return !!h && domains.some((d) => h === d || h.endsWith(`.${d}`));
};
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
/** "2027-03-15" as 9:00 a.m. in Lagos. */
function dayAt9(v: unknown): Date | null {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 8, 0, 0));
  return Number.isNaN(d.getTime()) ? null : d;
}
async function pendingTitles(feature: FeatureKey) {
  const rows = await listDrafts({ status: ['pending'], feature }, 500);
  return rows;
}

/** Public, non-archived channels (school channels are left to schools). */
async function publicChannels() {
  return db.communityChannel.findMany({ where: { archived: false, partnerSchoolId: null }, orderBy: { position: 'asc' } });
}

/* ----------------------------- 1. Course and school data check ----------------------------- */

const FIELD_LABEL: Record<string, string> = { price: 'Tuition', acceptanceFee: 'Acceptance fee', jambCutOffMark: 'Cut off mark' };
const SCHOOLS_PER_RUN = Math.max(1, Number(process.env.AUTOMATE_SCHOOLS_PER_RUN || 20));

const dataCheck: FeatureDef = {
  key: 'dataCheck',
  label: 'Course and school data check',
  cron: '0 3 * * 1',
  when: 'Weekly, Monday 3:00 a.m.',
  what: "Reads each university's official website and lists changed tuition, acceptance fees and cut off marks for you to approve.",
  whenOff: 'Update courses by hand in Schools and courses',
  drafts: true,
  hasDefault: false,
  editable: ['newValue'],
  async run(ctx) {
    const state = await getState();
    const checked: Record<string, string> = state.schoolChecked || {};
    const schools = await db.school.findMany({
      select: { id: true, name: true, websiteUrl: true, courses: { select: { id: true, title: true, price: true, currency: true, acceptanceFee: true, jambCutOffMark: true }, take: 80 } },
    });
    const due = schools
      .filter((s) => hostOf(s.websiteUrl) && s.courses.length)
      .sort((a, b) => (checked[a.id] || '').localeCompare(checked[b.id] || ''))
      .slice(0, SCHOOLS_PER_RUN);
    const waiting = await pendingTitles('dataCheck');
    ctx.run.found = 0;
    if (!due.length) noteRun(ctx.run, 'No school has both a website and courses');
    for (const school of due) {
      const domain = hostOf(school.websiteUrl) as string;
      const list = school.courses.map((c) => ({
        courseId: c.id,
        title: c.title,
        tuition: c.currency === 'NGN' ? c.price : null,
        acceptanceFee: c.currency === 'NGN' ? c.acceptanceFee : null,
        cutOffMark: c.jambCutOffMark || null,
      }));
      const parsed = await askJson<{ changes?: any[] }>({
        run: ctx.run,
        system: 'You check Nigerian university admission data against the university\'s own website. You only report what the official site states, word for word.',
        prompt: `University: ${school.name} (official site: ${domain}).
Our current figures for its courses (naira, for the 100 level year):
${JSON.stringify(list)}

Search ${domain} for its current (2026/2027) school fees and departmental cut off marks. Report only figures that the official site states clearly and that differ from ours. Ignore anything you are not sure of. Use {"changes":[]} when nothing differs.`,
        maxTokens: 1500,
        webSearch: { allowedDomains: [domain], maxUses: 3 },
      }, '{"changes":[{"courseId":"...","field":"price"|"acceptanceFee"|"jambCutOffMark","newValue":number,"sourceUrl":"https://...","quote":"exact words from the page"}]}');
      checked[school.id] = new Date().toISOString();
      ctx.run.found! += parsed?.changes?.length || 0;
      for (const ch of parsed?.changes || []) {
        const course = school.courses.find((c) => c.id === ch?.courseId);
        const field = String(ch?.field || '');
        const value = Number(ch?.newValue);
        if (!course || !FIELD_LABEL[field] || !Number.isFinite(value)) { skip(ctx.run, 'not matched to one of our courses'); continue; }
        if (field !== 'jambCutOffMark' && course.currency !== 'NGN') { skip(ctx.run, 'not in naira'); continue; }
        if (field === 'jambCutOffMark' ? value < 100 || value > 400 : value < 1000 || value > 50_000_000) { skip(ctx.run, 'number out of range'); continue; }
        const old = Number((course as any)[field] || 0);
        if (old === value) { skip(ctx.run, 'same as ours'); continue; }
        if (!onDomains(ch?.sourceUrl, [domain, 'jamb.gov.ng'])) { skip(ctx.run, "not on the university's own site"); continue; }
        const quote = str(ch?.quote, 600);
        if (!quote) { skip(ctx.run, 'no quote from the page'); continue; }
        if (waiting.some((w) => w.payload?.courseId === course.id && w.payload?.field === field)) { skip(ctx.run, 'already waiting for review'); continue; }
        const savers = await db.shortlistItem.count({ where: { courseId: course.id } }).catch(() => 0);
        const fmt = (n: number) => (field === 'jambCutOffMark' ? String(n) : `₦${n.toLocaleString('en-NG')}`);
        await ctx.addDraft({
          feature: 'dataCheck',
          title: `${course.title}, ${school.name}: ${FIELD_LABEL[field].toLowerCase()} changed`,
          detail: `${FIELD_LABEL[field]}: ${fmt(old)} in AlignTraits, ${fmt(value)} on the official page. ${savers} ${savers === 1 ? 'student has' : 'students have'} saved this course.`,
          payload: { courseId: course.id, courseTitle: course.title, schoolName: school.name, field, oldValue: old, newValue: value, savers },
          sourceUrl: String(ch.sourceUrl),
          sourceQuote: quote,
        });
      }
      await patchState({ schoolChecked: checked });
    }
  },
  async apply(d) {
    const p = d.payload;
    const course = await db.course.findUnique({ where: { id: p.courseId } });
    if (!course) throw new Error('The course no longer exists.');
    const value = Number(p.newValue);
    if (!Number.isFinite(value)) throw new Error('The new value is not a number.');
    const before = Number((course as any)[p.field] || 0);
    await db.course.update({ where: { id: p.courseId }, data: { [p.field]: value } as any });
    return { before, after: value };
  },
  async undo(d) {
    const course = await db.course.findUnique({ where: { id: d.payload.courseId } });
    if (!course) return;
    if (Number((course as any)[d.payload.field]) !== Number(d.applied?.after)) throw new Error('The course has changed again since, so it was not undone.');
    await db.course.update({ where: { id: d.payload.courseId }, data: { [d.payload.field]: Number(d.applied?.before) } as any });
  },
};

/* ----------------------------- 2. Key dates ----------------------------- */

const OFFICIAL_DATE_SITES = ['jamb.gov.ng', 'waecnigeria.org', 'waec.org.ng', 'neco.gov.ng', 'education.gov.ng', 'nelf.gov.ng'];

const keyDates: FeatureDef = {
  key: 'keyDates',
  label: 'Key dates',
  cron: '0 4 * * 1',
  when: 'Weekly, Monday 4:00 a.m.',
  what: 'Checks JAMB, WAEC, NECO and other official sites for new or changed dates and drafts the events.',
  whenOff: 'Add events by hand in Community',
  drafts: true,
  hasDefault: false,
  editable: ['title', 'date', 'endDate', 'summary'],
  async run(ctx) {
    const now = new Date();
    const upcoming = await db.communityEvent.findMany({ where: { startsAt: { gte: now }, status: { not: 'CANCELLED' as any } }, select: { title: true, startsAt: true }, take: 60 });
    const waiting = await pendingTitles('keyDates');
    const parsed = await askJson<{ events?: any[] }>({
      run: ctx.run,
      system: 'You find official Nigerian exam and admission dates. You only use the official sites given, and never guess a date.',
      prompt: `Today is ${lagosDateLong(now)}. Events we already list:
${upcoming.map((e) => `- ${e.title} (${e.startsAt.toISOString().slice(0, 10)})`).join('\n') || '- none'}

Search these official sites only: ${OFFICIAL_DATE_SITES.join(', ')}. Find confirmed dates students need in the next 12 months that are not in our list: UTME, Direct Entry and WASSCE or NECO registration openings and closings, exam windows, CAPS and admission deadlines. Use {"events":[]} when there is nothing new and confirmed.`,
      maxTokens: 1500,
      webSearch: { allowedDomains: OFFICIAL_DATE_SITES, maxUses: 5 },
    }, '{"events":[{"title":"short title","kind":"DEADLINE"|"EXAM","date":"YYYY-MM-DD","endDate":"YYYY-MM-DD or null","summary":"1 or 2 plain sentences","linkUrl":"https://official page","quote":"exact words from the page"}]}');
    ctx.run.found = parsed?.events?.length || 0;
    const limit = new Date(now.getTime() + 548 * 86400000);
    for (const e of parsed?.events || []) {
      const title = str(e?.title, 140);
      const start = dayAt9(e?.date);
      const end = e?.endDate ? dayAt9(e.endDate) : null;
      const kind = e?.kind === 'EXAM' ? 'EXAM' : 'DEADLINE';
      if (title.length < 3 || !start) { skip(ctx.run, 'no title or date'); continue; }
      if (start < now) { skip(ctx.run, 'date already passed'); continue; }
      if (start > limit) { skip(ctx.run, 'more than 18 months away'); continue; }
      if (end && end <= start) { skip(ctx.run, 'end before start'); continue; }
      if (!onDomains(e?.linkUrl, OFFICIAL_DATE_SITES)) { skip(ctx.run, 'link not on an official exam site'); continue; }
      const quote = str(e?.quote, 600);
      if (!quote) { skip(ctx.run, 'no quote from the page'); continue; }
      const same = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (upcoming.some((u) => same(u.title) === same(title) || (Math.abs(u.startsAt.getTime() - start.getTime()) < 86400000 && same(u.title).slice(0, 8) === same(title).slice(0, 8)))) { skip(ctx.run, 'already in Community events'); continue; }
      if (waiting.some((w) => same(w.payload?.title || '') === same(title))) { skip(ctx.run, 'already waiting for review'); continue; }
      await ctx.addDraft({
        feature: 'keyDates',
        title: `${title}, ${lagosDateLong(start)}`,
        detail: str(e?.summary, 600),
        payload: { title, kind, date: String(e.date), endDate: e?.endDate ? String(e.endDate) : null, summary: str(e?.summary, 600), linkUrl: String(e.linkUrl) },
        sourceUrl: String(e.linkUrl),
        sourceQuote: quote,
      });
    }
  },
  async apply(d, deciderId) {
    const p = d.payload;
    const startsAt = dayAt9(p.date);
    if (!startsAt) throw new Error('The date is not valid.');
    const endsAt = p.endDate ? dayAt9(p.endDate) : null;
    const host = hostOf(p.linkUrl) || 'the official site';
    const ev = await db.communityEvent.create({
      data: {
        title: str(p.title, 140),
        kind: p.kind === 'EXAM' ? 'EXAM' : 'DEADLINE',
        format: 'ONLINE',
        status: 'SCHEDULED',
        startsAt,
        endsAt: endsAt && endsAt > startsAt ? endsAt : null,
        summary: str(p.summary, 3000),
        linkUrl: String(p.linkUrl),
        linkLabel: `Open ${host}`,
        createdById: deciderId,
      } as any,
    });
    return { eventId: ev.id };
  },
  async undo(d) {
    if (d.applied?.eventId) await db.communityEvent.delete({ where: { id: String(d.applied.eventId) } }).catch(() => undefined);
  },
};

/* ----------------------------- 3. News summaries ----------------------------- */

async function pageText(url: string) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'AlignTraits news reader' } });
    clearTimeout(t);
    if (!res.ok) return '';
    const html = await res.text();
    return html
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 6000);
  } catch {
    return '';
  }
}

const NEWS_RULES = `Write a summary for students in exactly 2 short paragraphs (together 60 to 170 words), in AlignTraits' own words: what happened, then what it means for a Nigerian secondary school student, school leaver or their parents. Do not copy sentences from the story.`;

const news: FeatureDef = {
  key: 'news',
  label: 'News summaries',
  cron: '0 7 * * 1',
  when: 'Weekly, Monday 7:00 a.m.',
  what: 'Finds stories on education, admissions, careers, student life and technology, and writes a 2 paragraph summary of each.',
  whenOff: 'Write summaries by hand in Community, News',
  drafts: true,
  hasDefault: false,
  editable: ['title', 'summary', 'action'],
  async run(ctx) {
    const since = new Date(Date.now() - 14 * 86400000);
    const known = new Set((await db.newsItem.findMany({ where: { createdAt: { gte: new Date(Date.now() - 120 * 86400000) } }, select: { url: true } })).map((n) => n.url));
    const waiting = await pendingTitles('news');
    const drafted = new Set(waiting.map((w) => w.payload?.newsItemId));

    // a) Up to 3 stories found on the web, beyond our feeds.
    const found = await askJson<{ stories?: any[] }>({
      run: ctx.run,
      system: ALLY_RULES,
      prompt: `Find 3 news stories from the last 7 days that matter to Nigerian secondary school students, school leavers and their parents. Mix the topics: education and admissions, careers, student life (study, wellbeing, money, campus life) and technology. Use reputable news outlets or official sites only. Skip any story we already have: ${[...known].slice(0, 40).join(', ') || 'none'}.
For each: ${NEWS_RULES}`,
      maxTokens: 2500,
      webSearch: { maxUses: 4 },
    }, '{"stories":[{"title":"...","url":"https://...","sourceName":"outlet name","topic":"education"|"careers"|"tech","summary":"paragraph 1\\n\\nparagraph 2","action":"one optional line on what to do, or empty"}]}');
    ctx.run.found = found?.stories?.length || 0;
    for (const s of found?.stories || []) {
      const url = String(s?.url || '');
      const summary = str(s?.summary, 2000);
      if (!hostOf(url)) { skip(ctx.run, 'no link to the story'); continue; }
      if (known.has(url)) { skip(ctx.run, 'already in News'); continue; }
      if (words(summary) < 40 || words(summary) > 200) { skip(ctx.run, 'summary not 40 to 200 words'); continue; }
      const item = await db.newsItem.create({
        data: { sourceName: str(s?.sourceName, 80) || (hostOf(url) as string), url, title: str(s?.title, 300) || 'News', topic: ['education', 'careers', 'tech'].includes(s?.topic) ? s.topic : 'education', status: 'pending' },
      });
      known.add(url);
      await ctx.addDraft({
        feature: 'news',
        title: item.title,
        detail: `From ${item.sourceName}`,
        payload: { newsItemId: item.id, title: item.title, summary, action: str(s?.action, 300), topic: item.topic, url, sourceName: item.sourceName },
        sourceUrl: url,
      });
    }

    // b) New stories from our own news sources.
    const pending = await db.newsItem.findMany({ where: { status: 'pending', summary: '', createdAt: { gte: since } }, orderBy: { createdAt: 'desc' }, take: 6 });
    for (const n of pending) {
      if (drafted.has(n.id)) continue;
      const body = (await pageText(n.url)) || n.excerpt;
      if (!body) continue;
      const p = await askJson<any>({
        run: ctx.run,
        system: ALLY_RULES,
        prompt: `Story title: ${n.title}
Source: ${n.sourceName}
Story text (may be cut short):
${body}

First decide if this story is useful to Nigerian secondary school students, school leavers or their parents. If it is, ${NEWS_RULES}`,
        maxTokens: 900,
      }, '{"useful":true|false,"summary":"paragraph 1\\n\\nparagraph 2","action":"one optional line on what to do, or empty","topic":"education"|"careers"|"tech"}');
      ctx.run.found = (ctx.run.found || 0) + 1;
      const summary = str(p?.summary, 2000);
      if (!p?.useful) { skip(ctx.run, 'feed story not useful to students'); continue; }
      if (words(summary) < 40 || words(summary) > 200) { skip(ctx.run, 'summary not 40 to 200 words'); continue; }
      await ctx.addDraft({
        feature: 'news',
        title: n.title,
        detail: `From ${n.sourceName}`,
        payload: { newsItemId: n.id, title: n.title, summary, action: str(p?.action, 300), topic: ['education', 'careers', 'tech'].includes(p?.topic) ? p.topic : n.topic, url: n.url, sourceName: n.sourceName },
        sourceUrl: n.url,
      });
    }
  },
  async apply(d, deciderId) {
    const p = d.payload;
    const n = await db.newsItem.findUnique({ where: { id: p.newsItemId } });
    if (!n) throw new Error('The story no longer exists.');
    const prior = { status: n.status, summary: n.summary };
    const w = words(String(p.summary || ''));
    if (w < 25 || w > 200) throw new Error('The summary must be 25 to 200 words.');
    await db.newsItem.update({
      where: { id: n.id },
      data: { title: str(p.title, 300) || n.title, summary: String(p.summary).trim(), action: str(p.action, 300), topic: p.topic || n.topic, status: 'published', approvedById: deciderId, approvedAt: new Date() },
    });
    return { newsItemId: n.id, before: prior };
  },
  async undo(d) {
    await db.newsItem.update({ where: { id: d.payload.newsItemId }, data: { status: 'pending', approvedAt: null } }).catch(() => undefined);
  },
};

/* ----------------------------- 4. Weekly digest ----------------------------- */

const DIGEST_QUESTIONS = [
  'Which UTME subject are you practising most this week?',
  'What is one thing you want to finish before the end of this week?',
  'Which course are you most curious about right now, and why?',
  'What study tip has worked best for you so far?',
  'Who helps you most with your admission plans: a parent, a teacher or a friend?',
];

async function digestItems() {
  const now = new Date();
  const [events, newsItems, scholarships] = await Promise.all([
    db.communityEvent.findMany({ where: { status: 'SCHEDULED' as any, startsAt: { gte: now, lte: new Date(now.getTime() + 14 * 86400000) } }, orderBy: { startsAt: 'asc' }, take: 4 }),
    db.newsItem.findMany({ where: { status: 'published', approvedAt: { gte: new Date(now.getTime() - 7 * 86400000) } }, orderBy: { approvedAt: 'desc' }, take: 2 }),
    db.scholarship.findMany({ where: { active: true, closesAt: { gte: now, lte: new Date(now.getTime() + 30 * 86400000) } }, orderBy: { closesAt: 'asc' }, take: 2 }),
  ]);
  return { events, newsItems, scholarships };
}

export function templateDigest(items: Awaited<ReturnType<typeof digestItems>>, question: string) {
  const parts = ['This week on AlignTraits'];
  const dates = [
    ...items.events.map((e) => `${e.title}: ${lagosDate(e.startsAt)}`),
    ...items.scholarships.map((s) => `${s.name} closes ${lagosDate(s.closesAt as Date)}`),
  ];
  if (dates.length) parts.push(`Dates\n${dates.map((d) => `• ${d}`).join('\n')}`);
  if (items.newsItems.length) parts.push(`News\n${items.newsItems.map((n) => `• ${n.title}`).join('\n')}\nRead them under News in Community.`);
  parts.push(`Question\n${question}`);
  parts.push('Posted by Ally, the AlignTraits assistant, from dates and news our team approved.');
  return parts.join('\n\n');
}

const digest: FeatureDef = {
  key: 'digest',
  label: 'Weekly digest from Ally',
  cron: '0 8 * * 1',
  when: 'Monday, 8:00 a.m.',
  what: "Posts the week's deadlines, news and one question in each channel, labelled as Ally.",
  whenOff: 'A plain list built from events and news',
  drafts: false,
  hasDefault: true,
  async run(ctx) {
    const items = await digestItems();
    if (!items.events.length && !items.newsItems.length && !items.scholarships.length) {
      noteRun(ctx.run, 'Nothing to post: no events in the next 2 weeks, no news approved this week and no scholarship closing within 30 days');
      return;
    }
    const week = Math.floor(Date.now() / (7 * 86400000));
    for (const ch of await publicChannels()) {
      const question = DIGEST_QUESTIONS[(week + ch.position) % DIGEST_QUESTIONS.length];
      let body = templateDigest(items, question);
      if (ctx.mode === 'claude') {
        const facts = {
          dates: items.events.map((e) => ({ title: e.title, date: lagosDate(e.startsAt) })),
          scholarshipsClosing: items.scholarships.map((s) => ({ name: s.name, closes: lagosDate(s.closesAt as Date) })),
          news: items.newsItems.map((n) => n.title),
        };
        const answer = await askClaude({
          run: ctx.run,
          system: ALLY_RULES,
          prompt: `Write Ally's weekly post for the #${ch.name} channel (${ch.description}).
Use only these facts: ${JSON.stringify(facts)}
Start with a short headline line such as "This week: 2 dates, 1 story, 1 question". Then short sections "Dates", "Story" and "Question" (skip a section with nothing). End the question section with one friendly question that suits the channel. Under 900 characters. Plain text, no markdown symbols except "•" for list items. Do not add a sign off.`,
          maxTokens: 500,
        });
        if (answer.length > 40) body = `${answer.slice(0, 1700)}\n\nWritten by Ally, the AlignTraits AI assistant, from dates and news our team approved.`;
      }
      await postAsAlly(ch.id, body);
      ctx.run.items++;
    }
  },
};

/* ----------------------------- 5. Unanswered questions ----------------------------- */

const unanswered: FeatureDef = {
  key: 'unanswered',
  label: 'Unanswered questions',
  cron: '0 18 * * *',
  when: 'Daily, 6:00 p.m.',
  what: 'Drafts a reply to any question with no answer after 2 days, from approved facts only. Replies post as Ally.',
  whenOff: 'Answer questions yourself in Community',
  drafts: true,
  hasDefault: false,
  editable: ['body'],
  async run(ctx) {
    const now = Date.now();
    const waiting = await listDrafts({ feature: 'unanswered', since: new Date(now - 30 * 86400000) }, 500);
    const done = new Set(waiting.map((w) => w.payload?.replyToId));
    const upcoming = await db.communityEvent.findMany({ where: { status: 'SCHEDULED' as any, startsAt: { gte: new Date() } }, orderBy: { startsAt: 'asc' }, take: 8 });
    let made = 0;
    let asked = 0;
    for (const ch of await publicChannels()) {
      const msgs = await db.communityMessage.findMany({
        where: { channelId: ch.id, deletedAt: null, hidden: false, createdAt: { gte: new Date(now - 7 * 86400000) } },
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { id: true, firstname: true } } },
      });
      for (let i = 0; i < msgs.length && made < 5; i++) {
        const m = msgs[i];
        if (m.fromStaff || m.userId === ALLY_ID || !m.body.includes('?') || done.has(m.id)) continue;
        if (now - m.createdAt.getTime() < 48 * 3600000) continue;
        const answered = msgs.slice(i + 1).some((x) => x.userId !== m.userId && x.createdAt.getTime() - m.createdAt.getTime() < 48 * 3600000);
        if (answered) continue;
        const first = (m.user?.firstname || 'there').trim().split(/\s+/)[0];
        asked++;
        const p = await askJson<any>({
          run: ctx.run,
          system: ALLY_RULES,
          prompt: `A student asked this in the #${ch.name} channel and nobody answered:
"${m.body.slice(0, 800)}"
Facts you may use: upcoming dates ${JSON.stringify(upcoming.map((e) => ({ title: e.title, date: lagosDate(e.startsAt) })))}. AlignTraits shows each student the courses they can realistically get into, with chances and year one cost, in their dashboard. Students can message the AlignTraits team privately from Community.
Write a short, kind reply (under 500 characters). If you are not sure of the answer, say so and suggest checking the official site or messaging the AlignTraits team.`,
          maxTokens: 400,
        }, '{"reply":"...","sure":true|false}');
        const reply = str(p?.reply, 900);
        if (reply.length < 10) { skip(ctx.run, 'reply too short'); continue; }
        await ctx.addDraft({
          feature: 'unanswered',
          title: `Reply to ${first} in #${ch.name}: "${m.body.slice(0, 90)}${m.body.length > 90 ? '...' : ''}"`,
          detail: p?.sure ? 'Draft from approved facts' : 'Ally was not sure, so the reply points to official sources or the team',
          payload: { channelId: ch.id, channelName: ch.name, replyToId: m.id, question: m.body.slice(0, 800), body: `@${first} ${reply}` },
        });
        made++;
      }
    }
    ctx.run.found = asked;
    if (!asked) noteRun(ctx.run, 'No question in the public channels has gone 2 days without an answer this week');
  },
  async apply(d) {
    return { messageId: await postAsAlly(d.payload.channelId, String(d.payload.body)) };
  },
  async undo(d) {
    if (d.applied?.messageId) await removeAllyMessage(String(d.applied.messageId));
  },
};

/* ----------------------------- 6. Scholarships ----------------------------- */

const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'scholarship';

const scholarships: FeatureDef = {
  key: 'scholarships',
  label: 'Scholarships',
  cron: '0 3 * * 3',
  when: 'Weekly, Wednesday 3:00 a.m.',
  what: 'Finds new scholarships and ones closing soon for Nigerian students, each with its official link.',
  whenOff: 'Add scholarships by hand',
  drafts: true,
  hasDefault: false,
  editable: ['name', 'amountText', 'windowText', 'closesAt', 'forText'],
  async run(ctx) {
    const existing = await db.scholarship.findMany({ select: { name: true, link: true } });
    const waiting = await pendingTitles('scholarships');
    const parsed = await askJson<{ scholarships?: any[] }>({
      run: ctx.run,
      system: 'You find real, open scholarships for Nigerian students entering or in university. You only report scholarships with an official page.',
      prompt: `Today is ${lagosDateLong(new Date())}. We already list: ${existing.map((s) => s.name).join('; ') || 'none'}.
Find up to 4 scholarships we do not list that are open now or opening in the next 3 months, for Nigerian students entering 100 level or already in university. Prefer the funder's own page.`,
      maxTokens: 1800,
      webSearch: { maxUses: 5 },
    }, '{"scholarships":[{"name":"...","funder":"...","amountText":"for example ₦250,000 a year, or Amount not published","windowText":"when applications open and close, in words","closesAt":"YYYY-MM-DD or null","link":"https://official page","forText":"who it is for, in a few words","level":"ANY"|"ENTRY"|"FROM_200","quote":"exact words from the page"}]}');
    const now = new Date();
    const known = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
    ctx.run.found = parsed?.scholarships?.length || 0;
    for (const s of parsed?.scholarships || []) {
      const name = str(s?.name, 140);
      const link = String(s?.link || '');
      if (name.length < 4) { skip(ctx.run, 'no name'); continue; }
      if (!hostOf(link) || !link.startsWith('https://')) { skip(ctx.run, 'no secure official link'); continue; }
      if (existing.some((e) => known(e.name) === known(name) || (e.link && e.link === link))) { skip(ctx.run, 'already listed'); continue; }
      if (waiting.some((w) => known(w.payload?.name || '') === known(name))) { skip(ctx.run, 'already waiting for review'); continue; }
      const closes = s?.closesAt ? dayAt9(s.closesAt) : null;
      if (closes && closes < now) { skip(ctx.run, 'already closed'); continue; }
      await ctx.addDraft({
        feature: 'scholarships',
        title: `${name}${closes ? `, closes ${lagosDateLong(closes)}` : ''}`,
        detail: `${str(s?.funder, 120)} · ${str(s?.amountText, 120)} · ${str(s?.forText, 160)}`,
        payload: {
          name,
          funder: str(s?.funder, 120) || name,
          amountText: str(s?.amountText, 120) || 'Amount not published',
          windowText: str(s?.windowText, 160) || 'See the official page',
          closesAt: closes ? String(s.closesAt) : null,
          link,
          forText: str(s?.forText, 160) || 'Nigerian students',
          level: ['ANY', 'ENTRY', 'FROM_200'].includes(s?.level) ? s.level : 'ANY',
        },
        sourceUrl: link,
        sourceQuote: str(s?.quote, 600) || null,
      });
    }
  },
  async apply(d) {
    const p = d.payload;
    let slug = slugify(p.name);
    if (await db.scholarship.findUnique({ where: { slug } })) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    const row = await db.scholarship.create({
      data: {
        slug,
        name: str(p.name, 140),
        funder: str(p.funder, 120),
        amountText: str(p.amountText, 120),
        windowText: str(p.windowText, 160),
        closesAt: p.closesAt ? dayAt9(p.closesAt) : null,
        link: String(p.link),
        forText: str(p.forText, 160),
        level: p.level || 'ANY',
        active: true,
        checkedAt: new Date(),
      },
    });
    return { scholarshipId: row.id };
  },
  async undo(d) {
    if (d.applied?.scholarshipId) await db.scholarship.update({ where: { id: String(d.applied.scholarshipId) }, data: { active: false } }).catch(() => undefined);
  },
};

/* ----------------------------- 7. Ally in the channels ----------------------------- */

const allyChannels: FeatureDef = {
  key: 'allyChannels',
  label: 'Ally in the channels',
  cron: '30 12 * * *',
  when: 'Up to once a day in each channel',
  what: 'Reads recent channel messages and now and then posts an ice breaker, a light joke or a kind word. Never between 9:00 p.m. and 7:00 a.m.',
  whenOff: 'No Ally posts in channels',
  drafts: true,
  hasDefault: false,
  editable: ['body'],
  async run(ctx) {
    const hour = lagosHour();
    if (!ctx.manual && (hour < 7 || hour >= 21)) {
      noteRun(ctx.run, 'Quiet hours (9:00 p.m. to 7:00 a.m.)');
      return;
    }
    await ensureAlly();
    const since = new Date(Date.now() - 20 * 3600000);
    const waiting = await pendingTitles('allyChannels');
    const channels = await publicChannels();
    const autoOn = !!(await getSettings()).features.allyChannels?.auto;
    if (!channels.length) noteRun(ctx.run, 'No public channels');
    for (const ch of channels) {
      // At most one Ally post a day per channel. Run now still drafts when Auto approve is off,
      // because nothing posts until someone approves it.
      const recentAlly = ctx.manual && !autoOn ? 0 : await db.communityMessage.count({ where: { channelId: ch.id, userId: ALLY_ID, createdAt: { gte: since }, deletedAt: null } });
      if (recentAlly) { skip(ctx.run, 'Ally already posted there in the last 20 hours'); continue; }
      if (waiting.some((w) => w.payload?.channelId === ch.id)) { skip(ctx.run, 'a post is already waiting for review'); continue; }
      const recent = await db.communityMessage.findMany({
        where: { channelId: ch.id, deletedAt: null, hidden: false },
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: { user: { select: { firstname: true } } },
      });
      const chat = recent
        .reverse()
        .map((m) => `${m.userId === ALLY_ID ? 'Ally' : (m.user?.firstname || 'Student').split(/\s+/)[0]}: ${m.body.slice(0, 240)}`)
        .join('\n');
      const p = await askJson<any>({
        run: ctx.run,
        system: ALLY_RULES,
        prompt: `You are Ally, the AlignTraits assistant, in the #${ch.name} channel (${ch.description}). Recent messages, oldest first:
${chat || '(the channel has been quiet)'}

Write one short post (under 280 characters) to make the channel feel friendly and alive: an ice breaker question, a light, kind joke about studying or exams, or a word of encouragement. If it fits naturally, build on what people were just talking about; you may use one person's first name only when replying to something they said. Never tease anyone.`,
        maxTokens: 300,
      }, '{"kind":"ice breaker"|"joke"|"kind word","body":"..."}');
      const body = str(p?.body, 400);
      if (body.length < 10) { skip(ctx.run, 'post too short'); continue; }
      await ctx.addDraft({
        feature: 'allyChannels',
        title: `${p?.kind === 'joke' ? 'Light joke' : p?.kind === 'kind word' ? 'Kind word' : 'Ice breaker'} for #${ch.name}: "${body.slice(0, 100)}${body.length > 100 ? '...' : ''}"`,
        detail: 'Posts as Ally, labelled as AI',
        payload: { channelId: ch.id, channelName: ch.name, body },
      });
    }
  },
  async apply(d) {
    return { messageId: await postAsAlly(d.payload.channelId, String(d.payload.body)) };
  },
  async undo(d) {
    if (d.applied?.messageId) await removeAllyMessage(String(d.applied.messageId));
  },
};

/* ----------------------------- 8. Parent weekly email ----------------------------- */

const PARENT_LIST = 'parentWeekly';
const PARENT_MAX = Math.max(1, Number(process.env.PARENT_WEEKLY_MAX || 500));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const secret = () => process.env.JWT_SECRET as string;

export const unsubscribeToken = (email: string) => jwt.sign({ email: email.toLowerCase(), list: PARENT_LIST }, secret());
export function readUnsubscribeToken(t: unknown): { email: string; list: string } | null {
  try {
    const p = jwt.verify(String(t || ''), secret()) as any;
    return p?.email && p?.list ? { email: String(p.email), list: String(p.list) } : null;
  } catch {
    return null;
  }
}

const planLive = (u: { payment_plan: string | null; payment_plan_expires_at: Date | null }) =>
  !!u.payment_plan && u.payment_plan !== 'BASIC_ONETIME' && !!u.payment_plan_expires_at && u.payment_plan_expires_at > new Date();

const parentWeekly: FeatureDef = {
  key: 'parentWeekly',
  label: 'Parent weekly email',
  cron: '0 18 * * 0',
  when: 'Sunday, 6:00 p.m.',
  what: "A short email to each parent or guardian with the coming week's deadlines and a note for parents.",
  whenOff: 'The same dates in a plain template email',
  drafts: false,
  hasDefault: true,
  async run(ctx) {
    const week = new Date().toISOString().slice(0, 10);
    const state = await getState();
    if (!ctx.manual && state.parentWeeklyLast && Date.now() - new Date(state.parentWeeklyLast).getTime() < 5 * 86400000) {
      noteRun(ctx.run, 'Already sent in the last 5 days');
      return;
    }
    const now = new Date();
    const events = await db.communityEvent.findMany({
      where: { status: 'SCHEDULED' as any, kind: { in: ['DEADLINE', 'EXAM'] as any }, startsAt: { gte: now, lte: new Date(now.getTime() + 21 * 86400000) } },
      orderBy: { startsAt: 'asc' },
      take: 4,
    });
    let note = 'Here is what is coming up for your child\'s admission plans.';
    if (ctx.mode === 'claude' && events.length) {
      const answer = await askClaude({
        run: ctx.run,
        system: ALLY_RULES,
        prompt: `Write a 2 sentence note for Nigerian parents about the coming weeks for a child preparing for university admission, using only these dates: ${JSON.stringify(events.map((e) => ({ title: e.title, date: lagosDate(e.startsAt) })))}. Warm, practical, no names, no promises. Plain text only.`,
        maxTokens: 200,
      });
      if (answer.length > 30 && answer.length < 500) note = answer;
    }
    const settings = await db.studentSettings.findMany({
      where: { OR: [{ guardianEmail: { not: null } }, { guardian2Email: { not: null } }] },
      select: { userId: true, guardianName: true, guardianEmail: true, guardian2Name: true, guardian2Email: true },
      take: 5000,
    });
    let sent = 0;
    for (const s of settings) {
      if (sent >= PARENT_MAX) break;
      const student = await db.user.findUnique({ where: { id: s.userId }, select: { id: true, firstname: true, payment_plan: true, payment_plan_expires_at: true } });
      if (!student) continue;
      const follows = await db.scholarshipFollow
        .findMany({ where: { userId: s.userId }, include: { scholarship: true } })
        .catch(() => [] as any[]);
      const closing = follows
        .map((f: any) => f.scholarship)
        .filter((x: any) => x?.active && x.closesAt && x.closesAt > now && x.closesAt < new Date(now.getTime() + 30 * 86400000))
        .slice(0, 2);
      if (!events.length && !closing.length) continue;
      const first = (student.firstname || 'your child').trim().split(/\s+/)[0];
      const lines = [
        ...events.map((e) => `${lagosDate(e.startsAt)}: ${e.title}`),
        ...closing.map((x: any) => `${lagosDate(x.closesAt)}: ${x.name} closes`),
      ];
      const token = jwt.sign({ sub: student.id, purpose: 'parent_report' }, secret(), { expiresIn: '30d' });
      const live = planLive(student as any);
      for (const [name, email] of [
        [s.guardianName, s.guardianEmail],
        [s.guardian2Name, s.guardian2Email],
      ] as const) {
        if (!email || sent >= PARENT_MAX) continue;
        if (await isOptedOut(email, PARENT_LIST)) continue;
        const ok = await sendNotice({
          to: email,
          subject: `${first}'s admission update: ${lines.length} ${lines.length === 1 ? 'date' : 'dates'} coming up`,
          name: (name || '').trim().split(/\s+/)[0] || 'there',
          label: 'Weekly update',
          headline: `${first}'s admission update for this week`,
          lines: [note.replace(/your child's/g, `${first}'s`), ...lines.map((l) => `• ${l}`)],
          ctaUrl: `${siteUrl()}/report/${token}`,
          ctaLabel: live ? `Open ${first}'s report` : `See the courses ${first} can realistically get into`,
          footer: `You get this because ${first} added you as a parent or guardian on AlignTraits. Questions? support@aligntraits.com.`,
          footerLinkUrl: `${(process.env.API_URL || siteUrl() + '/api/v1').replace(/\/+$/, '')}/automation/unsubscribe?t=${encodeURIComponent(unsubscribeToken(email))}`,
          footerLinkLabel: 'Stop these emails',
          demo: 'parent',
        });
        if (ok) sent++;
        ctx.run.items = sent;
        await sleep(600);
      }
    }
    if (!events.length) noteRun(ctx.run, 'No deadline or exam in the next 3 weeks, so only parents whose child follows a closing scholarship get an email');
    if (!settings.length) noteRun(ctx.run, 'No student has added a parent or guardian email');
    await patchState({ parentWeeklyLast: new Date().toISOString(), parentWeeklyWeek: week });
  },
};

/* ----------------------------- 9. Practice question check ----------------------------- */

const practiceCheck: FeatureDef = {
  key: 'practiceCheck',
  label: 'Practice question check',
  cron: '0 3 * * 5',
  when: 'Weekly, Friday 3:00 a.m.',
  what: 'Flags questions most students miss and drafts clearer explanations for review.',
  whenOff: 'Reported questions list in Quiz',
  drafts: true,
  hasDefault: false,
  editable: ['explanation'],
  async run(ctx) {
    const recent = await listDrafts({ feature: 'practiceCheck', since: new Date(Date.now() - 60 * 86400000) }, 500);
    const seen = new Set(recent.map((r) => r.payload?.questionId));
    const rows = await db.examQuestion.findMany({ where: { active: true, timesAnswered: { gte: 30 } }, take: 2000 });
    const hard = rows
      .filter((q) => q.timesCorrect / q.timesAnswered < 0.35 && !seen.has(q.id))
      .sort((a, b) => a.timesCorrect / a.timesAnswered - b.timesCorrect / b.timesAnswered)
      .slice(0, 8);
    ctx.run.found = hard.length;
    if (!hard.length) noteRun(ctx.run, 'No question answered 30 or more times has under 35% right');
    for (const q of hard) {
      const p = await askJson<any>({
        run: ctx.run,
        system: 'You are a careful Nigerian secondary school teacher writing explanations for UTME practice questions.',
        prompt: `${q.subject}, ${q.topic}. Only ${Math.round((q.timesCorrect / q.timesAnswered) * 100)}% of students get this right.
Question: ${q.passage ? `${q.passage}\n` : ''}${q.stem}
Options: ${q.options.map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`).join(' | ')}
Marked answer: ${String.fromCharCode(65 + q.answer)}
Current explanation: ${q.explanation || '(none)'}
Write a clearer explanation (under 90 words): why the marked answer is right and the trap most students fall into. If you think the marked answer is wrong, say so.`,
        maxTokens: 400,
      }, '{"explanation":"...","answerLooksWrong":true|false}');
      const explanation = str(p?.explanation, 900);
      if (explanation.length < 20) { skip(ctx.run, 'explanation too short'); continue; }
      await ctx.addDraft({
        feature: 'practiceCheck',
        title: `${q.subject}: ${q.stem.slice(0, 110)}${q.stem.length > 110 ? '...' : ''}`,
        detail: `${Math.round((q.timesCorrect / q.timesAnswered) * 100)}% of ${q.timesAnswered} students got it right.${p?.answerLooksWrong ? ' Claude thinks the marked answer may be wrong. Check it before approving.' : ''}`,
        payload: { questionId: q.id, explanation, before: q.explanation },
      });
    }
  },
  async apply(d) {
    const q = await db.examQuestion.findUnique({ where: { id: d.payload.questionId } });
    if (!q) throw new Error('The question no longer exists.');
    const before = q.explanation;
    await db.examQuestion.update({ where: { id: q.id }, data: { explanation: String(d.payload.explanation) } });
    return { before };
  },
  async undo(d) {
    await db.examQuestion.update({ where: { id: d.payload.questionId }, data: { explanation: String(d.applied?.before ?? '') } }).catch(() => undefined);
  },
};

/* ----------------------------- 10. Ally in team messages (see allyTeam.ts) ----------------------------- */

const allyTeam: FeatureDef = {
  key: 'allyTeam',
  label: 'Ally in team messages',
  cron: '',
  event: true,
  when: 'Within a minute, 7:00 a.m. to 9:00 p.m.',
  what: 'Replies to questions about using AlignTraits, from approved facts only. Hands payments, account problems, worries, complaints and anything it is not sure of to the team.',
  whenOff: 'The team answers every message, as today',
  drafts: false,
  hasDefault: false,
  async run() {
    /* Runs when a student sends a message, not on a schedule. */
  },
  async undo(d) {
    if (d.applied?.messageId) await removeAllyTeamMessage(String(d.applied.messageId));
  },
};

export const FEATURES: FeatureDef[] = [dataCheck, keyDates, news, digest, unanswered, scholarships, allyChannels, parentWeekly, practiceCheck, allyTeam];
export const featureOf = (k: string) => FEATURES.find((f) => f.key === k);

