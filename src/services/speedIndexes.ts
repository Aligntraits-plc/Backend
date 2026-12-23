import { db } from '../config/db';

/*
  Indexes for the questions the site asks most (23 Dec 2026). Without them the database reads a whole
  table each time, which gets slower as students and courses grow. The names match prisma/schema.prisma.
  Nothing is changed or removed, and each one is made once.
*/
const INDEXES: [name: string, table: string, columns: string][] = [
  ['Transaction_userId_createdAt_idx', 'Transaction', '"userId", "createdAt"'],
  ['Transaction_status_createdAt_idx', 'Transaction', '"status", "createdAt"'],
  ['EligibilityResult_userId_idx', 'EligibilityResult', '"userId"'],
  ['UserResponse_userId_idx', 'UserResponse', '"userId"'],
  ['Course_schoolId_idx', 'Course', '"schoolId"'],
  ['Course_categoryId_idx', 'Course', '"categoryId"'],
  ['ActionHistory_userId_timestamp_idx', 'ActionHistory', '"userId", "timestamp"'],
  ['User_createdAt_idx', 'User', '"createdAt"'],
  ['User_payment_plan_expires_at_idx', 'User', '"payment_plan_expires_at"'],
];

export async function ensureSpeedIndexes() {
  let made = 0;
  for (const [name, table, columns] of INDEXES) {
    try {
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" (${columns})`);
      made += 1;
    } catch (e) {
      console.error(`[speed] ${name}:`, (e as Error)?.message || e);
    }
  }
  return made;
}
