import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from '../../config/db';
import { ensureGrowthTables, runOnce } from '../growthTables';
import { fail, ok } from '../communityRules';
import { subjectsWithCounts } from './subjects';
import { mark, orderForTry, optionOrder, pickQuestions, shuffle, weakAreas, type Focus, type Marked, type Seen } from './quizLogic';

/*
  Practice exams, reworked as the Quiz (approved 12 and 13 December 2026).

    1. The student picks up to 4 subjects and a mode. There is no exam choice: every
       question is written to the JAMB UTME syllabus, and the clock is JAMB's, 40 seconds
       a question.
    2. Modes, per subject:
         warmup    30 questions, easier first, answer shown after each one, no clock
         practice  50 questions, every topic, mixed difficulty
         weak      15 questions, only from the student's weak topics (up to 5 topics)
         exam      40 questions, 60 for Use of English
    3. No repeats until the student has seen every question in the subject (see quizLogic.ts).
       A question counts as seen when the try starts.
    4. Results: by subject, by section, and topics to work on from the last 3 tries of each
       subject, each with the syllabus objective to study. Review shows the working and the
       common trap. Students can report a problem with a question.
    5. A weak topics try shows, per topic, how the student did last time and now.

  Tries made before 13 December 2026 (modes prepared and often, exam WAEC) still open.
*/

type AnyUser = { id: string; role: string };

export const MODES = ['warmup', 'practice', 'weak', 'exam'] as const;
type Mode = (typeof MODES)[number];
const OLD_MODES: Record<string, Mode> = { prepared: 'practice', often: 'practice' };

export const SECONDS_PER_QUESTION = 40; // JAMB: 180 questions in 2 hours
const GRACE_MS = 2 * 60 * 1000; // answers sent up to 2 minutes late still count (slow networks)
const MAX_SUBJECTS = 4;
const MAX_WEAK_TOPICS = 5;
export const MIN_PER_SUBJECT = 15; // a subject with fewer questions shows as coming soon

export function wanted(mode: Mode, subject: string) {
  if (mode === 'warmup') return 30;
  if (mode === 'practice') return 50;
  if (mode === 'weak') return 15;
  return subject === 'English' ? 60 : 40;
}

/* ----------------------------- Bank ----------------------------- */

type BankRow = {
  code: string;
  subject: string;
  section: string;
  topic: string;
  objective: string;
  difficulty: number;
  passage: string;
  stem: string;
  options: string[];
  answer: number;
  explanation: string;
  trap: string;
};

const BANK_FILE = path.join(__dirname, 'bank', 'questionBank-2026-12-13.json');
export const BANK_SOURCE = 'AlignTraits question bank, 13 Dec 2026';

let bankReady = false;
export async function ensureBank() {
  await ensureGrowthTables();
  if (bankReady) return;
  // 6,250 questions, 250 in each of the 25 JAMB subjects. Loaded once; edits made in the
  // admin Quiz section are kept. The 3 December starter set is hidden (no sections or traps).
  await runOnce('quiz-bank-2026-12-13', async () => {
    const rows = JSON.parse(fs.readFileSync(BANK_FILE, 'utf8')) as BankRow[];
    for (let i = 0; i < rows.length; i += 500) {
      await db.examQuestion.createMany({
        data: rows.slice(i, i + 500).map((q) => ({ id: crypto.randomUUID(), exam: 'BOTH', source: BANK_SOURCE, oftenTested: false, ...q })),
        skipDuplicates: true,
      });
    }
    await db.examQuestion.updateMany({ where: { source: 'AlignTraits starter set' }, data: { active: false } });
  });
  bankReady = true;
}

/* ----------------------------- Recent answers ----------------------------- */

type QuestionRow = {
  id: string;
  code: string | null;
  subject: string;
  section: string;
  topic: string;
  objective: string;
  stem: string;
  passage: string;
  options: string[];
  answer: number;
  explanation: string;
  trap: string;
  difficulty: number;
};

async function questionsFor(ids: string[]): Promise<QuestionRow[]> {
  const rows = (await db.examQuestion.findMany({ where: { id: { in: ids } } })) as QuestionRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean) as QuestionRow[];
}

