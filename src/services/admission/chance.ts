/*
  Estimated chance of admission, from a UTME score and a course's cut-off.

  Agreed with Tosin (29 November 2026):
    - at the cut-off the chance is 50%;
    - 25% above the cut-off is the top of the scale;
    - the top is 95% ("Very likely"), never 100%, because no one can promise admission;
    - 15% below the cut-off is 10%; lower than that is not shown as a match.
  Tiers: Reach 10% to 49%, Realistic match 50% to 79%, Safety net 80% and above.

  Effective cut-off: the course's own cut-off (sum of its JAMB subject scores) plus
    - a course margin for courses in high demand (+40) or medium demand (+20),
      halved at private universities, where competition for places is lower;
    - a school margin from applicants per place (+40 for 10 or more, +25 for 5 to 10,
      +10 for 2 to 5), when the school's demand has been uploaded.
  Margins are only an estimate until departmental cut-offs are uploaded.

  Very competitive courses at public universities (agreed with Tosin, 24 December 2026):
    - for Medicine, Nursing, Law, Pharmacy and similar, all we usually have is the school's
      minimum, far below what those departments take. The estimate is that minimum plus 100
      (Medicine, Dentistry) or 70 (the others). In the 14 course cut-offs published for 2026
      the usual gap was 100 and 70. None of the 14 was for Law, so Law is the least certain.
    - when one of these courses has its own published cut-off (jambCutOffMark), it is used as it
      is, with no margin at all. All other courses keep the margins above.
*/

export const CHANCE_CAP = 95;
export const CHANCE_FLOOR = 10;
export type Tier = 'reach' | 'realistic' | 'safety';
export const TIER_LABELS: Record<Tier, string> = { reach: 'Reach', realistic: 'Realistic match', safety: 'Safety net' };

export function estimateChance(score: number, cutOff: number): number {
  if (!(score > 0) || !(cutOff > 0)) return 0;
  const r = score / cutOff;
  let c: number;
  if (r >= 1.25) c = CHANCE_CAP;
  else if (r >= 1) c = 50 + ((r - 1) / 0.25) * (CHANCE_CAP - 50);
  else if (r >= 0.85) c = CHANCE_FLOOR + ((r - 0.85) / 0.15) * (50 - CHANCE_FLOOR);
  else c = Math.max(0, CHANCE_FLOOR * (r / 0.85) - 1); // below the floor: not a match
  return Math.round(Math.min(CHANCE_CAP, c));
}

export function tierOf(chance: number): Tier | null {
  if (chance >= 80) return 'safety';
  if (chance >= 50) return 'realistic';
  if (chance >= CHANCE_FLOOR) return 'reach';
  return null;
}

export const chanceLabel = (chance: number) => (chance >= CHANCE_CAP ? `${CHANCE_CAP}% · Very likely` : `${chance}%`);

/* ---------------- Demand ---------------- */

const HIGH_DEMAND = [
  'medicine', 'surgery', 'mbbs', 'dentistry', 'dental surgery', 'nursing', 'pharmacy', 'law', 'physiotherapy',
  'medical laboratory', 'radiography', 'optometry', 'computer science', 'software engineering', 'computer engineering',
  'cyber security', 'cybersecurity', 'information technology', 'accounting', 'mass communication', 'electrical',
  'petroleum engineering', 'chemical engineering', 'mechanical engineering', 'economics', 'architecture',
];
const MEDIUM_DEMAND = [
  'engineering', 'biochemistry', 'microbiology', 'business administration', 'banking', 'finance', 'political science',
  'international relations', 'psychology', 'estate management', 'quantity surveying', 'public health', 'nutrition',
  'anatomy', 'physiology', 'marketing', 'actuarial', 'statistics', 'industrial chemistry', 'data science',
];

export type DemandLevel = 'high' | 'medium' | 'standard';
export function courseDemand(title: string): DemandLevel {
  const t = ` ${String(title || '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ')} `;
  if (HIGH_DEMAND.some((k) => t.includes(` ${k}`))) return 'high';
  if (MEDIUM_DEMAND.some((k) => t.includes(` ${k}`))) return 'medium';
  return 'standard';
}

export function schoolMargin(applicantsPerPlace: number | null | undefined): number {
  const a = Number(applicantsPerPlace);
  if (!Number.isFinite(a) || a <= 0) return 0;
  if (a >= 10) return 40;
  if (a >= 5) return 25;
  if (a >= 2) return 10;
  return 0;
}

/** How far above the school's minimum the most competitive courses usually are, or 0. */
export function competitiveGap(title: string): number {
  const t = String(title || '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(education|b ed|bsc ed|nursing education)\b/.test(t)) return 0; // teacher training
  if (/\bveterinary\b/.test(t)) return /\bmedicine\b/.test(t) ? 70 : 0;
  if (/\b(medicine and surgery|mbbs|mb bs|mbchb|bds|dentistry|dental surgery)\b/.test(t)) return 100;
  if (/^(nursing|nursing sciences?|pharmacy|law|civil law|optometry)\b/.test(t)) return 70;
  if (/\b(doctor of (pharmacy|physiotherapy|optometry)|medical laboratory sciences?|radiography|physiotherapy|islamic law|sharia law|international law)\b/.test(t)) return 70;
  return 0;
}

export function effectiveCutOff(input: {
  base: number;
  title: string;
  schoolType?: string | null;
  applicantsPerPlace?: number | null;
  courseMark?: number | null; // the course's own published cut-off (jambCutOffMark), when there is one
}): { cutOff: number; estimated: boolean; demand: DemandLevel } {
  const demand = courseDemand(input.title);
  const isPrivate = String(input.schoolType || '').toUpperCase().includes('PRIVATE');
  const gap = isPrivate ? 0 : competitiveGap(input.title);
  // Only the very competitive courses use their own published mark as it is. Every other course keeps
  // the normal margin, published mark or not (Tosin, 24 Dec 2026). Add Course fills in 160 by itself,
  // so a mark under 180 is taken as the school's minimum.
  const mark = Number(input.courseMark) || 0;
  if (gap && mark >= 180 && Math.round(mark) === Math.round(input.base)) {
    return { cutOff: Math.min(400, Math.round(mark)), estimated: false, demand };
  }
  let course = demand === 'high' ? 40 : demand === 'medium' ? 20 : 0;
  if (isPrivate) course = Math.round(course / 2);
  const school = schoolMargin(input.applicantsPerPlace);
  const margin = isPrivate ? course + school : Math.max(course + school, gap);
  const cutOff = Math.min(400, Math.round(input.base + margin));
  return { cutOff, estimated: margin > 0, demand };
}

/** One plain sentence about the score against the cut-off. */
export function scoreSentence(score: number, cutOff: number, estimated: boolean, predicted: boolean): string {
  const your = predicted ? `Your predicted ${score}` : `Your ${score}`;
  const cut = estimated ? `this course's estimated cut-off of ${cutOff}` : `the cut-off of ${cutOff}`;
  if (score >= cutOff * 1.25) return `${your} is well above ${cut}.`;
  if (score >= cutOff) return `${your} is above ${cut}.`;
  const d = cutOff - score;
  return `${your} is ${d} ${d === 1 ? 'mark' : 'marks'} below ${cut}.`;
}
