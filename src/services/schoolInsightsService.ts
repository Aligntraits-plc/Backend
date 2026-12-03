import { db } from '../config/db';
import { ensureRolesTables } from './rolesTables';
import { ensureGrowthTables } from './growthTables';
import { fail, ok } from './communityRules';
import { isAdmin } from './roles';

/*
  Partner school insights for admins (approved 3 December 2026).

  Health, per school:
    attention  the counsellor has not signed in for 30 days (or never joined), or a code
               ends within 7 days with seats unused
    slowing    the counsellor has not signed in for 14 days, or under half the students
               took the survey (once there are 5 or more students)
    active     otherwise
  Alerts list the reasons, newest problems first. "Last seen" comes from user_last_seen,
  which every signed-in request updates at most once an hour, so it starts filling from
  the day this is deployed.

  Activity is put together from records that already exist (codes, survey links,
  invitations, removed students, ambassador flags); nothing extra is logged.
*/

type AnyUser = { id: string; role: string };
const DAY = 24 * 60 * 60 * 1000;

type Counts = { schoolId: string; students: number; survey: number; results: number };

async function hasTable(name: string) {
  const rows = await db.$queryRawUnsafe<{ t: string | null }[]>(`SELECT to_regclass($1)::text AS t`, `public.${name}`);
  return !!rows[0]?.t;
}

/** Students, survey done and results added, per school, in one query. */
async function countsBySchool(): Promise<Map<string, Counts>> {
  const reports = await hasTable('career_reports');
  const surveyed = reports
    ? `(EXISTS (SELECT 1 FROM "CareerResult" c WHERE c."userId" = s."userId") OR EXISTS (SELECT 1 FROM "career_reports" r WHERE r."userId" = s."userId"))`
    : `EXISTS (SELECT 1 FROM "CareerResult" c WHERE c."userId" = s."userId")`;
  const rows = await db.$queryRawUnsafe<{ schoolId: string; students: bigint; survey: bigint; results: bigint }[]>(
    `SELECT s."schoolId",
            COUNT(*) AS students,
            COUNT(*) FILTER (WHERE ${surveyed}) AS survey,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "academic_records" a WHERE a."userId" = s."userId")) AS results
       FROM "partner_school_students" s
      WHERE s."removedAt" IS NULL
      GROUP BY s."schoolId"`
  );
  return new Map(rows.map((r) => [r.schoolId, { schoolId: r.schoolId, students: Number(r.students), survey: Number(r.survey), results: Number(r.results) }]));
}

async function lastSeenOf(userIds: string[]) {
  if (!userIds.length) return new Map<string, Date>();
  const rows = await db.userLastSeen.findMany({ where: { userId: { in: userIds } } });
  return new Map(rows.map((r) => [r.userId, r.at]));
}

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
const daysSince = (d: Date | null | undefined) => (d ? Math.floor((Date.now() - d.getTime()) / DAY) : null);

type Health = 'active' | 'slowing' | 'attention';

function judge(input: { students: number; survey: number; counsellorDays: number | null; hasCounsellor: boolean; endingUnused: { days: number; seats: number } | null; seatsFull: boolean; waiting: number }) {
  const reasons: { level: Health; text: string }[] = [];
  if (!input.hasCounsellor) reasons.push({ level: 'attention', text: 'no counsellor has joined yet' });
  else if (input.counsellorDays === null) reasons.push({ level: 'slowing', text: 'counsellor not seen since tracking started' });
  else if (input.counsellorDays >= 30) reasons.push({ level: 'attention', text: `counsellor not seen for ${input.counsellorDays} days` });
  else if (input.counsellorDays >= 14) reasons.push({ level: 'slowing', text: `counsellor not seen for ${input.counsellorDays} days` });
  if (input.endingUnused) reasons.push({ level: 'attention', text: `code ends in ${input.endingUnused.days} day${input.endingUnused.days === 1 ? '' : 's'} with ${input.endingUnused.seats} seats unused` });
  if (input.students >= 5 && pct(input.survey, input.students) < 50) reasons.push({ level: 'slowing', text: `only ${pct(input.survey, input.students)}% took the survey` });
  if (input.seatsFull && input.waiting > 0) reasons.push({ level: 'attention', text: `all seats used, ${input.waiting} student${input.waiting === 1 ? '' : 's'} without a seat` });
  const health: Health = reasons.some((r) => r.level === 'attention') ? 'attention' : reasons.some((r) => r.level === 'slowing') ? 'slowing' : 'active';
  return { health, reasons: reasons.map((r) => r.text) };
}