/** Marked answers from the student's last 3 finished tries of each subject asked for. */
async function recentMarked(userId: string, subjects: string[], perSubject = 3): Promise<Map<string, Marked[]>> {
  const out = new Map<string, Marked[]>(subjects.map((s) => [s, []]));
  if (!subjects.length) return out;
  const tries = await db.examAttempt.findMany({
    where: { userId, finishedAt: { not: null }, subjects: { hasSome: subjects } },
    orderBy: { finishedAt: 'desc' },
    take: 40,
    select: { questionIds: true, answers: true, optionOrder: true, subjects: true },
  });
  const counted = new Map<string, number>();
  const use: typeof tries = [];
  for (const t of tries) {
    const wantedHere = t.subjects.filter((s) => out.has(s) && (counted.get(s) ?? 0) < perSubject);
    if (!wantedHere.length) continue;
    wantedHere.forEach((s) => counted.set(s, (counted.get(s) ?? 0) + 1));
    use.push({ ...t, subjects: wantedHere });
  }
  const qs = await questionsFor([...new Set(use.flatMap((t) => t.questionIds))]);
  const byId = new Map(qs.map((q) => [q.id, q]));
  for (const t of use) {
    const own = t.questionIds.map((id) => byId.get(id)).filter((q): q is QuestionRow => !!q && t.subjects.includes(q.subject));
    const m = mark(own, t.answers as Record<string, number>, t.optionOrder as Record<string, number[]>);
    for (const it of m.items) out.get(it.subject)?.push(it);
  }
  return out;
}

async function weakFor(userId: string, subjects: string[]) {
  const marked = await recentMarked(userId, subjects);
  return new Map(subjects.map((s) => [s, weakAreas(marked.get(s) ?? [], 99)]));
}

/* ----------------------------- Setup ----------------------------- */

/** What the setup screen needs: every subject with its question count and how many the
    student has not seen, the modes, and the student's weak topics per subject. */
export async function examOptionsService(user: AnyUser) {
  await ensureBank();
  const rows = await db.examQuestion.groupBy({ by: ['subject'], where: { active: true }, _count: { _all: true } });
  const seenRows: { subject: string; n: bigint }[] = await db.$queryRaw`
    SELECT q."subject" AS subject, COUNT(*)::bigint AS n FROM "exam_seen" s JOIN "exam_questions" q ON q."id" = s."questionId"
    WHERE s."userId" = ${user.id} AND q."active" = true GROUP BY q."subject"`;
  const seen = new Map(seenRows.map((r) => [r.subject, Number(r.n)]));
  const subjects = subjectsWithCounts('JAMB', new Map(rows.map((r) => [r.subject, r._count._all]))).map((s) => ({
    ...s,
    questions: s.questions >= MIN_PER_SUBJECT ? s.questions : 0,
    unseen: Math.max(0, s.questions - (seen.get(s.subject) ?? 0)),
  }));
  const live = subjects.filter((s) => s.questions > 0).map((s) => s.subject);
  const weak = await weakFor(user.id, live);
  return ok({
    maxSubjects: MAX_SUBJECTS,
    secondsPerQuestion: SECONDS_PER_QUESTION,
    subjects,
    modes: MODES.map((m) => ({ value: m, perSubject: wanted(m, 'Physics'), english: wanted(m, 'English') })),
    weak: Object.fromEntries([...weak.entries()].filter(([, v]) => v.length).map(([k, v]) => [k, v.map(({ topic, section, level, correct, total }) => ({ topic, section, level, correct, total }))])),
  });
}

/* ----------------------------- Tries ----------------------------- */

