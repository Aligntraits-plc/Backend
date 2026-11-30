/*
  Part 1 of the career survey: 15 statements from the IPIP (International
  Personality Item Pool, public domain), three per trait. Most come from the
  Mini IPIP short form; "I am full of ideas" comes from the IPIP Big Five
  markers. Wording lightly adjusted for SS2 and SS3 readers.

  Answers are 1 to 5:
    1 Not like me at all, 2 Not really like me, 3 Not sure, 4 A bit like me, 5 Very much like me.
  A reversed statement counts 6 minus the answer. Each trait adds its three
  answers (3 to 15) and is shown on a 0 to 100 scale: (total - 3) / 12 x 100.

  The frontend keeps the same list in src/data/personality.ts. Keep them in step.
*/

export type TraitKey = 'curiosity' | 'organisation' | 'social' | 'cooperation' | 'calm';

export const TRAITS: Record<TraitKey, { name: string; formal: string }> = {
  curiosity: { name: 'Curiosity', formal: 'Openness' },
  organisation: { name: 'Organisation', formal: 'Conscientiousness' },
  social: { name: 'Social energy', formal: 'Extraversion' },
  cooperation: { name: 'Cooperation', formal: 'Agreeableness' },
  calm: { name: 'Calm under pressure', formal: 'Emotional stability' },
};

export const TRAIT_ORDER: TraitKey[] = ['curiosity', 'organisation', 'social', 'cooperation', 'calm'];

export const PERSONALITY_ITEMS: { id: string; text: string; trait: TraitKey; reversed: boolean }[] = [
  { id: 'p1', text: 'I am the life of the party at gatherings.', trait: 'social', reversed: false },
  { id: 'p2', text: 'I care about how other people feel.', trait: 'cooperation', reversed: false },
  { id: 'p3', text: 'I get my chores and assignments done right away.', trait: 'organisation', reversed: false },
  { id: 'p4', text: 'I get upset easily.', trait: 'calm', reversed: true },
  { id: 'p5', text: 'I have a vivid imagination.', trait: 'curiosity', reversed: false },
  { id: 'p6', text: "I don't talk a lot.", trait: 'social', reversed: true },
  { id: 'p7', text: "I am not interested in other people's problems.", trait: 'cooperation', reversed: true },
  { id: 'p8', text: 'I often forget to put things back in their proper place.', trait: 'organisation', reversed: true },
  { id: 'p9', text: 'I am relaxed most of the time.', trait: 'calm', reversed: false },
  { id: 'p10', text: 'I am not interested in abstract ideas, like theories and big questions.', trait: 'curiosity', reversed: true },
  { id: 'p11', text: 'At gatherings, I talk to a lot of different people.', trait: 'social', reversed: false },
  { id: 'p12', text: 'I can feel what others are feeling.', trait: 'cooperation', reversed: false },
  { id: 'p13', text: 'I like things to be neat and in order.', trait: 'organisation', reversed: false },
  { id: 'p14', text: 'My mood changes a lot.', trait: 'calm', reversed: true },
  { id: 'p15', text: 'I am full of ideas.', trait: 'curiosity', reversed: false },
];

export type TraitScores = Record<TraitKey, number>;

/** Reads the 15 answers. Returns null unless every statement has a whole answer from 1 to 5. */
export function readPersonalityAnswers(raw: unknown): Record<string, number> | null {
  if (!Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const id = String((a as any).id ?? '');
    const value = Number((a as any).value);
    if (!PERSONALITY_ITEMS.some((i) => i.id === id)) continue;
    if (!Number.isInteger(value) || value < 1 || value > 5) return null;
    out[id] = value;
  }
  return PERSONALITY_ITEMS.every((i) => out[i.id] !== undefined) ? out : null;
}

export function scorePersonality(answers: Record<string, number>): { scores: TraitScores; strongest: TraitKey[] } {
  const totals: Record<TraitKey, number> = { curiosity: 0, organisation: 0, social: 0, cooperation: 0, calm: 0 };
  for (const item of PERSONALITY_ITEMS) {
    const v = answers[item.id];
    totals[item.trait] += item.reversed ? 6 - v : v;
  }
  const scores = Object.fromEntries(TRAIT_ORDER.map((k) => [k, Math.round(((totals[k] - 3) / 12) * 100)])) as TraitScores;
  const top = Math.max(...TRAIT_ORDER.map((k) => scores[k]));
  const strongest = TRAIT_ORDER.filter((k) => scores[k] === top);
  return { scores, strongest };
}

/** Traits from highest to lowest; ties keep a fixed order so a report never shuffles. */
export function rankTraits(scores: TraitScores): TraitKey[] {
  return [...TRAIT_ORDER].sort((a, b) => scores[b] - scores[a] || TRAIT_ORDER.indexOf(a) - TRAIT_ORDER.indexOf(b));
}
