/*
  Writes each student's report wording from their own scores, with no AI.

  How it stays personal:
    - every sentence slot has its own small library, chosen by the student's
      score level on that trait (high, middle or low);
    - the opening and bridge depend on the student's top two traits (10 pairings);
    - each slot has two or three hand-written variants, picked with a seed made
      from the student's id and the report time, so two students with similar
      scores still read different words;
    - the student's name, their real scores and their own four careers are
      woven in.
  Same inputs always give the same words, so a reload, the parent link and the
  printout match.

  House rules for every line: no promises of admission, no labels or
  diagnoses, growth points framed as things to practise.
*/
import { rankTraits, TRAITS, type TraitKey, type TraitScores } from './personality';

type Level = 'high' | 'mid' | 'low';
const levelOf = (n: number): Level => (n >= 67 ? 'high' : n >= 34 ? 'mid' : 'low');

/** Small, stable string hash (FNV-1a), so the same seed always picks the same variants. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
const pick = <T>(list: T[], seed: string, slot: string): T => list[hash(`${seed}|${slot}`) % list.length];
const fill = (s: string, name: string) => s.replace(/\{name\}/g, name);

/* ---------- Opening line (top trait) ---------- */
const OPENERS: Record<TraitKey, string[]> = {
  curiosity: [
    '{name} is often the one asking "what if?" before anyone else in the room.',
    '{name} tends to notice the questions other people walk past.',
    '{name} enjoys problems that have more than one possible answer.',
    "{name}'s mind tends to wander towards new possibilities, in a good way.",
  ],
  organisation: [
    '{name} likes to know what the plan is, and then likes to see it through.',
    '{name} is the kind of student whose notes others ask to borrow.',
    'When something needs to be done properly, {name} is often the person people trust with it.',
    '{name} tends to feel best when work is planned and finished on time.',
  ],
  social: [
    '{name} tends to bring energy into a room rather than take it out.',
    '{name} is often happiest when there are people around to talk, plan and laugh with.',
    'Put {name} in a group, and the conversation usually gets going.',
    '{name} finds it easy to start conversations and keep them going.',
  ],
  cooperation: [
    '{name} tends to notice how other people are feeling, sometimes before they say anything.',
    '{name} is often the person friends go to when something is wrong.',
    'For {name}, how people are treated matters as much as getting the job done.',
    '{name} tends to make people around feel heard.',
  ],
  calm: [
    '{name} tends to stay steady when things around get busy or tense.',
    'When pressure builds, {name} usually keeps a clear head.',
    "{name} is not easily rattled, and that steadiness is a real strength.",
    '{name} tends to take setbacks in stride and keep going.',
  ],
};
const BALANCED_OPENERS = [
  "{name}'s answers show a balanced mix of styles rather than one strong pull.",
  '{name} sits near the middle on most traits, which often means being able to adapt to different situations.',
];

/* ---------- Second sentence (what the top trait looks like) ---------- */
const TOP_DETAIL: Record<TraitKey, string[]> = {
  curiosity: [
    'Your answers show a strong pull towards new ideas and a vivid imagination, and you seem happiest when you can explore rather than just memorise.',
    'Your answers point to a lively imagination and a real interest in how and why things work.',
    'You said you are full of ideas, and the rest of your answers back that up.',
  ],
  organisation: [
    'Your answers show you like order, get tasks done early and keep track of what needs doing.',
    "Your answers point to someone who plans ahead and doesn't like leaving work until the last minute.",
    'You told us you like things neat and in order, and you tend to get tasks done straight away.',
  ],
  social: [
    'Your answers show you enjoy meeting new people and that talking things through gives you energy.',
    'Your answers point to someone who speaks up easily and enjoys being part of the action.',
    'You told us you talk to lots of different people at gatherings, and that shows in your other answers too.',
  ],
  cooperation: [
    'Your answers show real care for other people and an ability to feel what they are going through.',
    'Your answers point to someone who listens well and wants everyone in a group to be okay.',
    "You told us you can feel what others are feeling, and that care runs through your answers.",
  ],
  calm: [
    "Your answers show you stay relaxed most of the time and don't get upset easily.",
    'Your answers point to someone whose mood stays fairly even, even when things go wrong.',
    'You told us you are relaxed most of the time, and your other answers agree.',
  ],
};

