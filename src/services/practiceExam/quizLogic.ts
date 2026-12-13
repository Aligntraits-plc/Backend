/*
  Quiz rules that need no database (13 December 2026). Kept apart so they can be tested.

  Picking questions for one subject:
    - A student sees no question twice until they have seen every question in that subject,
      across every mode. A question counts as seen when it is shown (when the try starts).
    - New questions are picked in proportion to how many unseen questions each topic has,
      so every topic in the syllabus gets its share.
    - Warm up takes easy questions first, then medium, then hard.
    - Once every question in the subject has been seen, the ones the student got wrong come
      back first (marked "You missed this before"), then the ones seen longest ago.
    - Weak topics: unseen questions from the weak topics first (shared evenly between the
      topics), then ones the student got wrong there, then unseen questions from the same
      section, then the rest of the topic and section, seen longest ago first.

  Topics to work on: from the student's last 3 tries of a subject, a topic under 50% with at
  least 3 answers. Where no topic in a section has 3 answers yet but the section as a whole
  is under 50% (with at least 3 answers), the section shows instead. Weakest first, up to 5.
*/

export type Seen = { at: number; missed: boolean };
export type Pickable = { id: string; subject: string; section: string; topic: string; difficulty: number; passage?: string };
export type Focus = { subject: string; section: string; topic: string; level: 'topic' | 'section' };

/** Fisher-Yates with an injectable random function. */
export function shuffle<T>(xs: T[], rand: () => number = Math.random): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const STAYS_LAST = /^(all|none|both|neither) (of the above|of these|a and b|of them)|^all of the above|^none of the above/i;

/** A shown order of option indexes; "All of the above" style options keep their place at the end. */
export function optionOrder(options: string[], rand: () => number = Math.random): number[] {
  const idx = options.map((_, i) => i);
  const fixed = idx.filter((i) => STAYS_LAST.test(options[i].trim()));
  const free = idx.filter((i) => !fixed.includes(i));
  return [...shuffle(free, rand), ...fixed];
}

/** Takes n from list, each topic getting a share in proportion to its size (largest remainder). */
export function proportional<T extends { topic: string }>(list: T[], n: number, rand: () => number = Math.random): T[] {
  if (n >= list.length) return shuffle(list, rand);
  const groups = new Map<string, T[]>();
  for (const q of shuffle(list, rand)) groups.set(q.topic, [...(groups.get(q.topic) ?? []), q]);
  const keys = [...groups.keys()];
  const exact = keys.map((k) => (groups.get(k)!.length * n) / list.length);
  const take = exact.map(Math.floor);
  let left = n - take.reduce((a, b) => a + b, 0);
  const order = keys.map((_, i) => i).sort((a, b) => exact[b] - take[b] - (exact[a] - take[a]) || rand() - 0.5);
  for (const i of order) {
    if (left <= 0) break;
    if (take[i] < groups.get(keys[i])!.length) {
      take[i]++;
      left--;
    }
  }
  return keys.flatMap((k, i) => groups.get(k)!.slice(0, take[i]));
}

/** Takes n spread evenly across groups (round robin), for the weak topics drill. */
function evenly<T>(groups: T[][], n: number): T[] {
  const lists = groups.map((g) => [...g]);
  const out: T[] = [];
  while (out.length < n && lists.some((l) => l.length)) {
    for (const l of lists) {
      if (out.length >= n) break;
      const next = l.shift();
      if (next) out.push(next);
    }
  }
  return out;
}

const oldestFirst = <T extends { id: string }>(xs: T[], seen: Map<string, Seen>) => [...xs].sort((a, b) => (seen.get(a.id)?.at ?? 0) - (seen.get(b.id)?.at ?? 0));

/**
 * Picks up to `count` questions of one subject. Returns the picks and which of them are
 * coming back because the student missed them before.
 */
export function pickQuestions<T extends Pickable>(
  pool: T[],
  count: number,
  mode: string,
  seen: Map<string, Seen>,
  rand: () => number = Math.random,
  focus: Focus[] = []
): { picked: T[]; repeats: string[] } {
  const isSeen = (q: T) => seen.has(q.id);
  const isMissed = (q: T) => !!seen.get(q.id)?.missed;
  const out: T[] = [];
  const used = new Set<string>();
  const add = (xs: T[]) => {
    for (const q of xs) {
      if (out.length >= count) return;
      if (used.has(q.id)) continue;
      used.add(q.id);
      out.push(q);
    }
  };

  if (mode === 'weak' && focus.length) {
    const inFocus = (f: Focus) => (q: T) => (f.level === 'topic' ? q.topic === f.topic && q.section === f.section : q.section === f.section);
    const groups = focus.map((f) => shuffle(pool.filter(inFocus(f)), rand));
    const focusIds = new Set(groups.flat().map((q) => q.id));
    const sections = new Set(focus.map((f) => f.section));
    add(evenly(groups.map((g) => g.filter((q) => !isSeen(q))), count));
    add(evenly(groups.map((g) => oldestFirst(g.filter(isMissed), seen)), count - out.length));
    add(shuffle(pool.filter((q) => sections.has(q.section) && !focusIds.has(q.id) && !isSeen(q)), rand));
    add(evenly(groups.map((g) => oldestFirst(g.filter((q) => isSeen(q) && !isMissed(q)), seen)), count - out.length));
    add(oldestFirst(pool.filter((q) => sections.has(q.section) && isSeen(q)), seen));
  } else {
    const unseen = pool.filter((q) => !isSeen(q));
    if (mode === 'warmup') {
      for (const d of [1, 2, 3]) add(proportional(unseen.filter((q) => q.difficulty === d), count - out.length, rand));
    } else {
      add(proportional(unseen, count, rand));
    }
    // Everything seen: missed ones first, then the ones seen longest ago.
    add(oldestFirst(pool.filter(isMissed), seen));
    add(oldestFirst(pool.filter((q) => isSeen(q) && !isMissed(q)), seen));
  }
  return { picked: out, repeats: out.filter(isMissed).map((q) => q.id) };
}

