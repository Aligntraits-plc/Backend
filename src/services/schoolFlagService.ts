import { db } from '../config/db';
import { ensureGrowthTables } from './growthTables';
import { ensureRolesTables } from './rolesTables';
import { fail, ok } from './communityRules';
import { portalRemoveStudentService } from './partnerSchoolService';

/*
  Ambassador flags (Tosin, 3 December 2026).

  Picking a school at sign up only gives the school channel; only the school counsellor
  gives school codes. A school ambassador (an ambassador who is a student of that school)
  can flag an account in the school channel as "not a student here". The counsellor then
  keeps it or removes it. Removing works exactly like the counsellor's "Not our student?":
  the account leaves the channel and any seat from the school's code goes back.

  Ambassadors can't remove anyone, can't see a list of students and are never named to
  the flagged student.
*/

type AnyUser = { id: string; role: string; firstname?: string; lastname?: string };
const FLAGS_PER_DAY = 10;
const DAY = 24 * 60 * 60 * 1000;

/** The school this account is an ambassador for, or null. */
async function ambassadorSchool(userId: string) {
  const [profile, link] = await Promise.all([
    db.ambassadorProfile.findUnique({ where: { userId }, select: { active: true } }),
    db.partnerSchoolStudent.findUnique({ where: { userId }, select: { schoolId: true, removedAt: true } }),
  ]);
  if (!profile?.active || !link || link.removedAt) return null;
  return db.partnerSchool.findUnique({ where: { id: link.schoolId }, select: { id: true, name: true, archivedAt: true } }).then((s) => (s && !s.archivedAt ? s : null));
}

/** For the channel screen: can this student flag accounts in their school channel? */
export async function myFlagPowerService(user: AnyUser) {
  await Promise.all([ensureRolesTables(), ensureGrowthTables()]);
  const school = await ambassadorSchool(user.id);
  return ok({ canFlag: !!school, schoolId: school?.id ?? null, schoolName: school?.name ?? null });
}

export async function flagAccountService(user: AnyUser, input: Record<string, unknown>) {
  await Promise.all([ensureRolesTables(), ensureGrowthTables()]);
  const school = await ambassadorSchool(user.id);
  if (!school) return fail(403, 'Only school ambassadors can flag accounts.');
  // Flag from a message in the school channel (messageId), so ambassadors never need
  // anyone's account id; userId is accepted too.
  let targetId = String(input?.userId ?? '');
  if (!targetId && typeof input?.messageId === 'string') {
    const m = await db.communityMessage.findUnique({ where: { id: input.messageId }, select: { userId: true, channel: { select: { partnerSchoolId: true } } } });
    if (!m || m.channel.partnerSchoolId !== school.id) return fail(400, `You can only flag accounts in the ${school.name} channel.`);
    targetId = m.userId;
  }
  const reason = String(input?.reason ?? '').trim().slice(0, 200);
  if (!targetId || targetId === user.id) return fail(400, 'Pick someone else to flag.');
  const target = await db.partnerSchoolStudent.findUnique({ where: { userId: targetId }, select: { schoolId: true, removedAt: true } });
  if (!target || target.schoolId !== school.id || target.removedAt) return fail(400, `This account isn't in the ${school.name} channel.`);
  const open = await db.schoolFlag.findFirst({ where: { schoolId: school.id, userId: targetId, status: 'open' } });
  if (open) return ok({ id: open.id }, 'Already flagged. Your counsellor will review it.');
  const today = await db.schoolFlag.count({ where: { flaggedById: user.id, createdAt: { gte: new Date(Date.now() - DAY) } } });
  if (today >= FLAGS_PER_DAY) return fail(429, 'You have flagged a lot of accounts today. Talk to your counsellor about the rest.');
  const row = await db.schoolFlag.create({ data: { schoolId: school.id, userId: targetId, flaggedById: user.id, reason } });
  return ok({ id: row.id }, 'Flagged for your counsellor');
}

/* ----------------------------- Counsellor ----------------------------- */

async function counsellorSchoolId(user: AnyUser) {
  const staff = await db.partnerSchoolStaff.findUnique({ where: { userId: user.id }, select: { schoolId: true } });
  return staff?.schoolId ?? null;
}

export async function portalFlagsService(user: AnyUser) {
  await Promise.all([ensureRolesTables(), ensureGrowthTables()]);
  const schoolId = await counsellorSchoolId(user);
  if (!schoolId) return fail(403, 'This account is not linked to a partner school. Please contact AlignTraits.');
  const flags = await db.schoolFlag.findMany({ where: { schoolId, status: 'open' }, orderBy: { createdAt: 'desc' }, take: 50 });
  const ids = flags.map((f) => f.userId);
  const [users, links, redemptions] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstname: true, lastname: true } }),
    db.partnerSchoolStudent.findMany({ where: { userId: { in: ids } }, select: { userId: true, source: true, removedAt: true } }),
    db.schoolCodeRedemption.findMany({ where: { userId: { in: ids }, code: { partnerSchoolId: schoolId } }, select: { userId: true } }),
  ]);
  const name = new Map(users.map((u) => [u.id, `${u.firstname || 'Student'} ${(u.lastname || '').charAt(0)}${u.lastname ? '.' : ''}`.trim()]));
  const link = new Map(links.map((l) => [l.userId, l]));
  const usedCode = new Set(redemptions.map((r) => r.userId));
  return ok(
    flags
      .filter((f) => link.get(f.userId) && !link.get(f.userId)!.removedAt)
      .map((f) => ({
        id: f.id,
        studentId: f.userId,
        name: name.get(f.userId) || 'Student',
        joinedBy: link.get(f.userId)?.source === 'self' ? 'Picked your school when signing up' : 'Joined through your school',
        usedCode: usedCode.has(f.userId),
        reason: f.reason,
        createdAt: f.createdAt,
      }))
  );
}

export async function portalResolveFlagService(user: AnyUser, id: string, decision: unknown) {
  await Promise.all([ensureRolesTables(), ensureGrowthTables()]);
  const schoolId = await counsellorSchoolId(user);
  if (!schoolId) return fail(403, 'This account is not linked to a partner school. Please contact AlignTraits.');
  if (decision !== 'keep' && decision !== 'remove') return fail(400, 'Choose keep or remove.');
  const flag = await db.schoolFlag.findUnique({ where: { id } });
  if (!flag || flag.schoolId !== schoolId) return fail(404, 'Flag not found.');
  if (flag.status !== 'open') return ok({ id }, 'Already done');
  if (decision === 'remove') {
    const removed = await portalRemoveStudentService(user as any, flag.userId);
    if (!removed.ok) return removed;
  }
  await db.schoolFlag.updateMany({
    where: { schoolId, userId: flag.userId, status: 'open' },
    data: { status: decision === 'keep' ? 'kept' : 'removed', resolvedById: user.id, resolvedAt: new Date() },
  });
  return ok({ id }, decision === 'keep' ? 'Kept in your school' : 'Removed from your school');
}
