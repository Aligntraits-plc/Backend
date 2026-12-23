/*
  Shared rules for the admin CSV uploads (24 December 2026).

  1. A file on the wrong upload button is refused with a sentence that says where it goes.
     Ten course files once went to "Bulk Upload New" for schools and the site said
     "Schools Uploaded Successfully" while every row failed.
  2. Exam subject and grade columns are read the same way by the course upload and the
     admission logic upload. "Physics/Biology" stays one line with two options.
  3. The reply says what really happened: added, updated, already there, failed.
*/

export type UploadKind = 'schoolAdd' | 'schoolUpdate' | 'courseAdd' | 'courseUpdate' | 'rules';

const has = (fields: string[], name: string) => fields.some((f) => String(f).trim().toLowerCase() === name.toLowerCase());
const hasRules = (fields: string[]) => fields.some((f) => /^(ExamType\d+|ExamType\d+Subjects|Adminrule\d|jambCutOffMark)$/i.test(String(f).trim()));

/** Null when the columns fit this upload. Otherwise one sentence that says where the file goes. */
export function wrongFile(kind: UploadKind, columns: string[] | undefined): string | null {
  const f = (columns || []).filter((c) => String(c).trim());
  if (!f.length) return 'This file has no columns. Download the sample CSV to see how it should look.';
  const course = has(f, 'title') || has(f, 'schoolId');
  const school = has(f, 'name') && has(f, 'schoolType');
  const rulesOnly = has(f, 'id') && hasRules(f) && !has(f, 'price') && !has(f, 'duration');
  const goesTo = school
    ? 'This is a school file. Upload it on the Schools and courses page.'
    : rulesOnly
      ? 'This is an admission logic file. Open a school, click Manage Course, then choose Update Admission Logic.'
      : course
        ? 'This is a course file. Open a school, click Manage Course, then upload it there.'
        : null;
  if (kind === 'schoolAdd' || kind === 'schoolUpdate') {
    if (!has(f, 'name') && (course || rulesOnly)) return goesTo;
    if (kind === 'schoolAdd' && !has(f, 'name')) return 'This file has no "name" column. Download the sample CSV to see how it should look.';
    if (kind === 'schoolAdd' && has(f, 'id')) return 'This file has school IDs, so it changes schools you already have. Choose Bulk Upload Update.';
    if (kind === 'schoolUpdate' && !has(f, 'id')) return 'This file has no school IDs. Choose Bulk Upload New to add schools.';
    return null;
  }
  if (school) return goesTo;
  if (kind === 'courseAdd') {
    if (rulesOnly) return goesTo;
    if (has(f, 'id') && has(f, 'title')) return 'This file has course IDs, so it changes courses you already have. Choose Bulk Upload Update.';
    if (!has(f, 'title')) return 'This file has no "title" column. Download the sample CSV to see how it should look.';
    if (!has(f, 'schoolId') && !has(f, 'schoolName')) return 'This file has no "schoolId" column, so we cannot tell which school each course belongs to.';
    return null;
  }
  if (!has(f, 'id')) return has(f, 'title') ? 'This file has no course IDs. Choose Bulk Upload New to add courses.' : 'This file has no "id" column.';
  if (kind === 'courseUpdate' && rulesOnly) return goesTo;
  if (kind === 'rules' && !hasRules(f)) return 'This file has no admission columns. Choose Bulk Upload Update to change course details.';
  return null;
}

/**
 * One subjects or grades cell. Plain lists ("English,Physics/Biology") and JSON lists
 * (["English", "Physics / Biology"]) both work. An empty cell means "leave it as it is".
 */
export function examListCell(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  const text = String(value).trim();
  if (!text) return undefined;
  if (text.startsWith('[')) {
    // "Government" / "History" (two quoted names) is one line with two options.
    const joined = text.replace(/(["'])\s*\/\s*(["'])/g, '/');
    for (const attempt of [joined, joined.replace(/'/g, '"')]) {
      try {
        const v = JSON.parse(attempt);
        if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
      } catch {
        /* try the next way of reading it */
      }
    }
    return joined.replace(/^\[|\]$/g, '').split(',').map((x) => x.replace(/["']/g, '').trim()).filter(Boolean);
  }
  return text.split(',').map((x) => x.trim()).filter(Boolean);
}

/** For Papa.parse: reads the exam list columns, leaves every other column alone. */
export const examTransform = (value: string, field: string | number): any =>
  typeof field === 'string' && /^ExamType\d+(Subjects|SubGrades)$/.test(field.trim()) ? examListCell(value) : value;

const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/**
 * The admission columns of one row, ready to save, or null when the row has none.
 * Throws a plain sentence when the subjects and the grades do not pair up.
 */
export function rulesOfRow(row: Record<string, any>): Record<string, string | number> | null {
  const out: Record<string, string | number> = {};
  for (let i = 1; i <= 10; i++) {
    const subjects = examListCell(row[`ExamType${i}Subjects`]);
    const grades = examListCell(row[`ExamType${i}SubGrades`]);
    if (blank(row[`ExamType${i}`]) && !subjects && !grades) continue;
    if (!!subjects !== !!grades) throw new Error(`ExamType${i}: Both subjects and grades must be provided together`);
    if (subjects && grades && subjects.length !== grades.length) {
      throw new Error(`ExamType${i}: Number of subjects (${subjects.length}) does not match number of grades (${grades.length})`);
    }
    if (!blank(row[`ExamCountry${i}`])) out[`ExamCountry${i}`] = String(row[`ExamCountry${i}`]).trim();
    if (!blank(row[`ExamType${i}`])) out[`ExamType${i}`] = String(row[`ExamType${i}`]).trim();
    if (subjects) out[`ExamType${i}Subjects`] = JSON.stringify(subjects);
    if (grades) out[`ExamType${i}SubGrades`] = JSON.stringify(grades);
  }
  if (!Object.keys(out).length && blank(row.jambCutOffMark)) return null;
  for (let i = 1; i <= 5; i++) if (!blank(row[`Adminrule${i}`])) out[`Adminrule${i}`] = String(row[`Adminrule${i}`]).trim();
  if (!blank(row.jambCutOffMark)) {
    const mark = Math.round(Number(row.jambCutOffMark));
    if (!Number.isFinite(mark) || mark < 100 || mark > 400) throw new Error('jambCutOffMark must be between 100 and 400');
    out.jambCutOffMark = mark;
  }
  return out;
}

/** Two titles are the same course when only capitals and spacing differ. */
export const sameTitle = (title: unknown) => String(title ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

export type UploadCounts = { added: number; updated: number; skipped: number; failed: number };

/** "717 courses added. 3 failed. Open Bulk center to see why." */
export function uploadMessage(what: 'school' | 'course', c: UploadCounts, rules = false, adding = false): string {
  const n = (k: number) => `${k.toLocaleString('en-NG')} ${k === 1 ? what : `${what}s`}`;
  const parts: string[] = [];
  if (c.added) parts.push(`${n(c.added)} added.`);
  if (c.updated) parts.push(rules ? `Admission rules saved for ${n(c.updated)}.` : `${n(c.updated)} updated.`);
  if (c.skipped) {
    const it = c.skipped === 1 ? 'it' : 'them';
    parts.push(adding ? `${n(c.skipped)} already on the site, so we did not add ${it} again.` : `${n(c.skipped)} already up to date, so nothing changed for ${it}.`);
  }
  if (c.failed) parts.push(`${n(c.failed)} failed. Open Bulk center to see why.`);
  return parts.join(' ') || 'This file has no rows, so nothing changed.';
}
