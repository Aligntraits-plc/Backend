/*
  Nigerian senior secondary subjects for practice exams (asked for on 4 December 2026).
  Every subject shows on the setup screen; one with no questions yet shows as "coming soon"
  until the content team adds questions for it.

  `exams` says which exam offers the subject. The key is what is stored on each question;
  the screen names a few differently per exam (English is "Use of English" for JAMB and
  "English Language" for WAEC; Financial Accounting is "Principles of Accounts" for JAMB).
*/

export type SubjectInfo = { key: string; exams: ('JAMB' | 'WAEC')[] };

const BOTH: ('JAMB' | 'WAEC')[] = ['JAMB', 'WAEC'];
const WAEC_ONLY: ('JAMB' | 'WAEC')[] = ['WAEC'];

export const SUBJECTS: SubjectInfo[] = [
  // Core
  { key: 'English', exams: BOTH },
  { key: 'Mathematics', exams: BOTH },
  // Sciences
  { key: 'Physics', exams: BOTH },
  { key: 'Chemistry', exams: BOTH },
  { key: 'Biology', exams: BOTH },
  { key: 'Agricultural Science', exams: BOTH },
  { key: 'Further Mathematics', exams: WAEC_ONLY },
  { key: 'Geography', exams: BOTH },
  { key: 'Computer Studies', exams: BOTH },
  { key: 'Physical and Health Education', exams: BOTH },
  { key: 'Technical Drawing', exams: WAEC_ONLY },
  { key: 'Animal Husbandry', exams: WAEC_ONLY },
  // Commercial
  { key: 'Economics', exams: BOTH },
  { key: 'Commerce', exams: BOTH },
  { key: 'Financial Accounting', exams: BOTH },
  { key: 'Book Keeping', exams: WAEC_ONLY },
  { key: 'Marketing', exams: WAEC_ONLY },
  { key: 'Office Practice', exams: WAEC_ONLY },
  { key: 'Insurance', exams: WAEC_ONLY },
  { key: 'Data Processing', exams: WAEC_ONLY },
  // Arts and humanities
  { key: 'Government', exams: BOTH },
  { key: 'Literature in English', exams: BOTH },
  { key: 'History', exams: BOTH },
  { key: 'Christian Religious Studies', exams: BOTH },
  { key: 'Islamic Studies', exams: BOTH },
  { key: 'Civic Education', exams: WAEC_ONLY },
  { key: 'Fine Art', exams: BOTH },
  { key: 'Music', exams: BOTH },
  { key: 'Home Economics', exams: BOTH },
  { key: 'Food and Nutrition', exams: WAEC_ONLY },
  { key: 'Catering Craft Practice', exams: WAEC_ONLY },
  // Languages
  { key: 'French', exams: BOTH },
  { key: 'Arabic', exams: BOTH },
  { key: 'Hausa', exams: BOTH },
  { key: 'Igbo', exams: BOTH },
  { key: 'Yoruba', exams: BOTH },
];

/** Other names people use for a subject, mapped to its key (lower case). */
const ALIASES: Record<string, string> = {
  'use of english': 'English',
  'english language': 'English',
  maths: 'Mathematics',
  'general mathematics': 'Mathematics',
  'further maths': 'Further Mathematics',
  'agric': 'Agricultural Science',
  'agriculture': 'Agricultural Science',
  'principles of accounts': 'Financial Accounting',
  accounting: 'Financial Accounting',
  'literature': 'Literature in English',
  'crs': 'Christian Religious Studies',
  'crk': 'Christian Religious Studies',
  'christian religious knowledge': 'Christian Religious Studies',
  'irs': 'Islamic Studies',
  'irk': 'Islamic Studies',
  'islamic religious studies': 'Islamic Studies',
  'computer science': 'Computer Studies',
  'ict': 'Computer Studies',
  'phe': 'Physical and Health Education',
  'art': 'Fine Art',
  'fine arts': 'Fine Art',
  'visual art': 'Fine Art',
  'civic': 'Civic Education',
};

/** The stored name for a subject typed in a CSV: catalogue name, alias, or as typed. */
export function canonicalSubject(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ');
  const low = t.toLowerCase();
  const hit = SUBJECTS.find((s) => s.key.toLowerCase() === low);
  if (hit) return hit.key;
  return ALIASES[low] ?? t;
}

/** Every subject an exam offers with how many questions the bank has (0 = coming soon). */
export function subjectsWithCounts(exam: 'JAMB' | 'WAEC', counts: Map<string, number>) {
  const listed = SUBJECTS.filter((s) => s.exams.includes(exam)).map((s) => ({ subject: s.key, questions: counts.get(s.key) ?? 0 }));
  // Subjects the content team added that are not in the list still show.
  const extra = [...counts.entries()].filter(([k]) => !listed.some((l) => l.subject === k)).map(([subject, questions]) => ({ subject, questions }));
  return [...listed, ...extra].sort((a, b) => a.subject.localeCompare(b.subject));
}
