import { normSubject } from './admissionRules';

/*
  How a course's subjects read on the course page (option 1, approved by Tosin 24 Dec 2026).

    - up to 5 choices are written out with slashes: "Government / Geography / Biology";
    - longer lists get a short name, "Any other subject" or "Any 2 Science subjects", and the
      student opens the full list with "See the subjects";
    - lines that ask for the same thing are put together: "Any 4 other subjects".

  A short name is only used when the list really covers it. "Any Science subject" needs Physics,
  Chemistry and Biology to be in the list (or already compulsory). Anything else says how many
  subjects there are to choose from.
*/

const WRITTEN_OUT = 5;

const SCIENCE = ['mathematics', 'physics', 'chemistry', 'biology', 'agricultural science', 'further mathematics', 'geography', 'computer studies', 'information and communication technology', 'food and nutrition', 'technical drawing', 'statistics', 'health education', 'physical and health education'];
const ARTS = ['government', 'history', 'literature in english', 'christian religious studies', 'islamic religious studies', 'economics', 'geography', 'fine art', 'fine arts', 'visual arts', 'music', 'french', 'arabic', 'hausa', 'igbo', 'yoruba', 'marketing', 'civic education'];
const SOCIAL = ['economics', 'government', 'geography', 'commerce', 'financial accounting', 'civic education', 'marketing', 'business studies', 'insurance', 'history'];
const CORE = {
  science: ['physics', 'chemistry', 'biology'],
  arts: ['government', 'history', 'literature in english', 'christian religious studies', 'islamic religious studies'],
  social: ['economics', 'government', 'commerce', 'financial accounting'],
};

export type SubjectLine = {
  /** What the student reads: "English", "Physics / Biology", "Any 4 other subjects". */
  name: string;
  /** How many of the course's subjects this line stands for. */
  count: number;
  grade?: string;
  /** The full list behind a short name, or null when the name already says everything. */
  options: string[] | null;
};

const SMALL = new Set(['in', 'and', 'of']);
export const subjectName = (s: string) =>
  s === 'information and communication technology'
    ? 'ICT'
    : s
        .split(' ')
        .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
        .join(' ');

/** The group a long list stands for, or null. `needed` are subjects the course already asks for. */
function groupOf(options: string[], needed: Set<string>): string | null {
  const have = new Set(options);
  const covers = (core: string[]) => core.every((s) => have.has(s) || needed.has(s));
  const inside = (...lists: string[][]) => options.every((s) => lists.some((l) => l.includes(s)));
  if (covers(CORE.science) && covers(CORE.arts) && covers(CORE.social)) return 'other';
  if (inside(SCIENCE) && covers(CORE.science)) return 'Science';
  if (inside(SOCIAL) && covers(CORE.social)) return 'Social Science';
  if (inside(ARTS) && covers(CORE.arts)) return 'Arts';
  if (inside(ARTS, SOCIAL) && covers(CORE.arts) && covers(CORE.social)) return 'Arts or Social Science';
  if (inside(SCIENCE, SOCIAL) && covers(CORE.science) && covers(CORE.social)) return 'Science or Social Science';
  return null;
}

const plural = (n: number) => (n === 1 ? 'subject' : 'subjects');

export function subjectLines(requirements: string[][], grades?: string[]): SubjectLine[] {
  const needed = new Set(requirements.filter((o) => o.length === 1).map((o) => o[0]));
  const merged: { options: string[]; key: string; grade?: string; count: number }[] = [];
  requirements.forEach((raw, i) => {
    const options = [...new Set(raw.map(normSubject))].filter(Boolean);
    if (!options.length) return;
    const grade = grades?.[i];
    const key = `${[...options].sort().join('|')}#${grade || ''}`;
    const same = options.length > 1 ? merged.find((m) => m.key === key) : undefined;
    if (same) same.count++;
    else merged.push({ options, key, grade, count: 1 });
  });
  return merged.map(({ options, grade, count }) => {
    const names = options.map(subjectName);
    const base = { count, ...(grade ? { grade } : {}) };
    if (options.length <= WRITTEN_OUT) {
      const list = names.join(' / ');
      return { ...base, name: count === 1 ? list : count >= options.length ? list : `Any ${count} of ${list}`, options: null };
    }
    const group = groupOf(options, needed);
    const name =
      group === 'other'
        ? count === 1 ? 'Any other subject' : `Any ${count} other subjects`
        : group
          ? count === 1 ? `Any ${group} subject` : `Any ${count} ${group} subjects`
          : `Any ${count === 1 ? 'one' : count} of these ${options.length} ${plural(options.length)}`;
    return { ...base, name, options: names };
  });
}
