/*
  Admission data per university: ranking and demand (applicants per place).

  Admins upload Tosin's research spreadsheets as they are:
    - the public universities file: sheets "Ranking THE 2027" and "Ranking uniRank 2026";
    - the cut-offs and demand file: sheet "Admission Demand".
  Each university is matched to a school in AlignTraits by name. The upload first
  returns a preview (matched and not matched), then saves when confirmed.

  Ranking shown on a course: THE where the school has it (for example "Joint 1st in
  Nigeria", Times Higher Education 2027), otherwise its uniRank group (for example
  "Top 10 in Nigeria", uniRank 2026, online visibility). Always with source and year.

  Table (safety net below): school_admission_data
    schoolId (key), schoolName, theRank, theYear, uniRank, uniGroup, uniYear,
    applicantsPerPlace, demandYear, updatedAt (ms), updatedById
*/
import * as XLSX from 'xlsx';
import { db } from '../../config/db';
import { fail, ok } from '../communityRules';
import { isAdmin } from '../roles';

let ready: Promise<void> | null = null;
export function ensureAdmissionDataTables(): Promise<void> {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "school_admission_data" (
        "schoolId" TEXT NOT NULL,
        "schoolName" TEXT NOT NULL,
        "theRank" TEXT,
        "theYear" INTEGER,
        "uniRank" INTEGER,
        "uniGroup" TEXT,
        "uniYear" INTEGER,
        "applicantsPerPlace" DOUBLE PRECISION,
        "demandYear" INTEGER,
        "updatedAt" BIGINT NOT NULL,
        "updatedById" TEXT,
        CONSTRAINT "school_admission_data_pkey" PRIMARY KEY ("schoolId")
      )`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

export type SchoolData = {
  schoolId: string;
  theRank: string | null;
  theYear: number | null;
  uniRank: number | null;
  uniGroup: string | null;
  uniYear: number | null;
  applicantsPerPlace: number | null;
};

export async function schoolDataFor(schoolIds: string[]): Promise<Map<string, SchoolData>> {
  await ensureAdmissionDataTables();
  if (schoolIds.length === 0) return new Map();
  const rows = await db.$queryRawUnsafe<SchoolData[]>(
    `SELECT "schoolId","theRank","theYear","uniRank","uniGroup","uniYear","applicantsPerPlace" FROM "school_admission_data" WHERE "schoolId" = ANY($1::text[])`,
    schoolIds
  );
  return new Map(rows.map((r) => [r.schoolId, { ...r, uniRank: r.uniRank === null ? null : Number(r.uniRank), applicantsPerPlace: r.applicantsPerPlace === null ? null : Number(r.applicantsPerPlace) }]));
}

const ordinal = (n: number) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

/** The line shown on a course card, or null. Lower order sorts first. */
export function rankingOf(d: SchoolData | undefined): { label: string; source: string; order: number } | null {
  if (!d) return null;
  if (d.theRank) {
    const joint = d.theRank.startsWith('=');
    const n = parseInt(d.theRank.replace(/[^0-9]/g, ''), 10);
    if (n > 0) return { label: `${joint ? 'Joint ' : ''}${ordinal(n)} in Nigeria`, source: `Times Higher Education ${d.theYear || ''}`.trim(), order: n };
  }
  if (d.uniGroup || d.uniRank) {
    const m = String(d.uniGroup || '').match(/\((\d+)\s*-\s*(\d+)\)/);
    const top = m ? Number(m[2]) : d.uniRank ? Math.ceil(d.uniRank / 10) * 10 : 0;
    if (top > 0) return { label: `Top ${top} in Nigeria`, source: `uniRank ${d.uniYear || ''}, online visibility`.replace(' ,', ','), order: 100 + (d.uniRank || top) };
  }
  return null;
}

/* ---------------- Matching names ---------------- */

const STOP = new Set(['university', 'of', 'the', 'state', 'federal', 'and', 'nigeria', 'at']);
const norm = (s: string) =>
  String(s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/,.*$/, ' ') // "UNIVERSITY OF LAGOS, AKOKA" -> "university of lagos"
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** The whole name, with the part after the comma: "federal university of technology akure". */
const fullNorm = (s: string) =>
  String(s || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const words = (s: string) => [...new Set(fullNorm(s).split(' ').filter((w) => w && !STOP.has(w)))];

/*
  Finds the school a name in the sheet means (24 Dec 2026). The whole name is tried first, so
  "Federal University of Technology, Akure" and "..., Minna" are two schools. Without the part
  after the comma, a name only counts when exactly one school has it. When two schools fit
  equally well the name is left unmatched, because a wrong ranking is worse than none.
*/
export function matchSchool(name: string, schools: { id: string; name: string }[]) {
  const whole = fullNorm(name);
  if (!whole) return null;
  const exact = schools.filter((s) => fullNorm(s.name) === whole);
  if (exact.length === 1) return exact[0];
  const short = norm(name);
  const sameStart = schools.filter((s) => norm(s.name) === short);
  // "University of Lagos" for "University of Lagos, Akoka": one of the two has no town.
  const noTown = (x: string) => fullNorm(x) === norm(x);
  if (sameStart.length === 1 && (noTown(name) || noTown(sameStart[0].name))) return sameStart[0];
  const w = words(name);
  if (w.length === 0) return sameStart.length === 1 ? sameStart[0] : null;
  const scored = schools
    .map((s) => {
      const sw = words(s.name);
      return { s, score: sw.length ? w.filter((x) => sw.includes(x)).length / Math.max(w.length, sw.length) : 0 };
    })
    .sort((x, y) => y.score - x.score);
  if (scored[0] && scored[0].score >= 0.75 && !(scored[1] && scored[1].score === scored[0].score)) return scored[0].s;
  return sameStart.length === 1 ? sameStart[0] : null;
}

/* ---------------- Upload ---------------- */

type Parsed = { name: string; theRank?: string; theYear?: number; uniRank?: number; uniGroup?: string; uniYear?: number; applicantsPerPlace?: number; demandYear?: number };

function readSheets(buffer: Buffer): { rows: Parsed[]; found: string[] } {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const found: string[] = [];
  const out = new Map<string, Parsed>();
  const put = (name: string, patch: Partial<Parsed>) => {
    const k = fullNorm(name);
    if (!k) return;
    out.set(k, { ...(out.get(k) || { name }), ...patch });
  };
  const sheet = (re: RegExp) => wb.SheetNames.find((n) => re.test(n));
  const yearOf = (n: string) => Number((n.match(/(20\d\d)/) || [])[1]) || undefined;

  const the = sheet(/^ranking the/i);
  if (the) {
    found.push(the);
    for (const r of XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[the])) {
      const name = String(r['University'] || '').trim();
      const rank = String(r['Nigeria rank'] ?? '').trim();
      if (name && rank) put(name, { theRank: rank, theYear: yearOf(the) });
    }
  }
  const uni = sheet(/^ranking unirank/i);
  if (uni) {
    found.push(uni);
    for (const r of XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[uni])) {
      const name = String(r['University'] || '').trim();
      const rank = parseInt(String(r['Rank'] ?? ''), 10);
      if (name && rank > 0) put(name, { uniRank: rank, uniGroup: String(r['Group'] || '') || undefined, uniYear: yearOf(uni) });
    }
  }
  const demand = sheet(/^admission demand/i);
  if (demand) {
    found.push(demand);
    for (const r of XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[demand])) {
      const name = String(r['University'] || '').trim();
      const key = Object.keys(r).find((k) => /applicants per place/i.test(k));
      const a = key ? Number(String(r[key]).replace(/[^0-9.]/g, '')) : NaN;
      const yKey = Object.keys(r).find((k) => /first-choice utme applicants, 20\d\d/i.test(k));
      if (name && a > 0) put(name, { applicantsPerPlace: a, demandYear: yKey ? yearOf(yKey) : undefined });
    }
  }
  return { rows: [...out.values()], found };
}

export async function uploadAdmissionDataService(admin: { id: string; role?: string }, file: Buffer | undefined, confirm: boolean) {
  if (!isAdmin(admin as any)) return fail(403, 'Only admins can upload admission data.');
  if (!file || file.length === 0) return fail(400, 'Choose the spreadsheet to upload.');
  await ensureAdmissionDataTables();
  let parsed: ReturnType<typeof readSheets>;
  try {
    parsed = readSheets(file);
  } catch {
    return fail(400, 'This file could not be read. Upload the .xlsx file as it was shared.');
  }
  if (parsed.found.length === 0) {
    return fail(400, 'No ranking or demand sheet found. The file needs a sheet called "Ranking THE 2027", "Ranking uniRank 2026" or "Admission Demand".');
  }
  const schools = await db.school.findMany({ select: { id: true, name: true } });
  const matched: { name: string; school: string; schoolId: string; changes: string[] }[] = [];
  const unmatched: string[] = [];
  for (const r of parsed.rows) {
    const s = matchSchool(r.name, schools);
    if (!s) {
      unmatched.push(r.name);
      continue;
    }
    const changes = [
      r.theRank ? `THE ${r.theYear || ''}: ${r.theRank}`.replace('  ', ' ') : '',
      r.uniRank ? `uniRank ${r.uniYear || ''}: ${r.uniRank}`.replace('  ', ' ') : '',
      r.applicantsPerPlace ? `${r.applicantsPerPlace} applicants per place` : '',
    ].filter(Boolean);
    matched.push({ name: r.name, school: s.name, schoolId: s.id, changes });
    if (confirm) {
      await db.$executeRawUnsafe(
        `INSERT INTO "school_admission_data" ("schoolId","schoolName","theRank","theYear","uniRank","uniGroup","uniYear","applicantsPerPlace","demandYear","updatedAt","updatedById")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT ("schoolId") DO UPDATE SET
           "schoolName" = EXCLUDED."schoolName",
           "theRank" = COALESCE(EXCLUDED."theRank", "school_admission_data"."theRank"),
           "theYear" = COALESCE(EXCLUDED."theYear", "school_admission_data"."theYear"),
           "uniRank" = COALESCE(EXCLUDED."uniRank", "school_admission_data"."uniRank"),
           "uniGroup" = COALESCE(EXCLUDED."uniGroup", "school_admission_data"."uniGroup"),
           "uniYear" = COALESCE(EXCLUDED."uniYear", "school_admission_data"."uniYear"),
           "applicantsPerPlace" = COALESCE(EXCLUDED."applicantsPerPlace", "school_admission_data"."applicantsPerPlace"),
           "demandYear" = COALESCE(EXCLUDED."demandYear", "school_admission_data"."demandYear"),
           "updatedAt" = EXCLUDED."updatedAt",
           "updatedById" = EXCLUDED."updatedById"`,
        s.id, s.name, r.theRank ?? null, r.theYear ?? null, r.uniRank ?? null, r.uniGroup ?? null, r.uniYear ?? null,
        r.applicantsPerPlace ?? null, r.demandYear ?? null, Date.now(), admin.id
      );
    }
  }
  return ok(
    { sheets: parsed.found, matched, unmatched, saved: confirm ? matched.length : 0 },
    confirm ? `Saved admission data for ${matched.length} universities` : `Preview: ${matched.length} matched, ${unmatched.length} not matched`
  );
}

export async function listAdmissionDataService() {
  await ensureAdmissionDataTables();
  const rows = await db.$queryRawUnsafe<any[]>(`SELECT * FROM "school_admission_data" ORDER BY "schoolName" ASC LIMIT 1000`);
  return ok(
    rows.map((r) => {
      const d: SchoolData = { ...r, uniRank: r.uniRank === null ? null : Number(r.uniRank), applicantsPerPlace: r.applicantsPerPlace === null ? null : Number(r.applicantsPerPlace) };
      const rank = rankingOf(d);
      return { schoolId: r.schoolId, schoolName: r.schoolName, ranking: rank ? `${rank.label} · ${rank.source}` : null, applicantsPerPlace: d.applicantsPerPlace, updatedAt: Number(r.updatedAt) };
    })
  );
}
