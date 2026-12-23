import { db } from '../../config/db';
import { signal } from '../healthSignals';
import { sendNotice, siteUrl } from '../rolesMail';
import { getSettings, monthStart, noteRun, Run, saveRunUsage, saveSettings, spendSince } from './store';

/*
  One place that talks to the Claude API (21 Dec 2026).

  - Model: Claude Haiku 5.5. Prices per million tokens (prompts up to 100,000 tokens):
    input $0.10, output $0.50, cache read $0.01, cache write $0.125. Web search is $10 per
    1,000 searches. Every reply's usage is added to the run, so spend is exact.
  - Before each call: Automate must be on, the API key set, and this month's spend under
    the budget. When the budget is reached, or Claude answers that the credit has run out,
    Automate switches itself off (default mode) and every admin gets an email.
  - The key comes from ANTHROPIC_API_KEY on the server. It is never sent to the browser.
*/

export const MODEL = process.env.AUTOMATE_MODEL || 'claude-haiku-5-5';
const PRICE = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, search: 0.01 };
const API_URL = process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1/messages';

export class AutomationStopped extends Error {
  constructor(public reason: 'credit' | 'budget' | 'key' | 'off') {
    super(
      reason === 'credit'
        ? 'Claude said the credit has run out'
        : reason === 'budget'
          ? 'The monthly budget is used up'
          : reason === 'key'
            ? 'ANTHROPIC_API_KEY is not set on the server'
            : 'Automate is off',
    );
  }
}

export const hasApiKey = () => !!process.env.ANTHROPIC_API_KEY;

/* For tests: swap the network call. */
type Fetcher = (url: string, init: any) => Promise<{ status: number; json: () => Promise<any> }>;
let fetcher: Fetcher = (url, init) => fetch(url, init) as any;
export const setFetcher = (f: Fetcher | null) => {
  fetcher = f || ((url, init) => fetch(url, init) as any);
};

const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN'];

/** Switches Automate off, records why, and emails every admin. Safe to call twice. */
export async function stopAutomation(reason: 'credit' | 'budget' | 'key') {
  const s = await getSettings();
  if (!s.enabled) return;
  const at = new Date();
  await saveSettings({ ...s, enabled: false, stoppedReason: reason, stoppedAt: at.toISOString() });
  const when = at.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const why =
    reason === 'credit'
      ? 'Claude said the credit has run out.'
      : reason === 'budget'
        ? `This month's budget of $${s.budgetUsd.toFixed(2)} is used up.`
        : 'The Claude API key is missing on the server.';
  try {
    const admins = await db.user.findMany({ where: { role: { in: ADMIN_ROLES as any } }, select: { email: true, firstname: true } });
    await Promise.all(
      admins.map((a) =>
        sendNotice({
          to: a.email,
          subject: 'Automate turned itself off',
          name: a.firstname || 'there',
          label: 'Automate',
          headline: `Automate turned itself off on ${when}`,
          lines: [
            why,
            'Every feature is back in default mode, the way AlignTraits works without Claude, and students see no errors.',
            reason === 'credit'
              ? 'Add credit in the Claude Console, tap "I added credit" on the Automate page, then turn Automate on again.'
              : reason === 'budget'
                ? 'Raise the budget on the Automate page, or wait for the budget to start again next month.'
                : 'Add ANTHROPIC_API_KEY on Railway, then turn Automate on again.',
          ],
          ctaUrl: `${siteUrl()}/admin/website?tab=automate`,
          ctaLabel: 'Open Automate',
          footer: 'You get this email because you are an AlignTraits admin.',
        }),
      ),
    );
  } catch (e) {
    console.error('Could not email admins about Automate stopping:', e);
  }
}

/** Throws AutomationStopped when Claude may not be used right now. */
export async function checkAllowed() {
  const s = await getSettings();
  if (!s.enabled) throw new AutomationStopped('off');
  if (!hasApiKey()) {
    await stopAutomation('key');
    throw new AutomationStopped('key');
  }
  const spent = await spendSince(monthStart());
  if (spent >= s.budgetUsd) {
    await stopAutomation('budget');
    throw new AutomationStopped('budget');
  }
}

export function costOf(u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; server_tool_use?: { web_search_requests?: number } }) {
  const m = 1_000_000;
  return (
    ((u.input_tokens || 0) * PRICE.input) / m +
    ((u.output_tokens || 0) * PRICE.output) / m +
    ((u.cache_read_input_tokens || 0) * PRICE.cacheRead) / m +
    ((u.cache_creation_input_tokens || 0) * PRICE.cacheWrite) / m +
    (u.server_tool_use?.web_search_requests || 0) * PRICE.search
  );
}

export type Ask = {
  run: Run;
  system: string;
  prompt: string;
  maxTokens?: number;
  /** Lets Claude search the web, only on these sites when given. */
  webSearch?: { allowedDomains?: string[]; maxUses?: number };
};

/** One request to Claude. Returns the text of the answer. */
export async function askClaude(a: Ask): Promise<string> {
  try {
    const text = await askOnce(a);
    signal('ally', true);
    return text;
  } catch (e) {
    // Automate stopping itself (credit, budget, key) already emails the admins.
    if (!(e instanceof AutomationStopped)) signal('ally', false);
    throw e;
  }
}

