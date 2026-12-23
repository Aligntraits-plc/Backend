import sharp from 'sharp';
import cloudinary from '../config/cloudinary';
import { db } from '../config/db';
import { displayName, fail, ok, rateLimit } from './communityRules';
import { noteActivity } from './teamActivity';

/*
  Profile photos (23 Dec 2026).

  A student adds, changes or removes a photo in Settings, Profile. It replaces the initials in the
  top bar and menu and, when "Show my photo in Community" is on, next to their name in channels,
  classmate chats and team messages. The switch starts on for a new photo and is the student's own
  choice. Photos added earlier (at sign up) stay out of Community until the student turns it on,
  because they were not told other students would see them.

  Admins can take a photo down from the student's profile.
*/
type AnyUser = { id: string; image?: string | null };

let ready: Promise<void> | null = null;
export function ensurePhotoTable() {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "profile_photos" (
          "userId" TEXT NOT NULL, "url" TEXT NOT NULL, "publicId" TEXT, "inCommunity" BOOLEAN NOT NULL DEFAULT true,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "profile_photos_pkey" PRIMARY KEY ("userId"))`
      )
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

const https = (u: string) => u.replace(/^http:\/\//, 'https://');

/** The photos other students may see, by user id. Empty when there is any problem: initials show instead. */
export async function photosFor(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  try {
    await ensurePhotoTable();
    // The photo must still be the one on the account.
    const rows = (await db.$queryRawUnsafe(
      `SELECT p."userId", p."url" FROM "profile_photos" p JOIN "User" u ON u."id" = p."userId" WHERE p."inCommunity" AND u."image" = p."url" AND p."userId" = ANY($1::text[])`,
      list
    )) as { userId: string; url: string }[];
    return new Map(rows.map((r) => [r.userId, https(r.url)]));
  } catch (e) {
    console.error('Community photos could not be read:', e);
    return new Map();
  }
}

/** For Settings: the photo on the account, and whether Community shows it. */
export async function photoOf(userId: string) {
  await ensurePhotoTable();
  const [u, rows] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { image: true } }),
    db.$queryRawUnsafe(`SELECT "url", "inCommunity" FROM "profile_photos" WHERE "userId" = $1`, userId) as Promise<{ url: string; inCommunity: boolean }[]>,
  ]);
  const url = typeof u?.image === 'string' && u.image.trim() ? u.image : null;
  return { url: url && https(url), inCommunity: !!url && rows[0]?.url === url && rows[0].inCommunity };
}

const put = (data: Buffer, userId: string) =>
  new Promise<{ url: string; publicId: string }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({ folder: `profile-pics/${userId}`, resource_type: 'image' }, (error: any, r: any) =>
      error || !r ? reject(error || new Error('No answer from the photo store')) : resolve({ url: r.secure_url || https(r.url), publicId: r.public_id })
    );
    stream.end(data);
  });
const drop = (publicId?: string | null) => {
  if (publicId) Promise.resolve(cloudinary.uploader.destroy(publicId)).catch((e: any) => console.error('Old photo not deleted:', e?.message || e));
};

export async function savePhotoService(user: AnyUser, file?: Express.Multer.File) {
  if (!file?.buffer?.length) return fail(400, 'Choose a photo first.');
  const limit = rateLimit(`photo:${user.id}`, { gapMs: 0, max: 15, windowMs: 24 * 60 * 60 * 1000 });
  if (!limit.ok) return fail(429, 'You have changed your photo many times today. Please try again tomorrow.');
  await ensurePhotoTable();
  let data: Buffer;
  try {
    // Turned the right way up, square, and saved again: this also takes out the place and phone
    // details a camera hides in a photo.
    data = await sharp(file.buffer, { limitInputPixels: 60_000_000 }).rotate().resize(480, 480, { fit: 'cover' }).flatten({ background: '#ffffff' }).jpeg({ quality: 84 }).toBuffer();
  } catch {
    return fail(400, 'We could not read that photo. Try another one, JPG or PNG.');
  }
  let saved: { url: string; publicId: string };
  try {
    saved = await put(data, user.id);
  } catch (e) {
    console.error('Photo upload failed:', e);
    return fail(502, 'Your photo could not be saved. Please try again.');
  }
  const old = ((await db.$queryRawUnsafe(`SELECT "publicId", "inCommunity" FROM "profile_photos" WHERE "userId" = $1`, user.id)) as { publicId: string | null; inCommunity: boolean }[])[0];
  // A student who turned the switch off keeps it off when they change the photo.
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { image: saved.url }, select: { id: true } }),
    db.$executeRawUnsafe(
      `INSERT INTO "profile_photos" ("userId", "url", "publicId") VALUES ($1, $2, $3) ON CONFLICT ("userId") DO UPDATE SET "url" = EXCLUDED."url", "publicId" = EXCLUDED."publicId", "updatedAt" = CURRENT_TIMESTAMP`,
      user.id,
      saved.url,
      saved.publicId
    ),
  ]);
  drop(old?.publicId);
  return ok(await photoOf(user.id), 'Photo saved.');
}

export async function photoInCommunityService(user: AnyUser, show: unknown) {
  if (typeof show !== 'boolean') return fail(400, 'Send show as true or false.');
  const now = await photoOf(user.id);
  const u = await db.user.findUnique({ where: { id: user.id }, select: { image: true } });
  if (!now.url || !u?.image) return fail(409, 'Add a photo first.');
  await db.$executeRawUnsafe(
    `INSERT INTO "profile_photos" ("userId", "url", "inCommunity") VALUES ($1, $2, $3::boolean)
     ON CONFLICT ("userId") DO UPDATE SET "publicId" = CASE WHEN "profile_photos"."url" = EXCLUDED."url" THEN "profile_photos"."publicId" END, "url" = EXCLUDED."url", "inCommunity" = EXCLUDED."inCommunity", "updatedAt" = CURRENT_TIMESTAMP`,
    user.id,
    u.image,
    show
  );
  return ok(await photoOf(user.id), show ? 'Your photo now shows in Community.' : 'Your photo no longer shows in Community.');
}

/** Account deletion: which stored file to delete, read before the account goes. */
export async function photoFileOf(userId: string) {
  try {
    await ensurePhotoTable();
    return ((await db.$queryRawUnsafe(`SELECT "publicId" FROM "profile_photos" WHERE "userId" = $1`, userId)) as { publicId: string | null }[])[0]?.publicId || null;
  } catch {
    return null;
  }
}
export const deletePhotoFile = drop;

async function takeDown(userId: string) {
  await ensurePhotoTable();
  const old = ((await db.$queryRawUnsafe(`SELECT "publicId" FROM "profile_photos" WHERE "userId" = $1`, userId)) as { publicId: string | null }[])[0];
  await db.$transaction([db.user.update({ where: { id: userId }, data: { image: null }, select: { id: true } }), db.$executeRawUnsafe(`DELETE FROM "profile_photos" WHERE "userId" = $1`, userId)]);
  drop(old?.publicId);
}

export async function removePhotoService(user: AnyUser) {
  await takeDown(user.id);
  return ok(await photoOf(user.id), 'Photo removed.');
}

/** Admins: a photo that breaks the Community rules. */
export async function adminRemovePhotoService(userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { id: true, firstname: true, lastname: true, image: true } });
  if (!u) return fail(404, 'Student not found.');
  if (!u.image) return fail(409, 'This student has no photo.');
  await takeDown(userId);
  noteActivity({ area: 'Students', summary: `removed ${displayName(u)}'s profile photo`, link: `/admin/users?open=${userId}`, targetType: 'student', targetId: userId });
  return ok(null, 'Photo removed.');
}
