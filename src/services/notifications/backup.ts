import crypto from 'crypto';
import { db } from '../../config/db';
import { sendMail } from '../mailServices';
import { phoneReaches } from './phone';
import { ensureNotificationTables, settingsOf, stamp, type Group } from './store';

/*
  Email as the backup (approved design, 24 Dec 2026).

  For a student whose phone gets alerts, the email waits. If they open the notification it is never
  sent. If they do not, it goes a day later, or halfway to the moment it is about when that is sooner:
  a reminder for a session in an hour is emailed after half an hour.

  Everyone else, such as students who only use the website, gets the email at once, as before.
  Receipts and security emails do not come through here: they always go.

  Table (made here when missing): notification_emails. A row is deleted when it is sent or dropped.
*/

export type Mail = Parameters<typeof sendMail>[0];
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let ready: Promise<void> | null = null;
function ensureTable() {
  if (!ready) {
    ready = (async () => {
      await ensureNotificationTables();
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "notification_emails" (
        "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "grp" TEXT NOT NULL, "key" TEXT NOT NULL, "mail" TEXT NOT NULL, "sendAt" TIMESTAMP(3) NOT NULL, "tries" INTEGER NOT NULL DEFAULT 0,
        CONSTRAINT "notification_emails_pkey" PRIMARY KEY ("id"))`);
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "notification_emails_key" ON "notification_emails" ("userId", "key")`);
      await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "notification_emails_at" ON "notification_emails" ("sendAt")`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

/**
 * Use in place of sendMail for a notification the student may already have on their phone.
 * `key` is the notification's own key. `by` is the moment it is about, when there is one.
 */
export const mailFor =
  (n: { userId: string; group: Group; key: string; by?: Date | null }) =>
  async (mail: Mail): Promise<{ ok: boolean; waiting?: boolean; off?: boolean; [k: string]: unknown }> => {
    let queue = false;
    try {
      await ensureTable();
      const s = await settingsOf(n.userId);
      if (n.group !== 'account' && s.email[n.group] === false) return { ok: true, off: true };
      queue = await phoneReaches(n.userId, n.group, s);
      if (queue) {
        const now = Date.now();
        const wait = n.by ? Math.min(DAY, Math.max(10 * MINUTE, (n.by.getTime() - now) / 2)) : DAY;
        await db.$executeRawUnsafe(
          `INSERT INTO "notification_emails" ("id", "userId", "grp", "key", "mail", "sendAt") VALUES ($1, $2, $3, $4, $5, $6::text::timestamp)
           ON CONFLICT ("userId", "key") DO UPDATE SET "mail" = EXCLUDED."mail", "sendAt" = EXCLUDED."sendAt", "tries" = 0`,
          crypto.randomUUID(),
          n.userId,
          n.group,
          n.key,
          JSON.stringify(mail),
          stamp(new Date(now + wait)),
        );
        return { ok: true, waiting: true };
      }
    } catch (e) {
      console.error('[backup emails] sending now instead', e); // better twice than never
    }
    return sendMail(mail) as Promise<{ ok: boolean }>;
  };

/** The alert did not reach the phone: its email should not wait. */
export async function sendBackupsNow(userId: string, keys: string[]) {
  if (!keys.length) return;
  await ensureTable();
  await db.$executeRawUnsafe(`UPDATE "notification_emails" SET "sendAt" = $3::text::timestamp WHERE "userId" = $1 AND "key" = ANY($2::text[]) AND "sendAt" > $3::text::timestamp`, userId, keys, stamp(new Date()));
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every 5 minutes: sends what is due, unless the student has seen it since. */
export async function sendDueBackups(now = new Date(), gapMs = 550) {
  await ensureTable();
  const due = (await db.$queryRawUnsafe(
    `DELETE FROM "notification_emails" WHERE "id" IN (SELECT "id" FROM "notification_emails" WHERE "sendAt" <= $1::text::timestamp ORDER BY "sendAt" LIMIT 100 FOR UPDATE SKIP LOCKED)
     RETURNING "id", "userId", "grp", "key", "mail", "tries"`,
    stamp(now),
  )) as { id: string; userId: string; grp: Group; key: string; mail: string; tries: number }[];
  let sent = 0;
  for (const d of due) {
    const seen = (await db.$queryRawUnsafe(`SELECT 1 AS "x" FROM "notifications" WHERE "userId" = $1 AND "key" = $2 AND "readAt" IS NOT NULL`, d.userId, d.key)) as unknown[];
    if (seen.length || (d.grp !== 'account' && (await settingsOf(d.userId)).email[d.grp] === false)) continue;
    let good = false;
    try {
      good = !!(await sendMail(JSON.parse(d.mail)))?.ok;
    } catch (e) {
      console.error('[backup emails]', e);
    }
    if (good) sent += 1;
    else if (d.tries < 3) {
      await db.$executeRawUnsafe(
        `INSERT INTO "notification_emails" ("id", "userId", "grp", "key", "mail", "sendAt", "tries") VALUES ($1, $2, $3, $4, $5, $6::text::timestamp, $7::text::int) ON CONFLICT DO NOTHING`,
        d.id, d.userId, d.grp, d.key, d.mail, stamp(new Date(now.getTime() + 15 * MINUTE)), String(d.tries + 1));
    }
    await pause(gapMs); // stay under the email provider's rate limit
  }
  return sent;
}
