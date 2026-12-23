import { db } from '../../config/db';
import { sendNotice, siteUrl } from '../rolesMail';
import { ALLY_ID, ensureAlly } from './ally';
import { ALLY_RULES, askJson, AutomationStopped } from './claude';
import { createDraft, ensureAutomationTables, finishRun, getSettings, startRun, updateDraft } from './store';

/*
  Ally in team messages (21 Dec 2026, approved by Tosin).

  When a student messages the AlignTraits team, Ally replies within a minute, from 7:00 a.m.
  to 9:00 p.m. Lagos time, labelled as AI. It answers questions about using AlignTraits and
  general questions about courses, subjects, JAMB and studying. It never answers payment
  problems, refunds, account access, worries or safety, or complaints: those get a short "passed
  to the team" reply, a "Needs the team" tag in the admin inbox and an email to admins. A message
  that sounds like a student may be at risk is marked urgent, and Ally adds no advice of its own.
  The student can always ask for a person.

  23 Dec 2026 (approved by Tosin): Ally used to pass on almost everything. A greeting, a general
  question or an answer that could not be read all counted as "not sure", and one handover kept
  Ally quiet until a person replied. Now it greets people itself, asks one question when a
  message is unclear, tries again when an answer cannot be read, and after a "not sure" handover
  it still answers the next question it can. The first question stays tagged for the team.
*/

export type TeamFlag = { threadId: string; status: 'ally' | 'team'; reason: string | null; urgent: boolean; updatedAt: Date };