async function askOnce(a: Ask): Promise<string> {
  await checkAllowed();
  const tools = a.webSearch
    ? [
        {
          type: 'web_search_20250305',
          name: 'web_search',
          max_uses: a.webSearch.maxUses ?? 3,
          ...(a.webSearch.allowedDomains?.length ? { allowed_domains: a.webSearch.allowedDomains } : {}),
          // No user_location: Claude's web search refuses country code NG (21 Dec 2026).
          // Every search prompt already asks for Nigerian sources, and some are limited to official sites.
        },
      ]
    : undefined;
  const messages: any[] = [{ role: 'user', content: a.prompt }];
  // With web search Claude often says what it will look for, searches, then answers. Only the
  // text after the last search result is the answer; the rest is kept as a fallback.
  let text = '';
  let answer = '';
  // Searches add page text to the reply's input, and Claude writes more around them, so give it room.
  // 23 Dec 2026: Haiku 5.5 thinks before it answers unless told not to, and that thinking counts
  // towards max_tokens. Short limits (200 to 1,600) were used up before the answer was written, so
  // answers without web search now run with thinking off and at least 1,000 tokens. Web searches
  // keep thinking and get room for it. Only what is written is paid for, not the limit.
  const maxTokens = a.webSearch ? Math.max(a.maxTokens ?? 1500, 8000) : Math.max(a.maxTokens ?? 1500, 1000);
  let thinkingOff = !a.webSearch;
  // A long web search can pause a turn; continue it up to 3 times.
  for (let round = 0; round < 4; round++) {
    const send = () => fetcher(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY as string,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system: a.system, messages, ...(tools ? { tools } : {}), ...(thinkingOff ? { thinking: { type: 'disabled' } } : {}) }),
    });
    let res = await send();
    let body = await res.json().catch(() => ({}));
    // Another model in AUTOMATE_MODEL may not allow thinking to be turned off: ask again without it.
    if (res.status === 400 && thinkingOff && /thinking/i.test(String(body?.error?.message || ''))) {
      thinkingOff = false;
      res = await send();
      body = await res.json().catch(() => ({}));
    }
    if (res.status !== 200) {
      const message = String(body?.error?.message || '');
      if (/credit balance is too low/i.test(message)) {
        await stopAutomation('credit');
        throw new AutomationStopped('credit');
      }
      if (res.status === 401) {
        await stopAutomation('key');
        throw new AutomationStopped('key');
      }
      throw new Error(`Claude API ${res.status}: ${message || 'no message'}`);
    }
    const u = body.usage || {};
    a.run.inputTokens += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    a.run.outputTokens += u.output_tokens || 0;
    a.run.searches += u.server_tool_use?.web_search_requests || 0;
    a.run.costUsd += costOf(u);
    await saveRunUsage(a.run);
    const parts = Array.isArray(body.content) ? body.content : [];
    const textOf = (list: any[]) => list.filter((p: any) => p?.type === 'text').map((p: any) => p.text).join('');
    text += textOf(parts);
    let lastTool = -1;
    parts.forEach((p: any, i: number) => {
      if (p?.type === 'web_search_tool_result' || p?.type === 'server_tool_use') lastTool = i;
    });
    answer = lastTool >= 0 ? textOf(parts.slice(lastTool + 1)) : answer + textOf(parts);
    if (body.stop_reason === 'max_tokens') noteRun(a.run, 'Claude ran out of room to answer');
    if (body.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: parts });
  }
  // Reached the budget with this call: stop before the next one.
  const s = await getSettings();
  if ((await spendSince(monthStart())) >= s.budgetUsd) await stopAutomation('budget');
  const out = (answer.trim() ? answer : text).trim();
  a.run.sample = out.slice(0, 4000);
  return out;
}

/**
  Asks Claude and reads the JSON in its answer. When the answer has no readable JSON (for
  example Claude wrote its findings as sentences after searching), one short extra request
  without search turns that answer into the JSON shape. That costs a fraction of a cent.
*/
export async function askJson<T = any>(a: Ask, shape: string): Promise<T | null> {
  const text = await askClaude({ ...a, prompt: `${a.prompt}\nAnswer with JSON only, in this shape: ${shape}` });
  const parsed = extractJson<T>(text);
  if (parsed) return parsed;
  if (!text) {
    noteRun(a.run, 'Claude gave no answer');
    return null;
  }
  const fixed = extractJson<T>(
    await askClaude({
      run: a.run,
      system: 'You turn research notes into JSON. You never add facts, links or quotes that are not in the notes.',
      prompt: `Turn these notes into JSON in exactly this shape: ${shape}
Use only facts, links and quotes that appear in the notes. If nothing in them fits, use the empty form of the shape.
Notes:
${text.slice(0, 12000)}`,
      maxTokens: 3000,
    }),
  );
  if (!fixed) noteRun(a.run, "Claude's answer could not be read");
  return fixed;
}

/** The first JSON object or array in a reply, or null. */
export function extractJson<T = any>(text: string): T | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const src = fenced ? fenced[1] : text;
  const start = src.search(/[[{]/);
  if (start < 0) return null;
  const open = src[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(src.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Rules every prompt that writes for students starts with. */
export const ALLY_RULES = `You write for AlignTraits, a Nigerian admission guidance app used mostly by secondary school students aged 14 to 19 and their parents.
House rules:
- Plain, warm, short sentences in British English. No em dashes or dashes as punctuation; use commas and full stops.
- Never promise or guarantee admission, scholarships or results. Never give a student's chance of admission.
- Never ask for or repeat personal details (phone numbers, emails, addresses, exam numbers).
- Nothing sexual, violent, political, religious, insulting or about money schemes. No jokes about any person, tribe, religion, gender or body.
- For dates, fees and rules, say "check the official site" unless you were given the fact.`;
