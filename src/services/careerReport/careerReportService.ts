/*
  Career reports: the personality report on the Career path page.

  One row per survey taken, so past reports stay readable. The newest row is the
  current report. A student can retake the survey once every 7 days.

  Table (created by the safety net below, times in milliseconds):
    career_reports           id, userId, createdAt, scores, strongest, careers, writing,
                             chosenCareer, chosenAt, feedbackAt, feedbackSkips, source
    career_report_feedback   id, reportId, userId, rating, part, wrong, createdAt

  Feedback (agreed 1 December 2026): a pop-up with three questions. Question 1 is
  rated 1 to 4, an even scale so students can't sit on a middle 3. The pop-up opens
  on at most FEEDBACK_MAX_SHOWS visits per report; "feedbackSkips" counts the times
  it was shown without an answer (the column keeps its first name).
*/
import crypto from 'crypto';
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { readPersonalityAnswers, scorePersonality, TRAITS, rankTraits, type TraitKey, type TraitScores } from './personality';
import { careerLabel, writeReport, type ReportWriting } from './reportWriter';
import { allyReport, fillName } from '../automation/allyReports';
import { rankCareers, subjectFit, type CareerFacts } from './careerRanking';

export const RETAKE_DAYS = 7;
export const FEEDBACK_SCALE = 4;
export const FEEDBACK_MAX_SHOWS = 3;
const DAY = 24 * 60 * 60 * 1000;

let ready: Promise<void> | null = null;
export function ensureCareerReportTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "career_reports" (
        "id" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "createdAt" BIGINT NOT NULL,
        "scores" TEXT NOT NULL,
        "strongest" TEXT NOT NULL,
        "careers" TEXT NOT NULL,
        "writing" TEXT NOT NULL,
        "chosenCareer" TEXT,
        "chosenAt" BIGINT,
        "feedbackAt" BIGINT,
        "feedbackSkips" INTEGER NOT NULL DEFAULT 0,
        "source" TEXT NOT NULL DEFAULT 'survey',
        CONSTRAINT "career_reports_pkey" PRIMARY KEY ("id")
      )`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "career_reports_user_idx" ON "career_reports"("userId", "createdAt")`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "career_report_feedback" (
        "id" TEXT NOT NULL,
        "reportId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "rating" INTEGER NOT NULL,
        "part" TEXT,
        "wrong" TEXT,
        "createdAt" BIGINT NOT NULL,
        CONSTRAINT "career_report_feedback_pkey" PRIMARY KEY ("id")
      )`);
      // Careers the student added to their report themselves (23 Dec 2026). Kept when they retake.
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "added_careers" (
        "userId" TEXT NOT NULL,
        "career" TEXT NOT NULL,
        "createdAt" BIGINT NOT NULL,
        CONSTRAINT "added_careers_pkey" PRIMARY KEY ("userId", "career")
      )`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

type Row = {
  id: string;
  userId: string;
  createdAt: bigint | number;
  scores: string;
  strongest: string;
  careers: string;
  writing: string;
  chosenCareer: string | null;
  chosenAt: bigint | number | null;
  feedbackAt: bigint | number | null;
  feedbackSkips: number;
  source: string;
};

const num = (v: bigint | number | null | undefined) => (v === null || v === undefined ? null : Number(v));
const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export type ReportView = {
  id: string;
  createdAt: number;
  scores: TraitScores;
  ranked: { key: TraitKey; name: string; formal: string; score: number }[];
  strongest: TraitKey[];
  writing: ReportWriting;
  /** Careers the student added with "Add a career", oldest first. Never one already on the report. */
  added: { key: string; label: string }[];
  chosenCareer: string | null;
  feedbackDue: boolean;
};

function present(r: Row, added: string[] = []): ReportView {
  const scores = parse<TraitScores>(r.scores, { curiosity: 0, organisation: 0, social: 0, cooperation: 0, calm: 0 });
  const writing = parse<ReportWriting>(r.writing, { heroLine: '', who: ['', ''], strengths: [], growth: [], careers: [] });
  const suggested = new Set(writing.careers.map((c) => c.key));
  return {
    id: r.id,
    createdAt: Number(r.createdAt),
    scores,
    ranked: rankTraits(scores).map((k) => ({ key: k, name: TRAITS[k].name, formal: TRAITS[k].formal, score: scores[k] })),
    strongest: r.strongest.split(',').filter(Boolean) as TraitKey[],
    writing,
    added: added.filter((k) => !suggested.has(k)).map((k) => ({ key: k, label: careerLabel(k) })),
    chosenCareer: r.chosenCareer,
    // Until answered, the pop-up may open on up to three visits.
    feedbackDue: num(r.feedbackAt) === null && r.feedbackSkips < FEEDBACK_MAX_SHOWS,
  };
}