/* ---------- Bridge between the top two traits ---------- */
const PAIRS: Record<string, string[]> = {
  'curiosity+cooperation': [
    'You also care about the people around you, so your ideas tend to come with a question about who they will help.',
    'You also care how others feel, which keeps your ideas grounded in what people actually need.',
    'Pairing curiosity with care for others is a strong mix for work that helps people.',
  ],
  'curiosity+organisation': [
    'You also like order, which means your ideas are more likely to turn into finished work than stay in your head.',
    'You also like to plan, so you can take a new idea and give it a clear shape.',
    'Curiosity with a sense of order means you can explore and still deliver.',
  ],
  'curiosity+social': [
    'You also enjoy people, so you are likely to share ideas out loud and build on what others say.',
    'You also get energy from others, which makes brainstorming in a group feel natural to you.',
    'Curiosity plus social energy makes you good at getting others excited about an idea.',
  ],
  'curiosity+calm': [
    'You also stay steady under pressure, which gives your ideas room to grow when others rush.',
    'You also keep calm when things get tense, so you can think creatively even close to a deadline.',
    'Curiosity and calm together help you stay with a hard problem until it makes sense.',
  ],
  'organisation+social': [
    'You also enjoy people, which makes you a natural at organising group work and keeping everyone on track.',
    'You also like being around others, so you may often end up coordinating the group.',
    'Order plus social energy is a useful mix for leading group projects.',
  ],
  'organisation+cooperation': [
    'You also care about others, so you are likely to be the dependable friend who keeps promises.',
    'You also care how people feel, which means you plan with everyone in mind, not just the task.',
    'Being organised and caring makes you someone teachers and friends can count on.',
  ],
  'organisation+calm': [
    'You also stay calm under pressure, so deadlines and exams are less likely to throw you.',
    'You also keep a cool head, which helps you stick to a plan when things get busy.',
    'Being organised and steady helps you prepare well and perform on the day.',
  ],
  'social+cooperation': [
    'You also care how people feel, which helps you bring different people together.',
    'You also listen well, so people tend to feel included when you are around.',
    'Social energy with care for others makes you good at making new people feel welcome.',
  ],
  'social+calm': [
    'You also stay steady when things get tense, so people may look to you when a group needs direction.',
    'You also keep calm, which helps you speak up clearly even when the stakes are high.',
    'Social energy and calm together help you speak confidently in front of others.',
  ],
  'cooperation+calm': [
    'You also stay calm, which makes you someone others find easy to talk to when things are hard.',
    'You also keep a steady mood, so friends may lean on you when they are stressed.',
    'Care for others with a steady mood makes you a calming presence in a group.',
  ],
};
const pairKey = (a: TraitKey, b: TraitKey) => {
  const order: TraitKey[] = ['curiosity', 'organisation', 'social', 'cooperation', 'calm'];
  return order.indexOf(a) < order.indexOf(b) ? `${a}+${b}` : `${b}+${a}`;
};
const NO_STRONG_SECOND = [
  'Your other traits are more balanced, which gives you room to adapt to different kinds of work.',
  'The rest of your answers sit closer to the middle, so you can lean different ways depending on the situation.',
];

