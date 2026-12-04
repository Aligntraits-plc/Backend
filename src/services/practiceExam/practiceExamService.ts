import crypto from 'crypto';
import { db } from '../../config/db';
import { ensureGrowthTables, runOnce } from '../growthTables';
import { fail, ok } from '../communityRules';
import { isContentTeam } from '../roles';
import { STARTER_QUESTIONS } from './starterQuestions';
import { canonicalSubject, subjectsWithCounts } from './subjects';

/*
  Practice exams (approved 3 December 2026). How a try is put together:

    1. The student picks the exam (JAMB UTME or WAEC), up to 4 subjects and a mode.
    2. For each subject we take questions for that exam (or for both exams). Every mode
       asks for at least 40 a subject (changed on 4 December 2026, from 10, 20 and 15):
         warmup    40 easier questions, answer shown after each one, no clock
         prepared  40 questions, every topic, mixed difficulty
         often     40 questions from topics that came up in most recent papers
         exam      the real paper size: JAMB 60 for Use of English and 40 for other
                   subjects (180 for four subjects), WAEC 50 per subject
       Questions the student has not seen come first, picked at random and spread across
       topics; seen ones come last, the least recently seen first.
    3. Question order and option order are shuffled per try. Options like "All of the above"
       stay last.
    4. Time: 40 seconds a question for JAMB (180 questions in 2 hours), 60 for WAEC. The
       clock is the server's: endsAt is fixed when the try starts, so a refresh never resets it.
    5. Marking: per subject, then a practice score on JAMB's 400 scale (100 per subject).
       This is practice only, never a prediction.
    6. Review shows the student's choice and the right answer with the explanation.

  If the bank holds fewer questions than a mode wants, the try uses what there is and the
  setup screen says how many.
*/

type AnyUser = { id: string; role: string };

export const EXAMS = ['JAMB', 'WAEC'] as const;
export const MODES = ['warmup', 'prepared', 'often', 'exam'] as const;
type Exam = (typeof EXAMS)[number];
type Mode = (typeof MODES)[number];

export const SECONDS_PER_QUESTION: Record<Exam, number> = { JAMB: 40, WAEC: 60 };
const GRACE_MS = 2 * 60 * 1000; // answers sent up to 2 minutes late still count (slow networks)
const MAX_SUBJECTS = 4;

export const MIN_PER_SUBJECT = 40;

export function wanted(exam: Exam, mode: Mode, subject: string) {
  if (mode !== 'exam') return MIN_PER_SUBJECT;
  if (exam === 'JAMB') return subject === 'English' ? 60 : MIN_PER_SUBJECT;
  return 50;
}

/* ----------------------------- Pure helpers (tested) ----------------------------- */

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

type Pickable = { id: string; topic: string; difficulty: number; oftenTested: boolean };

/**
 * Picks up to `count` questions: unseen first (random, spread across topics by taking one
 * topic at a time), then seen ones, the least recently seen first.
 */
export function pickQuestions<T extends Pickable>(pool: T[], count: number, mode: Mode, seen: Map<string, number>, rand: () => number = Math.random): T[] {
  let candidates = pool;
  if (mode === 'warmup') {
    const easy = pool.filter((q) => q.difficulty === 1);
    candidates = easy.length >= count ? easy : [...easy, ...pool.filter((q) => q.difficulty === 2), ...pool.filter((q) => q.difficulty >= 3)];
  } else if (mode === 'often') {
    const often = pool.filter((q) => q.oftenTested);
    candidates = often.length >= count ? often : [...often, ...pool.filter((q) => !q.oftenTested)];
  }
  const unseen = shuffle(candidates.filter((q) => !seen.has(q.id)), rand);
  const old = candidates.filter((q) => seen.has(q.id)).sort((a, b) => (seen.get(a.id) ?? 0) - (seen.get(b.id) ?? 0));

  // Spread unseen questions across topics: round robin over topics.
  const byTopic = new Map<string, T[]>();
  for (const q of unseen) byTopic.set(q.topic, [...(byTopic.get(q.topic) ?? []), q]);
  const spread: T[] = [];
  const topics = shuffle([...byTopic.keys()], rand);
  while (spread.length < unseen.length) {
    for (const t of topics) {
      const next = byTopic.get(t)?.shift();
      if (next) spread.push(next);
    }
  }
  const out: T[] = [];
  const used = new Set<string>();
  for (const q of [...spread, ...old]) {
    if (out.length >= count) break;
    if (used.has(q.id)) continue;
    used.add(q.id);
    out.push(q);
  }
  return out;
}