export async function startAttemptService(user: AnyUser, input: Record<string, unknown>) {
  // Practice exams are part of every plan (20 Dec 2026): a student without a live plan
  // (paid, school code or parent) is asked to subscribe before question 1.
  const account = await db.user.findUnique({ where: { id: user.id }, select: { role: true, payment_plan: true, payment_plan_expires_at: true } });
  const staff = !!account && account.role !== 'USER';
  const live = !!account?.payment_plan && account.payment_plan !== 'BASIC_ONETIME' && (!account.payment_plan_expires_at || account.payment_plan_expires_at.getTime() > Date.now());
  if (!staff && !live) return fail(402, 'Subscribe to start practice exams.', { code: 'SUBSCRIBE' });
  await ensureBank();
  const raw = String(input?.mode ?? '');
  const mode = (OLD_MODES[raw] ?? raw) as Mode;
  let subjects = Array.isArray(input?.subjects) ? [...new Set((input.subjects as unknown[]).map((s) => String(s).trim()).filter(Boolean))] : [];
  if (!MODES.includes(mode)) return fail(400, 'Pick a mode.');
  if (!subjects.length) return fail(400, 'Pick at least one subject.');
  if (subjects.length > MAX_SUBJECTS) return fail(400, `Pick up to ${MAX_SUBJECTS} subjects.`);

  // Weak topics: the 5 weakest across the chosen subjects; subjects with none drop out.
  let focus: (Focus & { correct: number; total: number })[] = [];
  if (mode === 'weak') {
    const weak = await weakFor(user.id, subjects);
    focus = [...weak.values()]
      .flat()
      .sort((a, b) => a.correct / a.total - b.correct / b.total || b.total - a.total)
      .slice(0, MAX_WEAK_TOPICS)
      .map(({ subject, section, topic, level, correct, total }) => ({ subject, section, topic, level, correct, total }));
    if (!focus.length) return fail(400, 'No topics to work on yet in these subjects. Finish a Practice or Exam try first.');
    subjects = subjects.filter((s) => focus.some((f) => f.subject === s));
  }

  const seenRows = await db.examSeen.findMany({ where: { userId: user.id }, select: { questionId: true, lastSeenAt: true, missed: true } });
  const seen = new Map<string, Seen>(seenRows.map((r) => [r.questionId, { at: r.lastSeenAt.getTime(), missed: r.missed }]));
  const picked: QuestionRow[] = [];
  const repeats: string[] = [];
  for (const subject of subjects) {
    const pool = (await db.examQuestion.findMany({ where: { subject, active: true } })) as QuestionRow[];
    if (pool.length < MIN_PER_SUBJECT) return fail(400, `${subject === 'English' ? 'Use of English' : subject} questions are coming soon. Pick another subject for now.`);
    const got = pickQuestions(pool, wanted(mode, subject), mode, seen, Math.random, focus.filter((f) => f.subject === subject));
    picked.push(...orderForTry(got.picked));
    repeats.push(...got.repeats);
  }
  const order: Record<string, number[]> = {};
  for (const q of picked) order[q.id] = optionOrder(q.options);
  const now = Date.now();
  const endsAt = mode === 'warmup' ? null : new Date(now + picked.length * SECONDS_PER_QUESTION * 1000);
  const attempt = await db.examAttempt.create({
    data: {
      id: crypto.randomUUID(),
      userId: user.id,
      exam: 'JAMB',
      subjects,
      mode,
      questionIds: picked.map((q) => q.id),
      optionOrder: order,
      total: picked.length,
      endsAt,
      repeats,
      ...(mode === 'weak' ? { plan: { topics: focus } } : {}),
    },
  });
  // Seen as soon as they are shown.
  const ids = picked.map((q) => q.id);
  await db.examSeen.createMany({ data: ids.map((questionId) => ({ userId: user.id, questionId, lastSeenAt: new Date(now) })), skipDuplicates: true });
  await db.examSeen.updateMany({ where: { userId: user.id, questionId: { in: ids } }, data: { lastSeenAt: new Date(now) } });
  return ok({ id: attempt.id });
}