/* ---------- One sentence per remaining trait, by level ---------- */
const TRAIT_LINES: Record<TraitKey, Record<Level, string[]>> = {
  curiosity: {
    high: ["You enjoy new ideas and are likely to ask questions others don't think of.", 'You like exploring new topics, even outside what the syllabus asks.', 'You like exploring a topic beyond what the teacher covered.'],
    mid: ['You are open to new ideas, but you also like to know that something works before you commit to it.', 'You enjoy fresh ideas when they have a clear use.', 'You are curious about some topics and happy to stick with the basics in others.'],
    low: ['You prefer practical, proven ways of doing things over abstract theories.', 'You like learning that is hands-on and useful straight away.', 'You would rather master what works than keep chasing something new.'],
  },
  organisation: {
    high: ['You like a plan and tend to finish what you start.', 'You keep track of your work and rarely leave things to chance.', 'You rarely miss a deadline, because you plan for it early.'],
    mid: ["You like some structure, but you don't need every step planned before you start.", "You can be organised when it matters, and flexible when it doesn't.", 'Some weeks you plan everything, other weeks you go with the flow.'],
    low: ['You work best with flexibility and may leave some tasks until later than you planned.', 'You prefer to keep things loose and decide as you go.', 'You often do your best work in a burst close to the deadline.'],
  },
  social: {
    high: ['You get energy from people and enjoy being in the middle of things.', 'You speak up easily and enjoy meeting new people.', 'Group work tends to bring out your best.'],
    mid: ['You enjoy company, but you also value quiet time to think.', "You can speak up in a group, though you don't always need to.", 'You are comfortable in a group and comfortable on your own.'],
    low: [
      'In group work you probably listen first and speak when you have something worth adding, rather than filling the silence.',
      'You tend to think things through quietly before sharing them.', 'You recharge best with a little quiet time after busy days.'],
  },
  cooperation: {
    high: ['You care how others feel and work hard to keep the peace.', 'You are patient with people and quick to help.', 'You go out of your way to help classmates who are struggling.'],
    mid: ['You care about people, but you can also stand your ground when something matters to you.', "You are kind, but you won't simply agree to keep everyone happy.", 'You help when you can, and you also know when to focus on your own work.'],
    low: ["You are direct and say what you think, even when it isn't what people want to hear.", 'You tend to focus on the task more than on keeping everyone comfortable.', 'You value honesty over keeping everyone comfortable.'],
  },
  calm: {
    high: [
      'When exams and deadlines pile up you usually stay steady, which gives you room to think clearly when others rush.',
      'Setbacks rarely knock you off course for long.', 'You tend to stay calm in moments that make others nervous.'],
    mid: [
      'Most of the time you stay steady, though big pressure can still unsettle you for a while.',
      'You handle everyday stress well, and bigger setbacks take a little longer to shake off.', 'You keep steady on most days, and you are learning to handle the harder ones.'],
    low: [
      'You feel things strongly, so busy or tense moments can affect your mood more than you would like.',
      'Your feelings can rise quickly under pressure, which also means you notice quickly when something is wrong.', 'Pressure can feel heavy at times, and that is something you can build tools for.'],
  },
};
const CLOSERS = [
  'None of these is better or worse than another; together they describe how you tend to work.',
  'Knowing this can help you choose study habits, subjects and careers that suit you.',
  'Use this as a starting point to talk with your parents or counsellor about what suits you.',
  'Your scores are a snapshot of today; people grow, and so can these.',
  'The careers below build on these strengths, so start with the one that feels closest.',
];

/* ---------- Strengths and growth ---------- */
const STRENGTHS: Record<TraitKey, string[]> = {
  curiosity: ['You come up with fresh ideas when a group is stuck.', 'You ask good questions and enjoy learning how things work.', 'You can see more than one way to solve a problem.'],
  organisation: ['You plan ahead and finish tasks on time.', 'People can rely on you to do what you said you would.', 'You keep your work neat and easy to follow.'],
  social: ['You speak up easily and get conversations going.', 'You make new friends and connections without much effort.', 'You bring energy to group work.'],
  cooperation: ['You notice how others feel and adjust how you work with them.', 'You are a good listener, so people trust you.', 'You help groups find common ground.'],
  calm: ['You keep a cool head when work piles up.', 'You bounce back from setbacks fairly quickly.', 'You think clearly when others panic.'],
};
const OVERUSE: Record<TraitKey, string> = {
  curiosity: 'Finish one idea before starting the next. A short checklist for each project helps.',
  organisation: "Leave room for change. Not every plan has to be perfect before you start.",
  social: 'Make time for quiet study. Some work goes faster on your own.',
  cooperation: 'Make room for your own view. Being kind can include saying no and giving honest feedback.',
  calm: 'Check in with how others feel. What seems small to you may matter a lot to them.',
};
const GROWTH: Record<TraitKey, string[]> = {
  curiosity: ['Try one new subject, book or club this term, just to see what you like.', 'When something new comes up, ask one "why" question before deciding it is not for you.'],
  organisation: ["Plan study time in blocks so big tasks don't wait until the last week.", 'Use a simple planner or phone reminder for assignments and deadlines.'],
  social: ['Speak up early in group discussions, even with a half-formed idea.', 'Try answering one question in class each day to build confidence.'],
  cooperation: ['Before giving your view, ask how the other person sees it.', 'Notice when a friend goes quiet, and check in with them.'],
  calm: ['Build a short routine for stressful days, like a walk or a few slow breaths.', 'Break big exams into small daily goals so pressure builds more slowly.'],
};