/** Marks a try. answers: question id -> shown option index; order: question id -> shown order. */
export function mark(
  questions: { id: string; subject: string; topic: string; answer: number }[],
  answers: Record<string, number>,
  order: Record<string, number[]>
) {
  const subjects = new Map<string, { correct: number; total: number }>();
  const topics = new Map<string, { subject: string; topic: string; correct: number; total: number }>();
  let correct = 0;
  const right = new Set<string>();
  for (const q of questions) {
    const shown = answers[q.id];
    const isRight = typeof shown === 'number' && order[q.id]?.[shown] === q.answer;
    if (isRight) {
      correct++;
      right.add(q.id);
    }
    const s = subjects.get(q.subject) ?? { correct: 0, total: 0 };
    s.total++;
    if (isRight) s.correct++;
    subjects.set(q.subject, s);
    const key = `${q.subject}|${q.topic}`;
    const t = topics.get(key) ?? { subject: q.subject, topic: q.topic, correct: 0, total: 0 };
    t.total++;
    if (isRight) t.correct++;
    topics.set(key, t);
  }
  const perSubject = [...subjects.entries()].map(([subject, v]) => ({ subject, ...v, score100: v.total ? Math.round((v.correct / v.total) * 100) : 0 }));
  // JAMB scale: 100 per subject. With fewer than 4 subjects the scale is 100 × subjects.
  const practiceScore = perSubject.reduce((a, s) => a + s.score100, 0);
  const weakTopics = [...topics.values()]
    .filter((t) => t.total >= 2 || t.correct === 0)
    .sort((a, b) => a.correct / a.total - b.correct / b.total || b.total - a.total)
    .filter((t) => t.correct < t.total)
    .slice(0, 3);
  return { correct, total: questions.length, perSubject, practiceScore, scaleMax: perSubject.length * 100, weakTopics, right };
}

/* ----------------------------- Bank ----------------------------- */

let bankReady = false;
async function ensureBank() {
  await ensureGrowthTables();
  if (bankReady) return;
  await runOnce('exam-starter-questions-2026-12-03', async () => {
    await db.examQuestion.createMany({
      data: STARTER_QUESTIONS.map((q) => ({ ...q, options: [...q.options], exam: 'BOTH', source: 'AlignTraits starter set', oftenTested: !!q.oftenTested })),
    });
  });
  bankReady = true;
}

const examFilter = (exam: Exam) => ({ exam: { in: [exam, 'BOTH'] }, active: true });

/** What the setup screen needs: exams, every subject each exam offers with how many
    questions the bank has (0 shows as coming soon), and modes. */
export async function examOptionsService() {
  await ensureBank();
  const out: Record<string, { subject: string; questions: number }[]> = {};
  for (const exam of EXAMS) {
    const rows = await db.examQuestion.groupBy({ by: ['subject'], where: examFilter(exam), _count: { _all: true } });
    out[exam] = subjectsWithCounts(exam, new Map(rows.map((r) => [r.subject, r._count._all])));
  }
  return ok({
    exams: [
      { value: 'JAMB', label: 'JAMB UTME', maxSubjects: MAX_SUBJECTS, secondsPerQuestion: SECONDS_PER_QUESTION.JAMB },
      { value: 'WAEC', label: 'WAEC', maxSubjects: MAX_SUBJECTS, secondsPerQuestion: SECONDS_PER_QUESTION.WAEC },
    ],
    subjects: out,
    modes: MODES.map((m) => ({ value: m, perSubject: { JAMB: wanted('JAMB', m, 'Physics'), WAEC: wanted('WAEC', m, 'Physics'), englishJamb: wanted('JAMB', m, 'English') } })),
  });
}