/** Shuffles a subject's questions, keeping questions on the same passage next to each other. */
export function orderForTry<T extends Pickable>(qs: T[], rand: () => number = Math.random): T[] {
  const blocks = new Map<string, T[]>();
  for (const q of shuffle(qs, rand)) {
    const key = q.passage ? `p:${q.passage}` : `q:${q.id}`;
    blocks.set(key, [...(blocks.get(key) ?? []), q]);
  }
  return [...blocks.values()].flat();
}

/* ----------------------------- Marking ----------------------------- */

export type Marked = { id: string; subject: string; section: string; topic: string; objective: string; right: boolean };
type Tally = { correct: number; total: number };

/** One try: by subject and by section. answers: question id -> shown option; order: shown order. */
export function mark(
  questions: { id: string; subject: string; section: string; topic: string; objective: string; answer: number }[],
  answers: Record<string, number>,
  order: Record<string, number[]>
) {
  const items: Marked[] = questions.map((q) => {
    const shown = answers[q.id];
    return { id: q.id, subject: q.subject, section: q.section, topic: q.topic, objective: q.objective, right: typeof shown === 'number' && order[q.id]?.[shown] === q.answer };
  });
  const subjects = new Map<string, Tally>();
  const sections = new Map<string, Tally & { subject: string; section: string }>();
  for (const it of items) {
    const s = subjects.get(it.subject) ?? { correct: 0, total: 0 };
    s.total++;
    if (it.right) s.correct++;
    subjects.set(it.subject, s);
    const key = `${it.subject}|${it.section}`;
    const t = sections.get(key) ?? { subject: it.subject, section: it.section || 'Other', correct: 0, total: 0 };
    t.total++;
    if (it.right) t.correct++;
    sections.set(key, t);
  }
  const perSubject = [...subjects.entries()].map(([subject, v]) => ({ subject, ...v, score100: v.total ? Math.round((v.correct / v.total) * 100) : 0 }));
  const correct = items.filter((i) => i.right).length;
  return {
    items,
    correct,
    total: items.length,
    perSubject,
    perSection: [...sections.values()],
    practiceScore: perSubject.reduce((a, s) => a + s.score100, 0),
    scaleMax: perSubject.length * 100,
  };
}

export type WeakArea = Focus & { correct: number; total: number; study: string };

/** Topics to work on from marked answers (the last 3 tries of each subject), weakest first. */
export function weakAreas(items: Marked[], max = 5): WeakArea[] {
  const topics = new Map<string, WeakArea>();
  const sections = new Map<string, WeakArea & { wrongTopics: string[] }>();
  for (const it of items) {
    const tk = `${it.subject}|${it.section}|${it.topic}`;
    const t = topics.get(tk) ?? { subject: it.subject, section: it.section, topic: it.topic, level: 'topic', correct: 0, total: 0, study: it.objective };
    t.total++;
    if (it.right) t.correct++;
    topics.set(tk, t);
    const sk = `${it.subject}|${it.section}`;
    const s = sections.get(sk) ?? { subject: it.subject, section: it.section, topic: it.section, level: 'section' as const, correct: 0, total: 0, study: '', wrongTopics: [] };
    s.total++;
    if (it.right) s.correct++;
    else if (!s.wrongTopics.includes(it.topic)) s.wrongTopics.push(it.topic);
    sections.set(sk, s);
  }
  const weak = (x: { correct: number; total: number }) => x.total >= 3 && x.correct / x.total < 0.5;
  const out: WeakArea[] = [...topics.values()].filter(weak);
  const covered = new Set(out.map((t) => `${t.subject}|${t.section}`));
  const topicHas3 = new Set([...topics.values()].filter((t) => t.total >= 3).map((t) => `${t.subject}|${t.section}`));
  for (const [key, s] of sections) {
    if (!weak(s) || covered.has(key) || topicHas3.has(key) || !s.section) continue;
    const { wrongTopics, ...rest } = s;
    out.push({ ...rest, study: wrongTopics.slice(0, 3).join(', ') });
  }
  return out.sort((a, b) => a.correct / a.total - b.correct / b.total || b.total - a.total).slice(0, max);
}
