import crypto from 'crypto';
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { isContentTeam } from '../roles';
import { ensureBank, MIN_PER_SUBJECT, REPORT_REASONS } from './practiceExamService';
import { canonicalSubject, SUBJECTS } from './subjects';

/*
  Admin Quiz section (approved 12 December 2026): Subjects, Questions, Reports, Upload.
  Content team and admins only. Names of students who report are never sent.

  A question is flagged for a check when fewer than 30% of students get it right after
  100 answers. Saving a fixed question closes its open reports.
*/

type AnyUser = { id: string; role: string };
const LOW_RIGHT = 0.3;
const LOW_AFTER = 100;
const LETTERS = ['A', 'B', 'C', 'D'];
const DIFFICULTY = ['', 'Easy', 'Medium', 'Hard'];

const guard = (admin: AnyUser) => (isContentTeam(admin) ? null : fail(403, 'Only the content team can manage quiz questions.'));
const pct = (right: number, answered: number) => (answered ? Math.round((right / answered) * 100) : null);
const isLow = (q: { timesAnswered: number; timesCorrect: number }) => q.timesAnswered >= LOW_AFTER && q.timesCorrect / q.timesAnswered < LOW_RIGHT;

/* ----------------------------- Subjects ----------------------------- */

export async function adminQuizSubjectsService(admin: AnyUser) {
  const no = guard(admin);
  if (no) return no;
  await ensureBank();
  const byDiff = await db.examQuestion.groupBy({ by: ['subject', 'difficulty'], where: { active: true }, _count: { _all: true }, _sum: { timesAnswered: true, timesCorrect: true } });
  const topics = await db.examQuestion.groupBy({ by: ['subject', 'topic'], where: { active: true } });
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const tries: { subject: string; n: bigint }[] = await db.$queryRaw`
    SELECT s AS subject, COUNT(*)::bigint AS n FROM "exam_attempts", unnest("subjects") AS s WHERE "startedAt" >= ${since} GROUP BY s`;
  const reports: { subject: string; n: bigint }[] = await db.$queryRaw`
    SELECT q."subject" AS subject, COUNT(*)::bigint AS n FROM "exam_reports" r JOIN "exam_questions" q ON q."id" = r."questionId"
    WHERE r."status" = 'open' GROUP BY q."subject"`;
  const keys = [...new Set([...SUBJECTS.filter((s) => s.exams.includes('JAMB')).map((s) => s.key), ...byDiff.map((r) => r.subject)])].sort((a, b) => a.localeCompare(b));
  const subjects = keys.map((subject) => {
    const rows = byDiff.filter((r) => r.subject === subject);
    const count = (d: number) => rows.find((r) => r.difficulty === d)?._count._all ?? 0;
    const questions = rows.reduce((a, r) => a + r._count._all, 0);
    const answered = rows.reduce((a, r) => a + (r._sum.timesAnswered ?? 0), 0);
    const right = rows.reduce((a, r) => a + (r._sum.timesCorrect ?? 0), 0);
    return {
      subject,
      questions,
      easy: count(1),
      medium: count(2),
      hard: count(3),
      topics: topics.filter((t) => t.subject === subject).length,
      tries30: Number(tries.find((t) => t.subject === subject)?.n ?? 0),
      averageRight: pct(right, answered),
      openReports: Number(reports.find((r) => r.subject === subject)?.n ?? 0),
      live: questions >= MIN_PER_SUBJECT,
    };
  });
  return ok({
    subjects,
    totals: {
      live: subjects.filter((s) => s.live).length,
      questions: subjects.reduce((a, s) => a + s.questions, 0),
      comingSoon: subjects.filter((s) => !s.live).length,
      openReports: subjects.reduce((a, s) => a + s.openReports, 0),
    },
  });
}

/* ----------------------------- Questions ----------------------------- */