/* ----------------------------- Tries ----------------------------- */

type QuestionRow = { id: string; subject: string; topic: string; stem: string; options: string[]; answer: number; explanation: string; difficulty: number; oftenTested: boolean };

async function questionsFor(ids: string[]): Promise<QuestionRow[]> {
  const rows = (await db.examQuestion.findMany({ where: { id: { in: ids } } })) as QuestionRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean) as QuestionRow[];
}

export async function startAttemptService(user: AnyUser, input: Record<string, unknown>) {
  await ensureBank();
  const exam = String(input?.exam ?? '').toUpperCase() as Exam;
  const mode = String(input?.mode ?? '') as Mode;
  const subjects = Array.isArray(input?.subjects) ? [...new Set((input.subjects as unknown[]).map((s) => String(s).trim()).filter(Boolean))] : [];
  if (!EXAMS.includes(exam)) return fail(400, 'Pick an exam.');
  if (!MODES.includes(mode)) return fail(400, 'Pick a mode.');
  if (!subjects.length) return fail(400, 'Pick at least one subject.');
  if (subjects.length > MAX_SUBJECTS) return fail(400, `Pick up to ${MAX_SUBJECTS} subjects.`);

  const seenRows = await db.examSeen.findMany({ where: { userId: user.id }, select: { questionId: true, lastSeenAt: true } });
  const seen = new Map(seenRows.map((r) => [r.questionId, r.lastSeenAt.getTime()]));
  const picked: QuestionRow[] = [];
  for (const subject of subjects) {
    const pool = (await db.examQuestion.findMany({ where: { ...examFilter(exam), subject } })) as QuestionRow[];
    if (!pool.length) return fail(400, `${subject === 'English' ? 'English' : subject} questions are coming soon. Pick another subject for now.`);
    picked.push(...shuffle(pickQuestions(pool, wanted(exam, mode, subject), mode, seen)));
  }
  const order: Record<string, number[]> = {};
  for (const q of picked) order[q.id] = optionOrder(q.options);
  const now = Date.now();
  const endsAt = mode === 'warmup' ? null : new Date(now + picked.length * SECONDS_PER_QUESTION[exam] * 1000);
  const attempt = await db.examAttempt.create({
    data: { id: crypto.randomUUID(), userId: user.id, exam, subjects, mode, questionIds: picked.map((q) => q.id), optionOrder: order, total: picked.length, endsAt },
  });
  return ok({ id: attempt.id });
}

const presentQuestion = (q: QuestionRow, order: number[]) => ({ id: q.id, subject: q.subject, topic: q.topic, stem: q.stem, options: order.map((i) => q.options[i]) });

async function ownAttempt(user: AnyUser, id: string) {
  const a = await db.examAttempt.findUnique({ where: { id } });
  return a && a.userId === user.id ? a : null;
}

const timeUp = (a: { endsAt: Date | null }) => !!a.endsAt && Date.now() > a.endsAt.getTime() + GRACE_MS;