/* ---------- Careers ---------- */
const CAREER_FIT: Record<string, [TraitKey, TraitKey, string]> = {
  IT: ['curiosity', 'organisation', 'building, testing and fixing digital things'],
  Engineering: ['curiosity', 'organisation', 'designing and building things that work'],
  'Data Science': ['curiosity', 'organisation', 'finding patterns in numbers'],
  Research: ['curiosity', 'calm', 'digging deep into hard questions'],
  Writing: ['curiosity', 'calm', 'turning ideas into words'],
  Medicine: ['cooperation', 'calm', 'caring for patients, even under pressure'],
  Nursing: ['cooperation', 'calm', 'looking after sick people and helping them recover'],
  Pharmacy: ['organisation', 'calm', 'careful, exact work with medicines'],
  Healthcare: ['cooperation', 'calm', 'caring for people when they need it most'],
  Psychology: ['cooperation', 'curiosity', 'understanding why people think and act as they do'],
  Counseling: ['cooperation', 'calm', 'listening to people and guiding them'],
  'Social Work': ['cooperation', 'social', 'supporting families and communities'],
  Teaching: ['cooperation', 'social', 'explaining ideas and helping others grow'],
  HR: ['cooperation', 'social', 'helping teams work well together'],
  Law: ['social', 'calm', 'making a strong case and staying composed'],
  Government: ['organisation', 'calm', 'steady, careful public service'],
  Accounting: ['organisation', 'calm', 'careful, exact work with numbers'],
  Finance: ['organisation', 'calm', 'planning money and managing risk'],
  Banking: ['organisation', 'social', 'serving customers and handling money carefully'],
  Economics: ['curiosity', 'organisation', 'understanding how money and markets behave'],
  Marketing: ['social', 'curiosity', 'creative ideas that reach people'],
  Sales: ['social', 'calm', 'persuading people and building relationships'],
  'Public Relations': ['social', 'cooperation', 'telling stories and building trust'],
  Business: ['social', 'organisation', 'leading projects and making decisions'],
  Management: ['organisation', 'social', 'leading teams and planning work'],
  'Mid-Level Mgmt': ['organisation', 'cooperation', 'keeping teams and processes running'],
  Entrepreneurship: ['curiosity', 'social', 'starting something new and selling the idea'],
  Startups: ['curiosity', 'calm', 'building something new where things change fast'],
  Consulting: ['curiosity', 'social', 'solving problems for different clients'],
  'Support/Admin': ['organisation', 'cooperation', 'keeping things organised and running smoothly'],
};
export const CAREER_LABELS: Record<string, string> = {
  IT: 'IT and software',
  HR: 'Human resources',
  'Mid-Level Mgmt': 'Management',
  'Support/Admin': 'Administration',
  'Data Science': 'Data science',
  'Public Relations': 'Public relations',
  'Social Work': 'Social work',
  Counseling: 'Counselling',
};
export const careerLabel = (c: string) => CAREER_LABELS[c] || c;
const TRAIT_PHRASE: Record<TraitKey, string> = {
  curiosity: 'curiosity',
  organisation: 'sense of order',
  social: 'social energy',
  cooperation: 'care for others',
  calm: 'calm under pressure',
};
const TAGS = ['BEST FIT', 'ALSO A GOOD FIT', 'ALSO A GOOD FIT', 'WORTH A LOOK'];

/* ---------- Hero line under "strongest trait" ---------- */
const HERO: Record<TraitKey, string> = {
  curiosity: "You're drawn to new ideas, big questions and fresh ways of doing things.",
  organisation: 'You like a plan, finish what you start and keep your work in order.',
  social: 'You get energy from people and enjoy being where the action is.',
  cooperation: 'You put people first, listen well and help a group find common ground.',
  calm: 'You stay steady when things get busy and recover quickly from setbacks.',
};

const SCORE_LINES = [
  '{top} is your highest score at {n} out of 100, with {second} next at {m}.',
  'Your scores put {top} first ({n}) and {second} second ({m}).',
  'Out of 100, you scored {n} for {top} and {m} for {second}, your two highest.',
];
const CAREER_LINKS = [
  'That mix helps explain why {career} came up first in your careers.',
  'It is also why {career} sits at the top of your careers below.',
  '{career}, your first career below, builds on exactly these traits.',
];