export async function adminQuizQuestionsService(admin: AnyUser, query: Record<string, unknown>) {
  const no = guard(admin);
  if (no) return no;
  await ensureBank();
  const subject = String(query.subject ?? '') || 'English';
  const topic = String(query.topic ?? '');
  const difficulty = Number(query.difficulty) || 0;
  const show = String(query.show ?? 'all'); // all | wrong | reported | hidden
  const q = String(query.q ?? '').trim();
  const page = Math.max(1, Number(query.page) || 1);
  const where: Record<string, unknown> = { subject };
  if (topic) where.topic = topic;
  if (difficulty) where.difficulty = difficulty;
  if (show === 'hidden') where.active = false;
  if (q) where.OR = [{ code: { contains: q, mode: 'insensitive' } }, { stem: { contains: q, mode: 'insensitive' } }];
  const open = await db.examReport.groupBy({ by: ['questionId'], where: { status: 'open' }, _count: { _all: true } });
  const openBy = new Map(open.map((r) => [r.questionId, r._count._all]));
  if (show === 'reported') where.id = { in: [...openBy.keys()] };
  const rows = await db.examQuestion.findMany({
    where,
    select: { id: true, code: true, topic: true, difficulty: true, timesAnswered: true, timesCorrect: true, active: true },
  });
  const list = rows
    .map((r) => ({ ...r, rightPct: pct(r.timesCorrect, r.timesAnswered), low: isLow(r), reports: openBy.get(r.id) ?? 0 }))
    .sort((a, b) =>
      show === 'wrong'
        ? (a.rightPct ?? 101) - (b.rightPct ?? 101) || b.timesAnswered - a.timesAnswered
        : (a.code ?? '').localeCompare(b.code ?? '')
    );
  const PER = 50;
  const allTopics = await db.examQuestion.groupBy({ by: ['topic'], where: { subject } });
  return ok({
    questions: list.slice((page - 1) * PER, page * PER).map((r) => ({
      id: r.id,
      code: r.code ?? r.id.slice(0, 8),
      topic: r.topic,
      difficulty: DIFFICULTY[r.difficulty] ?? 'Medium',
      answered: r.timesAnswered,
      rightPct: r.rightPct,
      low: r.low,
      reports: r.reports,
      active: r.active,
    })),
    total: list.length,
    page,
    pages: Math.max(1, Math.ceil(list.length / PER)),
    topics: allTopics.map((t) => t.topic).sort((a, b) => a.localeCompare(b)),
  });
}

export async function adminQuizQuestionService(admin: AnyUser, id: string) {
  const no = guard(admin);
  if (no) return no;
  const q = await db.examQuestion.findUnique({ where: { id } });
  if (!q) return fail(404, 'Question not found.');
  const reports = await db.examReport.count({ where: { questionId: id, status: 'open' } });
  const picks = q.picks ?? [];
  const totalPicks = picks.reduce((a, b) => a + b, 0);
  const topPick = totalPicks ? picks.indexOf(Math.max(...picks)) : -1;
  const sections = await db.examQuestion.groupBy({ by: ['topic', 'section'], where: { subject: q.subject } });
  return ok({
    id: q.id,
    code: q.code ?? q.id.slice(0, 8),
    subject: q.subject,
    section: q.section,
    topic: q.topic,
    objective: q.objective,
    difficulty: DIFFICULTY[q.difficulty] ?? 'Medium',
    passage: q.passage,
    stem: q.stem,
    options: q.options,
    answer: q.answer,
    explanation: q.explanation,
    trap: q.trap,
    active: q.active,
    answered: q.timesAnswered,
    rightPct: pct(q.timesCorrect, q.timesAnswered),
    low: isLow(q),
    openReports: reports,
    // The wrong option most students pick, to check the marked answer.
    topWrong: topPick >= 0 && topPick !== q.answer ? { letter: LETTERS[topPick], text: q.options[topPick] ?? '', pct: Math.round((picks[topPick] / totalPicks) * 100) } : null,
    topics: sections.map((s) => ({ topic: s.topic, section: s.section })).sort((a, b) => a.topic.localeCompare(b.topic)),
  });
}

export async function adminQuizSaveQuestionService(admin: AnyUser, id: string, input: Record<string, unknown>) {
  const no = guard(admin);
  if (no) return no;
  const q = await db.examQuestion.findUnique({ where: { id } });
  if (!q) return fail(404, 'Question not found.');
  const stem = String(input.stem ?? q.stem).trim();
  const options = Array.isArray(input.options) ? (input.options as unknown[]).map((o) => String(o ?? '').trim()) : q.options;
  const answer = input.answer === undefined ? q.answer : Number(input.answer);
  const difficulty = input.difficulty === undefined ? q.difficulty : DIFFICULTY.indexOf(String(input.difficulty));
  const topic = String(input.topic ?? q.topic).trim();
  if (!stem) return fail(400, 'The question is empty.');
  if (options.length !== 4 || options.some((o) => !o)) return fail(400, 'Fill in all four options.');
  if (!Number.isInteger(answer) || answer < 0 || answer > 3) return fail(400, 'Tick the right option.');
  if (difficulty < 1) return fail(400, 'Difficulty must be Easy, Medium or Hard.');
  if (!topic) return fail(400, 'Pick a topic.');
  // A topic moved to keeps its section and objective from the bank.
  const same = topic === q.topic ? null : await db.examQuestion.findFirst({ where: { subject: q.subject, topic }, select: { section: true, objective: true } });
  await db.examQuestion.update({
    where: { id },
    data: {
      stem,
      options,
      answer,
      difficulty,
      topic,
      explanation: String(input.explanation ?? q.explanation).trim(),
      trap: String(input.trap ?? q.trap).trim(),
      passage: String(input.passage ?? q.passage).trim(),
      ...(same ? { section: same.section, objective: same.objective } : {}),
      // A changed right answer starts its % right afresh.
      ...(answer !== q.answer ? { timesAnswered: 0, timesCorrect: 0, picks: [0, 0, 0, 0] } : {}),
    },
  });
  await db.examReport.updateMany({ where: { questionId: id, status: 'open' }, data: { status: 'closed', closedAt: new Date(), closedById: admin.id } });
  return adminQuizQuestionService(admin, id);
}