export async function getAttemptService(user: AnyUser, id: string) {
  await ensureBank();
  const a = await ownAttempt(user, id);
  if (!a) return fail(404, 'Practice exam not found.');
  if (!a.finishedAt && timeUp(a)) await finish(a.id); // the clock ran out while away
  const fresh = (await db.examAttempt.findUnique({ where: { id } }))!;
  const order = fresh.optionOrder as Record<string, number[]>;
  const qs = await questionsFor(fresh.questionIds);
  const base = { id: fresh.id, exam: fresh.exam, mode: fresh.mode, subjects: fresh.subjects, total: fresh.total, startedAt: fresh.startedAt, endsAt: fresh.endsAt, serverNow: new Date() };
  if (!fresh.finishedAt) {
    return ok({ ...base, status: 'running', questions: qs.map((q) => presentQuestion(q, order[q.id])), answers: fresh.answers, flags: fresh.flags });
  }
  const answers = fresh.answers as Record<string, number>;
  return ok({
    ...base,
    status: 'finished',
    finishedAt: fresh.finishedAt,
    result: fresh.result,
    questions: qs.map((q) => ({
      ...presentQuestion(q, order[q.id]),
      chosen: typeof answers[q.id] === 'number' ? answers[q.id] : null,
      correct: order[q.id].indexOf(q.answer),
      explanation: q.explanation,
      flagged: fresh.flags.includes(q.id),
    })),
  });
}

export async function saveAnswersService(user: AnyUser, id: string, input: Record<string, unknown>) {
  const a = await ownAttempt(user, id);
  if (!a) return fail(404, 'Practice exam not found.');
  if (a.finishedAt) return fail(409, 'This practice exam is finished.');
  if (timeUp(a)) {
    await finish(a.id);
    return fail(409, 'Time is up. Your answers have been marked.');
  }
  const valid = new Set(a.questionIds);
  const answers: Record<string, number> = { ...(a.answers as Record<string, number>) };
  const incoming = (input?.answers && typeof input.answers === 'object' ? input.answers : {}) as Record<string, unknown>;
  for (const [qid, v] of Object.entries(incoming)) {
    if (!valid.has(qid)) continue;
    if (v === null) delete answers[qid];
    else if (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 6) answers[qid] = v as number;
  }
  const flags = Array.isArray(input?.flags) ? (input.flags as unknown[]).map(String).filter((q) => valid.has(q)) : a.flags;
  await db.examAttempt.update({ where: { id }, data: { answers, flags } });
  return ok({ saved: Object.keys(answers).length });
}

/** Warm up only: the right answer and why, straight after the student answers. */
export async function checkAnswerService(user: AnyUser, id: string, input: Record<string, unknown>) {
  const a = await ownAttempt(user, id);
  if (!a) return fail(404, 'Practice exam not found.');
  if (a.mode !== 'warmup') return fail(400, 'Answers are shown at the end in this mode.');
  const qid = String(input?.questionId ?? '');
  if (!a.questionIds.includes(qid)) return fail(400, 'Question not in this practice exam.');
  const [q] = await questionsFor([qid]);
  const order = (a.optionOrder as Record<string, number[]>)[qid];
  return ok({ correct: order.indexOf(q.answer), explanation: q.explanation });
}

async function finish(id: string) {
  const a = await db.examAttempt.findUnique({ where: { id } });
  if (!a || a.finishedAt) return a;
  const qs = await questionsFor(a.questionIds);
  const answers = a.answers as Record<string, number>;
  const order = a.optionOrder as Record<string, number[]>;
  const m = mark(qs, answers, order);
  const usedSeconds = Math.round(((a.endsAt && Date.now() > a.endsAt.getTime() ? a.endsAt.getTime() : Date.now()) - a.startedAt.getTime()) / 1000);
  const result = { correct: m.correct, total: m.total, perSubject: m.perSubject, practiceScore: m.practiceScore, scaleMax: m.scaleMax, weakTopics: m.weakTopics, usedSeconds };
  await db.examAttempt.update({ where: { id }, data: { finishedAt: new Date(), score: m.correct, result } });
  // Remember what was seen, and how each question did (used later to tune difficulty).
  const now = new Date();
  for (const q of qs) {
    await db.examSeen.upsert({ where: { userId_questionId: { userId: a.userId, questionId: q.id } }, update: { lastSeenAt: now }, create: { userId: a.userId, questionId: q.id, lastSeenAt: now } });
    if (typeof answers[q.id] === 'number') {
      await db.examQuestion.update({ where: { id: q.id }, data: { timesAnswered: { increment: 1 }, ...(m.right.has(q.id) ? { timesCorrect: { increment: 1 } } : {}) } });
    }
  }
  return a;
}