async function latestRow(userId: string): Promise<Row | null> {
  const rows = await db.$queryRawUnsafe<Row[]>(`SELECT * FROM "career_reports" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, userId);
  return rows[0] || null;
}

/** The careers this student added themselves, oldest first. */
async function addedCareers(userId: string): Promise<string[]> {
  const rows = await db.$queryRawUnsafe<{ career: string }[]>(`SELECT "career" FROM "added_careers" WHERE "userId" = $1 ORDER BY "createdAt", "career"`, userId);
  return rows.map((r) => r.career);
}

/** Every career AlignTraits has courses for. "Mid-Level Mgmt" is left out: it reads "Management" too, so a report could show it twice. */
function allCareers(): string[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { CAREER_COURSES } = require('../admission/courseMatchService');
  return Object.keys(CAREER_COURSES).filter((k) => k !== 'Mid-Level Mgmt');
}

/** When this student may take the survey again, or null if they can now. */
export async function retakeAvailableAt(userId: string): Promise<number | null> {
  await ensureCareerReportTables();
  const last = await latestRow(userId);
  if (!last) return null;
  const at = Number(last.createdAt) + RETAKE_DAYS * DAY;
  return at > Date.now() ? at : null;
}

const longDate = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Africa/Lagos' });

/**
 * Checks the 15 answers before the survey is saved. Returns an error reply, or the scores.
 * Call it before anything else is saved, so a refused retake changes nothing.
 */
export async function checkPersonality(userId: string | null, raw: unknown) {
  const answers = readPersonalityAnswers(raw);
  if (!answers) return { error: fail(400, 'Answer all 15 statements in part 1 of the survey.', { code: 'PERSONALITY_INCOMPLETE' }) };
  if (userId) {
    const at = await retakeAvailableAt(userId);
    if (at) return { error: fail(429, `You can retake the survey on ${longDate(at)}. One retake every ${RETAKE_DAYS} days.`, { code: 'RETAKE_TOO_SOON', retakeAt: at }) };
  }
  return { result: scorePersonality(answers) };
}

/**
  Saves a new report from scores and the careers the career questions picked. When Ally on reports
  is on (22 Dec 2026), Ally may pick the careers and write the report; the rules fill in whatever
  Ally doesn't (part off, too slow, or an answer that can't be used). Returns the careers kept.
*/
export async function createReport(
  userId: string,
  scores: TraitScores,
  strongest: TraitKey[],
  careers: string[],
  source = 'survey',
  extra: { answers?: { question: string; answer: string }[]; careerScores?: Record<string, number> } = {}
) {
  await ensureCareerReportTables();
  const user = await db.user.findUnique({ where: { id: userId }, select: { firstname: true } });
  const firstName = (user?.firstname || '').trim();
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  let cleanCareers = careers.filter((c) => c && c !== 'Undetermined').slice(0, 4);
  // 23 Dec 2026: rank every career by subjects, answers and personality (see ./careerRanking).
  let facts: CareerFacts[] | undefined;
  if (extra.careerScores && Object.keys(extra.careerScores).length) {
    const subjects = await subjectFit(userId).catch(() => null);
    facts = rankCareers(allCareers(), extra.careerScores, scores, subjects);
    cleanCareers = facts.slice(0, 4).map((f) => f.key);
  }
  const ally = await allyReport({ scores, answers: extra.answers || [], ruleCareers: cleanCareers, careerScores: extra.careerScores || {}, facts }).catch(() => null);
  if (ally?.careers) cleanCareers = ally.careers.map((c) => c.key);
  const writing: ReportWriting & { by?: { report: boolean; careers: boolean } } = writeReport({ firstName, scores, careers: cleanCareers, seed: `${userId}:${createdAt}` });
  if (ally?.careers) {
    const reasons = new Map(ally.careers.map((c) => [c.key, c.reason]));
    writing.careers = writing.careers.map((c) => ({ ...c, reason: fillName(reasons.get(c.key) || c.reason, firstName) }));
  }
  if (ally?.writing) {
    const w = ally.writing;
    if (w.heroLine) writing.heroLine = fillName(w.heroLine, firstName);
    if (w.who) writing.who = [fillName(w.who[0], firstName), fillName(w.who[1], firstName)];
    if (w.strengths) writing.strengths = w.strengths.map((x) => fillName(x, firstName));
    if (w.growth) writing.growth = w.growth.map((x) => fillName(x, firstName));
  }
  if (ally) writing.by = { report: !!ally.writing, careers: !!ally.careers };
  await db.$executeRawUnsafe(
    `INSERT INTO "career_reports" ("id","userId","createdAt","scores","strongest","careers","writing","source") VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    id, userId, createdAt, JSON.stringify(scores), strongest.join(','), JSON.stringify(cleanCareers), JSON.stringify(writing), source
  );
  return { id, careers: cleanCareers };
}