export async function adminQuizSetActiveService(admin: AnyUser, id: string, active: unknown) {
  const no = guard(admin);
  if (no) return no;
  const q = await db.examQuestion.findUnique({ where: { id }, select: { id: true } });
  if (!q) return fail(404, 'Question not found.');
  await db.examQuestion.update({ where: { id }, data: { active: !!active } });
  return ok({ active: !!active }, active ? 'Shown to students' : 'Hidden from students');
}

/* ----------------------------- Reports ----------------------------- */

export async function adminQuizReportsService(admin: AnyUser) {
  const no = guard(admin);
  if (no) return no;
  await ensureBank();
  const open = await db.examReport.findMany({ where: { status: 'open' }, orderBy: { createdAt: 'desc' }, take: 300 });
  const ids = [...new Set(open.map((r) => r.questionId))];
  const qs = await db.examQuestion.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, subject: true, timesAnswered: true, timesCorrect: true } });
  const byId = new Map(qs.map((q) => [q.id, q]));
  const count = new Map<string, number>();
  open.forEach((r) => count.set(r.questionId, (count.get(r.questionId) ?? 0) + 1));
  const rows = open.map((r) => {
    const q = byId.get(r.questionId);
    return {
      id: r.id,
      kind: 'report' as const,
      questionId: r.questionId,
      code: q?.code ?? r.questionId.slice(0, 8),
      subject: q?.subject ?? '',
      problem: REPORT_REASONS[r.reason] ?? r.reason,
      note: r.note,
      reports: count.get(r.questionId) ?? 1,
      rightPct: q ? pct(q.timesCorrect, q.timesAnswered) : null,
      createdAt: r.createdAt,
    };
  });
  // Questions most students get wrong show here too, even with no report.
  const low = await db.examQuestion.findMany({
    where: { active: true, timesAnswered: { gte: LOW_AFTER } },
    select: { id: true, code: true, subject: true, timesAnswered: true, timesCorrect: true },
  });
  const lowRows = low
    .filter((q) => isLow(q) && !count.has(q.id))
    .map((q) => ({
      id: `low-${q.id}`,
      kind: 'low' as const,
      questionId: q.id,
      code: q.code ?? q.id.slice(0, 8),
      subject: q.subject,
      problem: `Fewer than 30% right after ${LOW_AFTER} answers`,
      note: '',
      reports: 0,
      rightPct: pct(q.timesCorrect, q.timesAnswered),
      createdAt: null,
    }));
  return ok({ reports: [...rows, ...lowRows], open: open.length });
}

export async function adminQuizCloseReportService(admin: AnyUser, id: string) {
  const no = guard(admin);
  if (no) return no;
  const r = await db.examReport.findUnique({ where: { id } });
  if (!r) return fail(404, 'Report not found.');
  await db.examReport.update({ where: { id }, data: { status: 'closed', closedAt: new Date(), closedById: admin.id } });
  return ok({ closed: true }, 'Report closed');
}

/* ----------------------------- Upload ----------------------------- */

const norm = (k: string) => k.trim().toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z]+/g, ' ').trim();
const COLS: Record<string, string> = {
  'question id': 'code',
  subject: 'subject',
  section: 'section',
  topic: 'topic',
  'syllabus objective': 'objective',
  difficulty: 'difficulty',
  passage: 'passage',
  question: 'stem',
  'option a': 'a',
  'option b': 'b',
  'option c': 'c',
  'option d': 'd',
  answer: 'answer',
  'working explanation': 'explanation',
  working: 'explanation',
  explanation: 'explanation',
  'common trap': 'trap',
};
const fingerprint = (stem: string, options: string[]) => [stem, ...options].map((s) => s.toLowerCase().replace(/\s+/g, ' ').trim()).join('|');