let ready: Promise<void> | null = null;
const ensureFlags = () => {
  if (!ready) {
    ready = (async () => {
      await ensureAutomationTables();
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "team_thread_flags" (
        "threadId" TEXT NOT NULL,
        "status" TEXT NOT NULL,
        "reason" TEXT,
        "urgent" BOOLEAN NOT NULL DEFAULT false,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "team_thread_flags_pkey" PRIMARY KEY ("threadId")
      )`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
};

export async function getFlags(threadIds: string[]): Promise<Record<string, TeamFlag>> {
  if (!threadIds.length) return {};
  await ensureFlags();
  const rows = (await db.$queryRawUnsafe(`SELECT * FROM "team_thread_flags" WHERE "threadId" = ANY($1::text[])`, threadIds)) as TeamFlag[];
  return Object.fromEntries(rows.map((r) => [r.threadId, r]));
}
async function setFlag(threadId: string, status: 'ally' | 'team', reason: string | null, urgent: boolean) {
  await ensureFlags();
  await db.$executeRawUnsafe(
    `INSERT INTO "team_thread_flags" ("threadId", "status", "reason", "urgent", "updatedAt") VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
     ON CONFLICT ("threadId") DO UPDATE SET "status" = EXCLUDED."status", "reason" = EXCLUDED."reason",
       "urgent" = EXCLUDED."urgent" OR ("team_thread_flags"."urgent" AND EXCLUDED."status" = 'team'), "updatedAt" = CURRENT_TIMESTAMP`,
    threadId,
    status,
    reason,
    urgent,
  );
}
/** A team member replied: the conversation is no longer waiting for the team. */
export async function clearFlag(threadId: string) {
  await ensureFlags();
  await db.$executeRawUnsafe(`DELETE FROM "team_thread_flags" WHERE "threadId" = $1`, threadId);
}

/** Public: is Ally answering team messages right now? */
export async function allyTeamOn() {
  const s = await getSettings();
  return s.enabled && s.features.allyTeam.on;
}
const lagosHour = (d = new Date()) => (d.getUTCHours() + 1) % 24;
export const inAllyHours = (d = new Date()) => lagosHour(d) >= 7 && lagosHour(d) < 21;

/* Words that mean a person must answer at once, checked before anything else. */
const URGENT = /\b(suicid\w*|kill (my ?self|myself)|end (it all|my life)|want to die|don'?t want to (live|be alive)|hurt(ing)? my ?self|self[- ]?harm|cut(ting)? my ?self|abus(e|ed|ing)|rap(e|ed)|beat(s|ing)? me|touch(ed|es|ing) me|threaten\w*|blackmail\w*|kidnap\w*)\b/i;

/* What Ally may say about AlignTraits. Keep this in step with the product. */
export const ALLY_FACTS = `About AlignTraits (only use these facts):
- AlignTraits helps students see the courses and universities they can realistically get into, with an estimated chance of admission and year one cost. It never promises admission.
- Free: the career survey and personality report, Community, Explore courses (search and filters).
- The career survey has 30 questions and takes about 7 minutes. It gives a personality report and 4 careers. It can be taken again after 7 days. A student who prefers another career taps "Add a career" on the report.
- Each career opens its courses in three groups. Reach: a stretch for the student. Realistic match: they meet the requirements. Safety net: they are well above what is needed. Students can save courses, and each course page shows the requirements, year one cost and how the student compares.
- No results yet: choose "I don't have my results yet" on Add your results, use the last two school terms, and every match is marked as predicted.
- Paid plans: Quarterly Access Plan, 3 months for ₦3,700; Full Year Access Plan, 12 months for ₦9,900 (about ₦825 a month). Same 4 features in both: your chance of admission at every course, course matches with year one cost, the full Admission report to share with parents, practice exams in all 25 JAMB subjects. One payment, no automatic renewal. Paying again before the plan ends adds time on top.
- Payment is by card or bank transfer through Paystack. The receipt goes to the email used to pay. A parent can pay from the report the student shares with them (Share with a parent), choosing 3 months or a full year.
- A school that partners with AlignTraits gives its students a school code, entered when choosing a plan.
- Practice exams: in Workshop, Practice exams. Pick subjects and a mode, read the rules, then start; starting a paper needs a plan.
- Results: students add O'level and UTME results in Settings or from the dashboard; matches and chances use them.
- Settings: Profile (name, photo, class, school, contacts, parents), Academic records, My reports, Financing (budget and scholarships), Password and security, Plan and billing. The sign in email can only be changed by the team.
- A student can delete their account in Settings, Password and security. It is deleted 3 days later, unless they change their mind.
- Ambassadors: applications open on 4 January 2027, on the AlignTraits Community page. Under 18s need a parent or guardian to agree.
- Parents and guardians: up to 2 can be added in Settings, Profile.
- Community: channels, events with reminders, news, and private messages with the AlignTraits team. Community rules: be kind, keep personal details private, share official sources, never pay anyone to speed up results or admission.
- Help by email: support@aligntraits.com.`;

const handoverText = (first: string, reason: string, urgent: boolean) =>
  urgent
    ? `Thank you for telling us, ${first}. I have passed this to the AlignTraits team so a person can reply to you as soon as possible.`
    : reason === 'payment'
      ? `Thanks for telling us, ${first}. I have passed this to the AlignTraits team, and a person will check your payment and reply here, usually within a day. You don't need to pay again.`
      : reason === 'person'
        ? `Of course, ${first}. I have passed this to the AlignTraits team, and a person will reply here, usually within a day.`
        : `Thanks, ${first}. I have passed this to the AlignTraits team, and a person will reply here, usually within a day.`;

/* A greeting or a thank you on its own needs no thinking and no team. */
const GREETING = /^(?:(?:hi+|hello+|hey+|helo|good\s*(?:morning|afternoon|evening|day)|greetings|how\s*far|how are you(?: doing)?|what'?s up|sup|yo|please|pls|ally|sir|ma|there|dear|admin|team|aligntraits|anybody|anyone|here|is|online)[\s,.!?👋🏽🏾🏿😊🙏]*)+$/iu;
const THANKS = /^(?:(?:ok(?:ay)?|alright|all right|thanks?(?: you)?|thank u|thx|tnx|many|so much|very much|a lot|great|noted|got it|understood|sir|ma|ally|god bless(?: you)?|you|and|i will|will do|nice|cool|perfect)[\s,.!?👍🏽🏾🏿😊🙏❤️]*)+$/iu;
const hello = (first: string) => `Hello ${first}, I'm Ally, the AlignTraits AI assistant. What would you like help with? I can explain your report and course matches, adding your results, plans and practice exams, or answer questions about courses, subjects and JAMB.`;
const welcome = (first: string) => `You're welcome, ${first}. Send me a message any time you have another question.`;

const REASON_LABEL: Record<string, string> = {
  payment: 'payment',
  refund: 'refund',
  account: 'account access',
  wellbeing: 'wellbeing',
  safety: 'safety',
  complaint: 'complaint',
  unsure: 'Ally was not sure',
  person: 'asked for a person',
  other: 'other',
};

async function postAlly(threadId: string, body: string) {
  await ensureAlly();
  const now = new Date();
  const row = await db.communityTeamMessage.create({ data: { threadId, senderId: ALLY_ID, fromStaff: true, body } });
  await db.communityTeamThread.update({ where: { id: threadId }, data: { lastMessageAt: now } });
  return row.id;
}

async function tellAdmins(thread: { id: string }, student: { firstname: string; lastname: string }, reason: string, urgent: boolean, message: string) {
  try {
    const admins = await db.user.findMany({ where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] as any } }, select: { email: true, firstname: true } });
    const name = `${student.firstname} ${student.lastname ? `${student.lastname[0]}.` : ''}`.trim();
    await Promise.all(
      admins.map((a) =>
        sendNotice({
          to: a.email,
          subject: `${urgent ? 'Urgent: ' : ''}${name} needs the AlignTraits team (${REASON_LABEL[reason] || reason})`,
          name: a.firstname || 'there',
          label: urgent ? 'Urgent' : 'Team messages',
          headline: urgent ? `${name} may need help now` : `${name} needs a person from the team`,
          lines: [`Ally passed this conversation to the team: ${REASON_LABEL[reason] || reason}.`, `Their message: "${message.slice(0, 400)}"`, urgent ? 'Please reply as soon as you can.' : 'Please reply within a day.'],
          ctaUrl: `${siteUrl()}/admin/community?tab=inbox&thread=${thread.id}`,
          ctaLabel: 'Open the conversation',
          footer: 'You get this email because you answer AlignTraits team messages.',
        }),
      ),
    );
  } catch (e) {
    console.error('Could not email admins about a handover:', e);
  }
}

async function record(threadId: string, messageId: string, action: 'answer' | 'ask' | 'handover', reason: string | null, urgent: boolean, question: string, body: string) {
  const id = await createDraft({
    feature: 'allyTeam',
    title: action !== 'handover' ? `${action === 'ask' ? 'Asked back' : 'Answered'}: "${question.slice(0, 100)}${question.length > 100 ? '...' : ''}"` : `Handed to the team (${REASON_LABEL[reason || 'other']}): "${question.slice(0, 90)}${question.length > 90 ? '...' : ''}"`,
    detail: urgent ? 'Urgent' : action === 'ask' ? 'Ally asked for more detail' : action === 'answer' ? 'Ally answered' : 'Needs the team',
    payload: { threadId, messageId, action, reason, urgent, question: question.slice(0, 800), body },
  });
  await updateDraft(id, { status: 'auto', applied: { messageId }, decidedByName: 'Ally', decidedAt: new Date() });
}

/* The last check on what Ally wrote: no promises, no made up chances, no phone numbers or other emails. */
const UNSAFE_REPLY = /(?<!\b(?:not|never|cannot|can't|can|nobody|no one|no)\s+)\bguarantee[ds]?\b|\b(?:100% (?:sure|chance)|you will (?:definitely|surely) (?:be admitted|get in|gain admission)|your chance (?:is|of admission is))\b|(?:\+?234|\b0)[789][01]\d{8}|[\w.+-]+@(?!aligntraits\.com\b)[\w-]+\.\w+/i;

/** Called after a student's message is saved. Never throws. */
export async function allyTeamReply(thread: { id: string }, student: { id: string; firstname: string; lastname: string }, message: string, opts: { delayMs?: number } = {}) {
  try {
    const first = (student.firstname || 'there').trim().split(/\s+/)[0];
    const urgentWords = URGENT.test(message);
    const flags = await getFlags([thread.id]);
    const flag = flags[thread.id];

    // Possible danger: always flag for the team, whether Ally is on or not.
    if (urgentWords) {
      const wasTeam = flag?.status === 'team';
      await setFlag(thread.id, 'team', 'wellbeing', true);
      if (!wasTeam || !flag?.urgent) await tellAdmins(thread, student, 'wellbeing', true, message);
      if ((await allyTeamOn()) && !wasTeam) {
        const id = await postAlly(thread.id, handoverText(first, 'wellbeing', true));
        await record(thread.id, id, 'handover', 'wellbeing', true, message, handoverText(first, 'wellbeing', true));
      }
      return;
    }
    if (!(await allyTeamOn()) || !inAllyHours()) return;
    // With the team until someone replies. After a "not sure" handover Ally may still answer the
    // next question; the tag stays, so the team does not lose the first one.
    const waiting = flag?.status === 'team';
    if (waiting && (flag.urgent || !['unsure', 'other'].includes(flag.reason || ''))) return;

    // A person from the team is in the conversation: Ally stays out.
    const recentStaff = await db.communityTeamMessage.findFirst({
      where: { threadId: thread.id, fromStaff: true, senderId: { not: ALLY_ID }, createdAt: { gte: new Date(Date.now() - 2 * 3600000) } },
    });
    if (recentStaff) return;

    const simple = message.length <= 60 ? (GREETING.test(message.trim()) ? hello(first) : THANKS.test(message.trim()) ? welcome(first) : '') : '';
    if (simple) {
      if (waiting) return;
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const id = await postAlly(thread.id, simple);
      await setFlag(thread.id, 'ally', null, false);
      await record(thread.id, id, 'answer', null, false, message, simple);
      return;
    }

    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    const history = await db.communityTeamMessage.findMany({ where: { threadId: thread.id }, orderBy: { createdAt: 'desc' }, take: 8 });
    const convo = history
      .reverse()
      .map((m) => `${m.senderId === ALLY_ID ? 'Ally' : m.fromStaff ? 'Team' : 'Student'}: ${m.body.slice(0, 600)}`)
      .join('\n');
    // Two questions back in a row is enough: after that a person helps.
    const mine = history.filter((m) => m.fromStaff).slice(-2);
    const askedTwice = mine.length === 2 && mine.every((m) => m.senderId === ALLY_ID && m.body.trim().endsWith('?'));

    const run = await startRun('allyTeam', false, 'claude');
    let parsed: any = null;
    try {
      const ask = () => askJson<any>({
        run,
        system: `${ALLY_RULES}\nYou are Ally, the AlignTraits AI assistant, replying in a student's private conversation with the AlignTraits team. The student is probably under 18.`,
        prompt: `${ALLY_FACTS}

Conversation so far (latest last):
${convo}

Decide what to do with the student's latest message.
- "answer" whenever you can help. That is most messages:
  1. How to use AlignTraits: only from the facts above. Do not invent features, prices, dates or rules.
  2. General questions about choosing a course or career, what a course is like, which JAMB subjects usually go with a kind of course, how UTME, Post UTME, O'level, Direct Entry and CAPS work, and how to study or prepare. Explain what is generally true in Nigeria, in plain words. Exact requirements, cut-off marks, dates and fees differ by school and year: do not state them, and point to the course page on AlignTraits, the JAMB brochure or the school's official site. When a part of AlignTraits helps with the question, name it.
  Reply in under 600 characters, warm and plain, speaking to the student. If you only know part of the answer, give that part and say where to check the rest.
- "ask" when the message is too short or unclear to answer. Reply with one short, friendly question.${askedTwice ? ' You have already asked twice, so do not ask again: answer what you can, or use "handover".' : ''}
- "handover" only for: a payment that went wrong, a refund, not being able to sign in or changing the sign in email, worry, stress, bullying or anything about the student's wellbeing or safety, a complaint, a request for a person, someone selling something or asking on behalf of an organisation, or a question about this student's own application or records that needs someone to look at their account.
Never discuss this student's own chance of admission: say their course page shows it. How plans and payment work is a normal question, so answer it.`,
        maxTokens: 700,
      }, '{"action":"answer"|"ask"|"handover","reason":"payment"|"refund"|"account"|"wellbeing"|"safety"|"complaint"|"person"|"other","urgent":true|false,"reply":"your reply for answer or ask, else empty"}');
      const usable = (p: any) => (p?.action === 'handover' && !!REASON_LABEL[p?.reason]) || (['answer', 'ask'].includes(p?.action) && typeof p?.reply === 'string' && p.reply.trim().length >= 10);
      parsed = await ask();
      if (!usable(parsed)) parsed = (await ask()) ?? parsed; // one more try before it counts as "not sure"
      run.items = 1;
      await finishRun(run, 'done');
    } catch (e: any) {
      await finishRun(run, e instanceof AutomationStopped ? 'stopped' : 'failed', String(e?.message || e));
      return; // the team will answer as before
    }

    const reply = typeof parsed?.reply === 'string' ? parsed.reply.trim().slice(0, 900) : '';
    const kind: 'answer' | 'ask' | null = parsed?.action === 'ask' && !askedTwice ? 'ask' : parsed?.action === 'answer' ? 'answer' : null;
    if (kind && reply.length >= 10 && !UNSAFE_REPLY.test(reply.replace(/aligntraits@gmail\.com/gi, ''))) {
      const id = await postAlly(thread.id, reply);
      if (!waiting) await setFlag(thread.id, 'ally', null, false);
      await record(thread.id, id, kind, null, false, message, reply);
      return;
    }
    // An answer Ally could not give properly counts as not sure.
    const reason = parsed?.action === 'handover' && REASON_LABEL[parsed?.reason] ? String(parsed.reason) : 'unsure';
    // Still not sure, and the team already has this conversation: say nothing twice.
    if (waiting && ['unsure', 'other'].includes(reason) && !parsed?.urgent) return;
    const urgent = !!parsed?.urgent || reason === 'wellbeing' || reason === 'safety';
    const text = handoverText(first, reason, urgent);
    const id = await postAlly(thread.id, text);
    await setFlag(thread.id, 'team', reason, urgent);
    await record(thread.id, id, 'handover', reason, urgent, message, text);
    await tellAdmins(thread, student, reason, urgent, message);
  } catch (e) {
    console.error('Ally team reply failed:', e);
  }
}

/** The student tapped "I want a person". */
export async function askForPerson(thread: { id: string }, student: { id: string; firstname: string; lastname: string }) {
  const flags = await getFlags([thread.id]);
  if (flags[thread.id]?.status === 'team') return { already: true };
  const first = (student.firstname || 'there').trim().split(/\s+/)[0];
  const text = handoverText(first, 'person', false);
  const id = await postAlly(thread.id, text);
  await setFlag(thread.id, 'team', 'person', false);
  await record(thread.id, id, 'handover', 'person', false, 'Asked for a person', text);
  const last = await db.communityTeamMessage.findFirst({ where: { threadId: thread.id, fromStaff: false }, orderBy: { createdAt: 'desc' } });
  await tellAdmins(thread, student, 'person', false, last?.body || 'Asked for a person');
  return { already: false };
}

/** Undo for an Ally team reply: removes the message. */
export async function removeAllyTeamMessage(messageId: string) {
  await db.communityTeamMessage.deleteMany({ where: { id: messageId, senderId: ALLY_ID } });
}