async function schoolHealth(s: { id: string; name: string; state: string | null }, counts: Map<string, Counts>) {
  const now = Date.now();
  const c = counts.get(s.id) ?? { schoolId: s.id, students: 0, survey: 0, results: 0 };
  const [staff, pendingInvites, codes, covered, openFlags] = await Promise.all([
    db.partnerSchoolStaff.findMany({ where: { schoolId: s.id }, include: { user: { select: { id: true, firstname: true, lastname: true } } } }),
    db.roleInvite.count({ where: { partnerSchoolId: s.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }),
    db.schoolCode.findMany({ where: { partnerSchoolId: s.id, active: true, expiresAt: { gt: new Date() } }, select: { code: true, seats: true, used: true, expiresAt: true } }),
    db.partnerSchoolStudent.count({ where: { schoolId: s.id, removedAt: null, source: { in: ['code', 'invite', 'session', 'assisted'] } } }),
    db.schoolFlag.count({ where: { schoolId: s.id, status: 'open' } }),
  ]);
  const seen = await lastSeenOf(staff.map((x) => x.userId));
  const latest = [...seen.values()].sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const seats = codes.reduce((a, x) => a + x.seats, 0);
  const used = codes.reduce((a, x) => a + x.used, 0);
  const ending = codes
    .map((x) => ({ days: Math.ceil((x.expiresAt.getTime() - now) / DAY), seats: x.seats - x.used }))
    .filter((x) => x.days <= 7 && x.seats > 0)
    .sort((a, b) => a.days - b.days)[0] ?? null;
  const nextEnd = codes.map((x) => x.expiresAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const verdict = judge({
    students: c.students,
    survey: c.survey,
    counsellorDays: daysSince(latest),
    hasCounsellor: staff.length > 0,
    endingUnused: ending,
    seatsFull: seats > 0 && used >= seats,
    waiting: Math.max(0, c.students - covered),
  });
  return {
    id: s.id,
    name: s.name,
    state: s.state,
    students: c.students,
    tookSurvey: c.survey,
    surveyPct: pct(c.survey, c.students),
    addedResults: c.results,
    resultsPct: pct(c.results, c.students),
    seats,
    seatsUsed: used,
    codeEndsAt: nextEnd,
    counsellorLastSeen: latest,
    counsellors: staff.length,
    pendingInvites,
    openFlags,
    ...verdict,
  };
}

export async function adminSchoolsHealthService(admin: AnyUser) {
  await Promise.all([ensureRolesTables(), ensureGrowthTables()]);
  if (!isAdmin(admin)) return fail(403, 'Only admins can see school insights.');
  const schools = await db.partnerSchool.findMany({ where: { archivedAt: null }, orderBy: { name: 'asc' }, take: 500, select: { id: true, name: true, state: true } });
  const counts = await countsBySchool();
  const rows = await Promise.all(schools.map((s) => schoolHealth(s, counts)));
  const alerts = rows.filter((r) => r.health === 'attention').map((r) => ({ id: r.id, name: r.name, reasons: r.reasons }));
  return ok({ schools: rows, alerts });
}

export async function adminSchoolDetailService(admin: AnyUser, id: string) {
  await Promise.all([ensureRolesTables(), ensureGrowthTables()]);
  if (!isAdmin(admin)) return fail(403, 'Only admins can see school insights.');
  const s = await db.partnerSchool.findUnique({ where: { id } });
  if (!s || s.archivedAt) return fail(404, 'Partner school not found.');
  const counts = await countsBySchool();
  const health = await schoolHealth(s, counts);

  const [staff, invites, codes, students, removed, flags] = await Promise.all([
    db.partnerSchoolStaff.findMany({ where: { schoolId: id }, include: { user: { select: { id: true, firstname: true, lastname: true, email: true } } } }),
    db.roleInvite.findMany({ where: { partnerSchoolId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    db.schoolCode.findMany({ where: { partnerSchoolId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
    db.partnerSchoolStudent.findMany({ where: { schoolId: id, removedAt: null }, select: { classLevel: true, userId: true } }),
    db.partnerSchoolStudent.findMany({ where: { schoolId: id, removedAt: { not: null } }, select: { removedAt: true }, orderBy: { removedAt: 'desc' }, take: 20 }),
    db.schoolFlag.findMany({ where: { schoolId: id }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]);
  const seen = await lastSeenOf(staff.map((x) => x.userId));

  // Classes: joined and surveyed per class level.
  const surveyedIds = new Set(
    (await db.careerResult.findMany({ where: { userId: { in: students.map((x) => x.userId) } }, select: { userId: true } })).map((x) => x.userId)
  );
  const byClass = new Map<string, { joined: number; surveyed: number }>();
  for (const st of students) {
    const key = st.classLevel || 'Not given';
    const row = byClass.get(key) ?? { joined: 0, surveyed: 0 };
    row.joined++;
    if (surveyedIds.has(st.userId)) row.surveyed++;
    byClass.set(key, row);
  }

  // Survey links, from their own table (times stored as milliseconds).
  let sessions: { createdAt: Date; used: number; maxStudents: number }[] = [];
  if (await hasTable('survey_sessions')) {
    const rows = await db.$queryRawUnsafe<{ createdAt: bigint; used: number; maxStudents: number }[]>(
      `SELECT "createdAt", "used", "maxStudents" FROM "survey_sessions" WHERE "schoolId" = $1 ORDER BY "createdAt" DESC LIMIT 20`,
      id
    );
    sessions = rows.map((r) => ({ createdAt: new Date(Number(r.createdAt)), used: r.used, maxStudents: r.maxStudents }));
  }

  const activity = [
    { at: s.createdAt, text: 'School added' },
    ...codes.map((c) => ({ at: c.createdAt, text: `Code ${c.code} created: ${c.seats} seats, ends ${c.expiresAt.toISOString().slice(0, 10)}` })),
    ...invites.map((i) => ({ at: i.createdAt, text: `Counsellor invited (${i.email})${i.acceptedAt ? ', joined' : i.revokedAt ? ', cancelled' : ''}` })),
    ...sessions.map((x) => ({ at: x.createdAt, text: `Survey link run: ${x.used} of ${x.maxStudents} students finished` })),
    ...removed.map((r) => ({ at: r.removedAt as Date, text: 'A student was removed by the counsellor' })),
    ...flags.map((f) => ({ at: f.createdAt, text: `An ambassador flagged an account${f.status === 'open' ? '' : `, counsellor ${f.status === 'kept' ? 'kept it' : 'removed it'}`}` })),
    ...staff.flatMap((x) => (seen.get(x.userId) ? [{ at: seen.get(x.userId) as Date, text: `${x.user.firstname} ${x.user.lastname} last signed in` }] : [])),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 30);

  return ok({
    school: { id: s.id, name: s.name, state: s.state, contactEmail: s.contactEmail, createdAt: s.createdAt },
    health,
    codes: codes.filter((c) => c.active && c.expiresAt.getTime() > Date.now()).map((c) => ({ code: c.code, seats: c.seats, used: c.used, expiresAt: c.expiresAt })),
    counsellors: [
      ...staff.map((x) => ({ name: `${x.user.firstname} ${x.user.lastname}`.trim(), email: x.user.email, lastSeen: seen.get(x.userId) ?? null, joined: true })),
      ...invites.filter((i) => !i.acceptedAt && !i.revokedAt && i.expiresAt.getTime() > Date.now()).map((i) => ({ name: i.email, email: i.email, lastSeen: null, joined: false })),
    ],
    classes: [...byClass.entries()].map(([level, v]) => ({ level, ...v })).sort((a, b) => a.level.localeCompare(b.level)),
    activity,
  });
}