/* ----------------------------- Student endpoints ----------------------------- */

type AnyUser = { id: string };

export async function myReportService(user: AnyUser) {
  await ensureCareerReportTables();
  const [row, added, old, me] = await Promise.all([
    latestRow(user.id),
    addedCareers(user.id),
    db.careerResult.findUnique({ where: { userId: user.id }, select: { id: true } }),
    db.user.findUnique({ where: { id: user.id }, select: { firstname: true, lastname: true, region: true } }),
  ]);
  const at = row ? Number(row.createdAt) + RETAKE_DAYS * DAY : null;
  const school = await db.partnerSchoolStudent
    .findUnique({ where: { userId: user.id }, select: { classLevel: true, removedAt: true } })
    .catch(() => null);
  return ok({
    report: row ? present(row, added) : null,
    // Took the old survey only: ask them to take the new one to get a personality report.
    hasOldResult: !row && !!old,
    retakeAt: at && at > Date.now() ? at : null,
    student: {
      firstname: me?.firstname || '',
      name: `${me?.firstname || ''} ${me?.lastname || ''}`.trim(),
      region: me?.region || null,
      classLevel: school && !school.removedAt ? school.classLevel : null,
    },
  });
}

export async function myReportsService(user: AnyUser) {
  await ensureCareerReportTables();
  const rows = await db.$queryRawUnsafe<Row[]>(`SELECT * FROM "career_reports" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 50`, user.id);
  const old = await db.careerResult.findUnique({ where: { userId: user.id }, select: { createdAt: true, recommendedCareers: true } });
  const list = rows.map((r, i) => {
    const strongest = r.strongest.split(',').filter(Boolean) as TraitKey[];
    return {
      id: r.id,
      createdAt: Number(r.createdAt),
      current: i === 0,
      strongest: strongest.map((k) => TRAITS[k]?.name || k).join(' and '),
      chosenCareer: r.chosenCareer ? careerLabel(r.chosenCareer) : null,
    };
  });
  // The old survey's result, shown at the end so nothing a student had disappears.
  const oldEntry = old && (rows.length === 0 || Number(rows[rows.length - 1].createdAt) > old.createdAt.getTime())
    ? [{ id: 'old', createdAt: old.createdAt.getTime(), current: false, strongest: '', chosenCareer: null, old: true, careers: old.recommendedCareers.map(careerLabel) }]
    : [];
  return ok([...list, ...oldEntry]);
}

export async function oneReportService(user: AnyUser, id: string) {
  await ensureCareerReportTables();
  const rows = await db.$queryRawUnsafe<Row[]>(`SELECT * FROM "career_reports" WHERE "id" = $1 AND "userId" = $2`, id, user.id);
  if (!rows[0]) return fail(404, 'Report not found.');
  return ok(present(rows[0]));
}

/** Remembers which career the student tapped, for Past reports. */
export async function chooseCareerService(user: AnyUser, input: Record<string, unknown>) {
  await ensureCareerReportTables();
  const row = await latestRow(user.id);
  if (!row) return fail(404, 'Take the career survey first.');
  const careers = [...parse<string[]>(row.careers, []), ...(await addedCareers(user.id))];
  const career = typeof input?.career === 'string' ? input.career : '';
  if (!careers.includes(career)) return fail(400, 'Pick one of the careers on your report.');
  await db.$executeRawUnsafe(`UPDATE "career_reports" SET "chosenCareer" = $1, "chosenAt" = $2 WHERE "id" = $3`, career, Date.now(), row.id);
  return ok({ career, label: careerLabel(career) });
}

/* ----------------------------- "Add a career" (23 Dec 2026) ----------------------------- */