export type ReportWriting = {
  heroLine: string;
  who: [string, string];
  strengths: string[];
  growth: string[];
  careers: { key: string; label: string; tag: string; reason: string }[];
};

export function writeReport(input: { firstName: string; scores: TraitScores; careers: string[]; seed: string }): ReportWriting {
  const name = (input.firstName || '').trim() || 'This student';
  const seed = input.seed;
  const s = input.scores;
  const ranked = rankTraits(s);
  const [top, second, ...rest] = ranked;
  const balanced = s[top] < 50;

  // Paragraph 1: opener, what the top trait looks like, bridge to the second trait.
  const p1: string[] = [];
  p1.push(fill(balanced ? pick(BALANCED_OPENERS, seed, 'open-bal') : pick(OPENERS[top], seed, 'open'), name));
  p1.push(balanced ? `${TRAITS[top].name} comes through most clearly. ${pick(TOP_DETAIL[top], seed, 'top')}` : pick(TOP_DETAIL[top], seed, 'top'));
  p1.push(s[second] >= 55 ? pick(PAIRS[pairKey(top, second)], seed, 'pair') : pick(NO_STRONG_SECOND, seed, 'nosecond'));
  p1.push(
    pick(SCORE_LINES, seed, 'score')
      .replace('{top}', TRAITS[top].name.toLowerCase())
      .replace('{second}', TRAITS[second].name.toLowerCase())
      .replace('{n}', String(s[top]))
      .replace('{m}', String(s[second]))
      .replace(/^./, (c) => c.toUpperCase())
  );

  // Paragraph 2: one line for each remaining trait (strongest first), then a closer.
  const p2 = rest.map((t) => pick(TRAIT_LINES[t][levelOf(s[t])], seed, `line-${t}`));
  if (s[second] < 55) p2.unshift(pick(TRAIT_LINES[second][levelOf(s[second])], seed, `line-${second}`));
  const firstCareer = input.careers.find((c) => c && c !== 'Undetermined');
  if (firstCareer) p2.push(pick(CAREER_LINKS, seed, 'link').replace('{career}', careerLabel(firstCareer)));
  p2.push(pick(CLOSERS, seed, 'close'));

  // Strengths: one from each of the top traits that are at least in the middle, then more from the top trait.
  const strengths: string[] = [];
  for (const t of ranked) {
    if (strengths.length >= 3) break;
    if (s[t] >= 34) strengths.push(pick(STRENGTHS[t], seed, `str-${t}`));
  }
  const spare = STRENGTHS[top].filter((x) => !strengths.includes(x));
  while (strengths.length < 3 && spare.length) strengths.push(spare.shift()!);

  // Growth: the top trait's "too much of a good thing" when it is very high, then the lowest traits.
  const growth: string[] = [];
  if (s[top] >= 75) growth.push(OVERUSE[top]);
  for (const t of [...ranked].reverse()) {
    if (growth.length >= 3) break;
    if (t === top && growth.length) continue;
    const line = pick(GROWTH[t], seed, `grow-${t}`);
    if (!growth.includes(line)) growth.push(line);
  }

  // Careers: a reason tied to whichever of the career's two traits the student scores higher on.
  const careers = input.careers.slice(0, 4).map((key, i) => {
    const fit = CAREER_FIT[key] || [top, second, 'this kind of work'];
    const [a, b, phrase] = fit;
    const best = s[a] >= s[b] ? a : b;
    const low = s[a] < 34 && s[b] < 34;
    const reason = low
      ? `This came from your interests. It may stretch your ${TRAIT_PHRASE[best]} in a good way.`
      : pick([`Your ${TRAIT_PHRASE[best]} suits ${phrase}.`, `This path calls for ${phrase}, and your ${TRAIT_PHRASE[best]} fits it well.`], seed, `career-${key}`);
    return { key, label: careerLabel(key), tag: TAGS[i] || 'WORTH A LOOK', reason };
  });

  return {
    heroLine: balanced ? `Your answers show a balanced mix, with ${TRAITS[top].name.toLowerCase()} coming through most.` : HERO[top],
    who: [p1.join(' '), p2.join(' ')],
    strengths,
    growth,
    careers,
  };
}
