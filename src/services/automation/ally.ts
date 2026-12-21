import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { db } from '../../config/db';
import { MAX_MESSAGE_LENGTH } from '../communityRules';

/*
  Ally, the AlignTraits AI assistant (21 Dec 2026).

  Community messages need an author, so Ally is one fixed account. It can never sign in:
  its password is random and thrown away, and its email address is on a domain that cannot
  receive mail. The Community shows its posts with the AlignTraits logo and an
  "AI assistant" label, as Anthropic requires for products used by under 18s.
*/

export const ALLY_ID = 'ally-aligntraits';
export const ALLY_EMAIL = 'ally@aligntraits.invalid';

let ready: Promise<void> | null = null;
export function ensureAlly() {
  if (!ready) {
    ready = (async () => {
      const found = await db.user.findUnique({ where: { id: ALLY_ID }, select: { id: true } });
      if (found) return;
      const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      await db.user.create({
        data: { id: ALLY_ID, firstname: 'Ally', lastname: '', email: ALLY_EMAIL, password, role: 'USER' as any, emailVerified: new Date() },
      });
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

export const isAlly = (userId: string | null | undefined) => userId === ALLY_ID;

/** Posts a message in a channel as Ally. Returns the message id. */
export async function postAsAlly(channelId: string, body: string) {
  await ensureAlly();
  const text = body.replace(/\r\n?/g, '\n').trim().slice(0, MAX_MESSAGE_LENGTH);
  const row = await db.communityMessage.create({ data: { channelId, userId: ALLY_ID, body: text, fromStaff: false } });
  return row.id;
}

/** Removes an Ally message (used by Undo). */
export async function removeAllyMessage(id: string) {
  await db.communityMessage.updateMany({ where: { id, userId: ALLY_ID }, data: { deletedAt: new Date(), pinned: false } });
}