/** Careers not on the report yet, A to Z, for the "Add a career" list. */
export async function careersToAddService(user: AnyUser) {
  await ensureCareerReportTables();
  const row = await latestRow(user.id);
  if (!row) return fail(404, 'Take the career survey first.');
  const on = new Set([...parse<string[]>(row.careers, []), ...(await addedCareers(user.id))]);
  const labels = new Set([...on].map(careerLabel));
  const list = allCareers()
    .filter((k) => !on.has(k) && !labels.has(careerLabel(k)))
    .map((k) => ({ key: k, label: careerLabel(k) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return ok(list);
}

/** Puts a career the student picked on their report, so its courses can be matched. */
export async function addCareerService(user: AnyUser, input: Record<string, unknown>) {
  await ensureCareerReportTables();
  const row = await latestRow(user.id);
  if (!row) return fail(404, 'Take the career survey first.');
  const career = typeof input?.career === 'string' ? input.career : '';
  if (!allCareers().includes(career)) return fail(400, 'Pick a career from the list.');
  if (!parse<string[]>(row.careers, []).includes(career)) {
    await db.$executeRawUnsafe(`INSERT INTO "added_careers" ("userId","career","createdAt") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, user.id, career, Date.now());
  }
  return ok(present(row, await addedCareers(user.id)));
}

/** Takes a career the student added off their report. Saved courses stay. */
export async function removeCareerService(user: AnyUser, career: string) {
  await ensureCareerReportTables();
  const row = await latestRow(user.id);
  if (!row) return fail(404, 'Take the career survey first.');
  await db.$executeRawUnsafe(`DELETE FROM "added_careers" WHERE "userId" = $1 AND "career" = $2`, user.id, String(career || ''));
  return ok(present(row, await addedCareers(user.id)));
}

const PARTS = ['Personality', 'Strengths and growth', 'Career paths'];

export async function reportFeedbackService(user: AnyUser, input: Record<string, unknown>) {
  await ensureCareerReportTables();
  const row = await latestRow(user.id);
  if (!row) return fail(404, 'Take the career survey first.');
  const rating = Number(input?.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > FEEDBACK_SCALE) {
    return fail(400, `Choose how well the report describes you, from 1 to ${FEEDBACK_SCALE}.`);
  }
  const part = typeof input?.part === 'string' && PARTS.includes(input.part) ? input.part : null;
  const wrong = typeof input?.wrong === 'string' ? input.wrong.trim().slice(0, 1000) : '';
  if (num(row.feedbackAt) !== null) return ok({ saved: false }, 'Thanks, we already have your feedback on this report.');
  await db.$executeRawUnsafe(
    `INSERT INTO "career_report_feedback" ("id","reportId","userId","rating","part","wrong","createdAt") VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    crypto.randomUUID(), row.id, user.id, rating, part, wrong || null, Date.now()
  );
  await db.$executeRawUnsafe(`UPDATE "career_reports" SET "feedbackAt" = $1 WHERE "id" = $2`, Date.now(), row.id);
  return ok({ saved: true }, 'Thank you for your feedback');
}

/** The pop-up opened on this visit. Counted when it opens, so closing the tab counts too. */
export async function feedbackShownService(user: AnyUser) {
  await ensureCareerReportTables();
  const row = await latestRow(user.id);
  if (!row || num(row.feedbackAt) !== null) return ok({ counted: false });
  await db.$executeRawUnsafe(`UPDATE "career_reports" SET "feedbackSkips" = "feedbackSkips" + 1 WHERE "id" = $1`, row.id);
  return ok({ counted: true, showsLeft: Math.max(0, FEEDBACK_MAX_SHOWS - row.feedbackSkips - 1) });
}

/** Admins: how the reports are landing. */
export async function feedbackSummaryService() {
  await ensureCareerReportTables();
  const rows = await db.$queryRawUnsafe<{ rating: number; part: string | null; wrong: string | null; createdAt: bigint }[]>(
    `SELECT "rating","part","wrong","createdAt" FROM "career_report_feedback" ORDER BY "createdAt" DESC LIMIT 500`
  );
  const count = rows.length;
  const average = count ? Math.round((rows.reduce((a, r) => a + Number(r.rating), 0) / count) * 10) / 10 : null;
  const parts = Object.fromEntries(PARTS.map((p) => [p, rows.filter((r) => r.part === p).length]));
  return ok({ count, average, scale: FEEDBACK_SCALE, parts, recent: rows.filter((r) => r.wrong).slice(0, 20).map((r) => ({ rating: Number(r.rating), wrong: r.wrong, createdAt: Number(r.createdAt) })) });
}

/** The current report for the parent link and the counsellor's printout. */
export async function reportForUser(userId: string): Promise<ReportView | null> {
  await ensureCareerReportTables();
  const row = await latestRow(userId);
  return row ? present(row, await addedCareers(userId)) : null;
}