export async function finishAttemptService(user: AnyUser, id: string) {
  const a = await ownAttempt(user, id);
  if (!a) return fail(404, 'Practice exam not found.');
  await finish(id);
  return getAttemptService(user, id);
}

/* ----------------------------- Admin: add questions ----------------------------- */

const cell = (row: Record<string, string>, ...keys: string[]) => {
  for (const k of keys) if (row[k] != null && String(row[k]).trim() !== '') return String(row[k]).trim();
  return '';
};

/**
 * Adds questions from rows (already parsed from CSV by the route). Columns:
 * exam (JAMB, WAEC or BOTH), subject, topic, year, difficulty (1 to 3), question,
 * option_a, option_b, option_c, option_d, answer (A to D), explanation, often_tested (yes/no).
 * With confirm=false it only checks and reports.
 */
export async function adminImportQuestionsService(admin: AnyUser, rows: Record<string, string>[], confirm: boolean) {
  await ensureBank();
  if (!isContentTeam(admin)) return fail(403, 'Only the content team can add questions.');
  const good: any[] = [];
  const problems: { row: number; message: string }[] = [];
  rows.forEach((raw, i) => {
    const row = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.trim().toLowerCase().replace(/\s+/g, '_'), String(v ?? '')]));
    const exam = cell(row, 'exam').toUpperCase() || 'BOTH';
    const subject = canonicalSubject(cell(row, 'subject'));
    const topic = cell(row, 'topic') || 'General';
    const stem = cell(row, 'question', 'stem');
    const options = [cell(row, 'option_a', 'a'), cell(row, 'option_b', 'b'), cell(row, 'option_c', 'c'), cell(row, 'option_d', 'd')].filter(Boolean);
    const letter = cell(row, 'answer').toUpperCase();
    const answer = 'ABCD'.indexOf(letter);
    const difficulty = Math.min(3, Math.max(1, Number(cell(row, 'difficulty')) || 2));
    const year = Number(cell(row, 'year')) || null;
    const msg = !['JAMB', 'WAEC', 'BOTH'].includes(exam)
      ? 'exam must be JAMB, WAEC or BOTH'
      : !subject
        ? 'subject is missing'
        : !stem
          ? 'question is missing'
          : options.length < 2
            ? 'needs at least two options'
            : answer < 0 || answer >= options.length
              ? 'answer must be the letter of one of the options'
              : '';
    if (msg) problems.push({ row: i + 2, message: msg });
    else good.push({ exam, subject, topic, stem, options, answer, difficulty, year, explanation: cell(row, 'explanation'), oftenTested: /^(y|yes|true|1)$/i.test(cell(row, 'often_tested')), source: cell(row, 'source') || 'Admin upload' });
  });
  if (!confirm || !good.length) return ok({ ready: good.length, problems: problems.slice(0, 50), saved: 0 });
  await db.examQuestion.createMany({ data: good });
  return ok({ ready: good.length, problems: problems.slice(0, 50), saved: good.length }, `${good.length} questions added`);
}

export async function adminQuestionStatsService(admin: AnyUser) {
  await ensureBank();
  if (!isContentTeam(admin)) return fail(403, 'Only the content team can see the question bank.');
  const rows = await db.examQuestion.groupBy({ by: ['exam', 'subject'], where: { active: true }, _count: { _all: true } });
  return ok(rows.map((r) => ({ exam: r.exam, subject: r.subject, questions: r._count._all })));
}
