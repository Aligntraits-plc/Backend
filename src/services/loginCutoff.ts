import type { Request } from 'express';
import { db } from '../config/db';

/*
  Signing out other phones and browsers (25 Dec 2026).

  A sign in is a signed ticket that lasts 30 days and is not stored, so changing a password used to
  leave every other phone signed in. Now a password change writes one row for the account: tickets
  made before that moment stop working. The device that made the change keeps its own ticket.

  The rows are kept in memory (they are few) and read again every minute, so a request never waits.
*/

type Cut = { before: number; keep: number | null }; // seconds, as in the ticket's own "iat"
let cuts = new Map<string, Cut>();
let ready: Promise<void> | null = null;

function ensureTable() {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "login_cutoffs" ("userId" TEXT NOT NULL, "before" INTEGER NOT NULL, "keep" INTEGER, CONSTRAINT "login_cutoffs_pkey" PRIMARY KEY ("userId"))`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

/** Only the last 31 days matter: older tickets have ended by themselves. */
export async function loadLoginCutoffs(now = Date.now()) {
  await ensureTable();
  const rows = (await db.$queryRawUnsafe(`SELECT "userId", "before", "keep" FROM "login_cutoffs" WHERE "before" > $1::text::int`, String(Math.floor(now / 1000) - 31 * 24 * 3600))) as { userId: string; before: number; keep: number | null }[];
  cuts = new Map(rows.map((r) => [r.userId, { before: Number(r.before), keep: r.keep === null ? null : Number(r.keep) }]));
}

export function startLoginCutoffs() {
  const load = () => loadLoginCutoffs().catch((e) => console.error('[sign out others]', e));
  load();
  setInterval(load, 60 * 1000).unref();
}

/** Was this ticket ended by a password change? */
export function loginEnded(ticket: { userId?: string; iat?: number }) {
  const c = ticket.userId ? cuts.get(ticket.userId) : undefined;
  return !!c && typeof ticket.iat === 'number' && ticket.iat < c.before && ticket.iat !== c.keep;
}

/** Ends every sign in made before now. `req`: the device asking keeps its own. */
export async function endOtherLogins(userId: string, req?: Request) {
  const cut: Cut = { before: Math.floor(Date.now() / 1000), keep: (req as any)?.loginAt ?? null };
  cuts.set(userId, cut);
  try {
    await ensureTable();
    await db.$executeRawUnsafe(
      `INSERT INTO "login_cutoffs" ("userId", "before", "keep") VALUES ($1, $2::text::int, $3::text::int) ON CONFLICT ("userId") DO UPDATE SET "before" = EXCLUDED."before", "keep" = EXCLUDED."keep"`,
      userId,
      String(cut.before),
      cut.keep === null ? null : String(cut.keep),
    );
    // Those phones stop showing alerts too.
    await db.$executeRawUnsafe(`DELETE FROM "phone_devices" WHERE "userId" = $1 AND "loginAt" IS DISTINCT FROM $2::text::int`, userId, cut.keep === null ? null : String(cut.keep)).catch(() => 0);
  } catch (e) {
    console.error('[sign out others] could not save', e);
  }
}