/**
 * Checks (and with confirm, saves) rows in the bank's 15 columns: Question ID, Subject,
 * Section, Topic, Syllabus objective, Difficulty, Passage (if any), Question, Option A to D,
 * Answer, Working / explanation, Common trap. A Question ID already in the bank is updated.
 */
export async function adminQuizUploadService(admin: AnyUser, rows: Record<string, string>[], confirm: boolean) {
  const no = guard(admin);
  if (no) return no;
  await ensureBank();
  if (!rows.length) return fail(400, 'The file has no rows.');
  const missing = ['question id', 'subject', 'topic', 'difficulty', 'question', 'option a', 'option b', 'option c', 'option d', 'answer'].filter(
    (c) => !Object.keys(rows[0]).some((k) => norm(k) === c)
  );
  if (missing.length) return fail(400, `The file is missing these columns: ${missing.join(', ')}.`);

  const existing = await db.examQuestion.findMany({ select: { id: true, code: true, stem: true, options: true } });
  const byCode = new Map(existing.filter((q) => q.code).map((q) => [q.code as string, q]));
  const byPrint = new Map(existing.map((q) => [fingerprint(q.stem, q.options), q.code ?? q.id.slice(0, 8)]));
  const known = new Set(SUBJECTS.map((s) => s.key));
  const seenCodes = new Set<string>();
  const issues: { row: number; code: string; message: string }[] = [];
  const ready: { code: string; isNew: boolean; data: Record<string, unknown> }[] = [];

  rows.forEach((raw, i) => {
    const r: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      const key = COLS[norm(k)];
      if (key && !r[key]) r[key] = String(v ?? '').trim();
    }
    const code = r.code ?? '';
    const options = [r.a, r.b, r.c, r.d].map((o) => o ?? '');
    const subject = canonicalSubject(r.subject ?? '');
    const letter = (r.answer ?? '').toUpperCase();
    const difficulty = ['easy', 'medium', 'hard'].indexOf((r.difficulty ?? '').toLowerCase()) + 1;
    const say = (message: string) => issues.push({ row: i + 2, code: code || `Row ${i + 2}`, message });
    if (!code) return say('Question ID is empty.');
    if (seenCodes.has(code)) return say('This Question ID is in the file twice.');
    seenCodes.add(code);
    if (!r.subject) return say('Subject is empty.');
    if (!known.has(subject)) return say(`Subject "${r.subject}" is not one of the 25 subjects.`);
    if (!r.topic) return say('Topic is empty.');
    if (!difficulty) return say(`Difficulty is "${r.difficulty ?? ''}"; it must be Easy, Medium or Hard.`);
    if (!r.stem) return say('Question is empty.');
    const empty = options.findIndex((o) => !o);
    if (empty >= 0) return say(`Option ${LETTERS[empty]} is empty.`);
    if (!LETTERS.includes(letter)) return say(`Answer is "${r.answer ?? ''}"; it must be A, B, C or D.`);
    const twin = byPrint.get(fingerprint(r.stem, options));
    if (twin && twin !== code) return say(`Same question and options as ${twin}.`);
    byPrint.set(fingerprint(r.stem, options), code);
    ready.push({
      code,
      isNew: !byCode.has(code),
      data: {
        subject,
        section: (r.section ?? '').replace(/^([IVX]+|[A-Z])\.\s+/, ''),
        topic: r.topic,
        objective: r.objective ?? '',
        difficulty,
        passage: r.passage ?? '',
        stem: r.stem,
        options,
        answer: LETTERS.indexOf(letter),
        explanation: r.explanation ?? '',
        trap: r.trap ?? '',
      },
    });
  });

  const added = ready.filter((r) => r.isNew).length;
  const summary = {
    rows: rows.length,
    ready: ready.length,
    added,
    updated: ready.length - added,
    skipped: issues.length,
    subjects: new Set(ready.map((r) => r.data.subject as string)).size,
    issues: issues.slice(0, 200),
    saved: 0,
  };
  if (!confirm || !ready.length) return ok(summary);

  const fresh = ready.filter((r) => r.isNew);
  for (let i = 0; i < fresh.length; i += 500) {
    await db.examQuestion.createMany({
      data: fresh.slice(i, i + 500).map((r) => ({ id: crypto.randomUUID(), exam: 'BOTH', code: r.code, source: 'Admin upload', ...(r.data as object) })) as never,
      skipDuplicates: true,
    });
  }
  for (const r of ready.filter((x) => !x.isNew)) {
    await db.examQuestion.update({ where: { code: r.code }, data: r.data as never });
  }
  return ok({ ...summary, saved: ready.length }, `${ready.length} questions saved`);
}