const presentQuestion = (q: QuestionRow, order: number[], repeats: string[]) => ({
  id: q.id,
  subject: q.subject,
  section: q.section,
  topic: q.topic,
  stem: q.stem,
  passage: q.passage || '',
  options: order.map((i) => q.options[i]),
  missedBefore: repeats.includes(q.id),
});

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
  const repeats = fresh.repeats ?? [];
  const base = { id: fresh.id, exam: fresh.exam, mode: fresh.mode, subjects: fresh.subjects, total: fresh.total, startedAt: fresh.startedAt, endsAt: fresh.endsAt, serverNow: new Date() };
  if (!fresh.finishedAt) {
    return ok({ ...base, status: 'running', questions: qs.map((q) => presentQuestion(q, order[q.id], repeats)), answers: fresh.answers, flags: fresh.flags });
  }
  const answers = fresh.answers as Record<string, number>;
  const reported = new Set(
    (await db.examReport.findMany({ where: { userId: user.id, questionId: { in: fresh.questionIds } }, select: { questionId: true } })).map((r) => r.questionId)
  );
  return ok({
    ...base,
    status: 'finished',
    finishedAt: fresh.finishedAt,
    result: fresh.result,
    questions: qs.map((q) => ({
      ...presentQuestion(q, order[q.id], repeats),
      chosen: typeof answers[q.id] === 'number' ? answers[q.id] : null,
      correct: order[q.id].indexOf(q.answer),
      explanation: q.explanation,
      trap: q.trap || '',
      objective: q.objective || '',
      flagged: fresh.flags.includes(q.id),
      reported: reported.has(q.id),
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

type PlanTopic = Focus & { correct: number; total: number };

async function finish(id: string) {
  const a = await db.examAttempt.findUnique({ where: { id } });
  if (!a || a.finishedAt) return a;
  const qs = await questionsFor(a.questionIds);
  const answers = a.answers as Record<string, number>;
  const order = a.optionOrder as Record<string, number[]>;
  const m = mark(qs, answers, order);
  const end = a.endsAt && Date.now() > a.endsAt.getTime() ? a.endsAt.getTime() : Date.now();
  const usedSeconds = Math.round((end - a.startedAt.getTime()) / 1000);
  // Last time and now, per weak topic (weak topics tries only).
  const plan = (a.plan as { topics?: PlanTopic[] } | null)?.topics ?? [];
  const drill = plan.map((t) => {
    const here = m.items.filter((it) => it.subject === t.subject && it.section === t.section && (t.level === 'section' || it.topic === t.topic));
    const now = { correct: here.filter((h) => h.right).length, total: here.length };
    const better = now.total > 0 && now.correct / now.total > t.correct / t.total;
    return { subject: t.subject, section: t.section, topic: t.topic, level: t.level, before: { correct: t.correct, total: t.total }, now, better };
  });

  // Topics to work on: the last 3 tries of each subject, this one included.
  const earlier = await recentMarked(a.userId, a.subjects, 2);
  const topicsToWork = weakAreas([...[...earlier.values()].flat(), ...m.items], MAX_WEAK_TOPICS);
  const result = {
    correct: m.correct,
    total: m.total,
    perSubject: m.perSubject,
    perSection: m.perSection,
    practiceScore: m.practiceScore,
    scaleMax: m.scaleMax,
    weakTopics: topicsToWork,
    topicsToWork,
    usedSeconds,
    ...(drill.length ? { drill } : {}),
  };
  // Only one finish marks the try, even if two arrive at once.
  const claimed = await db.examAttempt.updateMany({ where: { id, finishedAt: null }, data: { finishedAt: new Date(end), score: m.correct, result } });
  if (!claimed.count) return a;

  // How each question did, and what the student missed (missed ones come back first).
  const right = m.items.filter((i) => i.right).map((i) => i.id);
  const wrong = m.items.filter((i) => !i.right).map((i) => i.id);
  await db.examSeen.createMany({ data: a.questionIds.map((questionId) => ({ userId: a.userId, questionId, lastSeenAt: a.startedAt })), skipDuplicates: true });
  if (right.length) await db.examSeen.updateMany({ where: { userId: a.userId, questionId: { in: right } }, data: { missed: false } });
  if (wrong.length) await db.examSeen.updateMany({ where: { userId: a.userId, questionId: { in: wrong } }, data: { missed: true } });
  const updates = qs
    .filter((q) => typeof answers[q.id] === 'number' && typeof order[q.id]?.[answers[q.id]] === 'number')
    .map((q) => {
      const original = order[q.id][answers[q.id]] + 1; // Postgres arrays count from 1
      const isRight = right.includes(q.id) ? 1 : 0;
      return db.$executeRaw`UPDATE "exam_questions" SET "timesAnswered" = "timesAnswered" + 1, "timesCorrect" = "timesCorrect" + ${isRight},
        "picks"[${original}] = COALESCE("picks"[${original}], 0) + 1 WHERE "id" = ${q.id}`;
    });
  for (let i = 0; i < updates.length; i += 50) await db.$transaction(updates.slice(i, i + 50));

  return a;
}

export async function finishAttemptService(user: AnyUser, id: string) {
  const a = await ownAttempt(user, id);
  if (!a) return fail(404, 'Practice exam not found.');
  await finish(id);
  return getAttemptService(user, id);
}

/* ----------------------------- Report a problem ----------------------------- */

export const REPORT_REASONS: Record<string, string> = {
  wrong_answer: 'The marked answer is wrong',
  unclear: 'The question is unclear',
  typo: "There's a spelling or typing mistake",
  other: 'Something else',
};

export async function reportQuestionService(user: AnyUser, questionId: string, input: Record<string, unknown>) {
  await ensureBank();
  const reason = String(input?.reason ?? '');
  if (!REPORT_REASONS[reason]) return fail(400, "Pick what's wrong with this question.");
  const note = String(input?.note ?? '').trim().slice(0, 1000);
  const seen = await db.examSeen.findUnique({ where: { userId_questionId: { userId: user.id, questionId } } });
  if (!seen) return fail(404, 'Question not found.');
  const attemptId = input?.attemptId ? String(input.attemptId) : null;
  const open = await db.examReport.findFirst({ where: { userId: user.id, questionId, status: 'open' } });
  if (open) await db.examReport.update({ where: { id: open.id }, data: { reason, note, attemptId } });
  else await db.examReport.create({ data: { id: crypto.randomUUID(), userId: user.id, questionId, attemptId, reason, note } });
  return ok({ reported: true }, 'Report sent');
}

export { shuffle };
