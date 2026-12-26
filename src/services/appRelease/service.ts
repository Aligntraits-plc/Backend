import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { Request } from 'express';
import { db } from '../../config/db';
import { ApkError, readApk } from './apk';
import { bucketReady, downloadLink, putFile, removeFile } from './bucket';

/*
  The Android app on the website (approved 26 December 2026).

    - A super admin drops the .apk in Admin, Website, Android app. It is checked first: the
      AlignTraits app, newer than the live one, and signed with the permanent key. A file that
      fails is not kept.
    - Nothing changes for students until the super admin puts it live.
    - The first file that goes in sets the permanent key. Every later file must have the same one.
      APP_KEY_SHA256 on Railway, when set, is the key to compare with instead.
    - The app asks GET /app/latest when it opens. That is also how we know who has the app.
*/

export const PACKAGE = 'com.aligntraits.app';
const MAX_BYTES = 200 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

type Admin = { id: string; firstname?: string | null; lastname?: string | null; email?: string | null };
type Release = {
  id: string;
  versionName: string;
  build: number;
  size: number;
  minSdk: number;
  signKey: string;
  fileKey: string;
  pathStyle: boolean;
  status: 'checked' | 'live' | 'old';
  notes: string;
  mustUpdate: boolean;
  downloads: number;
  byName: string | null;
  createdAt: Date;
  liveAt: Date | null;
};

const fail = (status: number, message: string) => ({ status, ok: false, message });
const ok = <T>(data: T, message?: string) => ({ status: 200, ok: true, ...(message ? { message } : {}), data });
const nameOf = (a: Admin) => [a.firstname, a.lastname].filter(Boolean).join(' ') || a.email || null;

/* ----------------------------- tables ----------------------------- */

let ready: Promise<void> | null = null;
export const ensureAppTables = () => {
  if (!ready) {
    ready = (async () => {
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "app_releases" (
        "id" TEXT NOT NULL, "versionName" TEXT NOT NULL, "build" INTEGER NOT NULL, "size" INTEGER NOT NULL, "minSdk" INTEGER NOT NULL DEFAULT 0,
        "signKey" TEXT NOT NULL, "fileKey" TEXT NOT NULL, "pathStyle" BOOLEAN NOT NULL DEFAULT false, "status" TEXT NOT NULL DEFAULT 'checked',
        "notes" TEXT NOT NULL DEFAULT '', "mustUpdate" BOOLEAN NOT NULL DEFAULT false, "downloads" INTEGER NOT NULL DEFAULT 0,
        "byName" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "liveAt" TIMESTAMP(3),
        CONSTRAINT "app_releases_pkey" PRIMARY KEY ("id"))`);
      // One live version at a time, whatever happens.
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "app_releases_one_live" ON "app_releases" ("status") WHERE "status" = 'live'`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "app_settings" ("key" TEXT NOT NULL, "value" TEXT NOT NULL, CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key"))`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "app_installs" (
        "userId" TEXT NOT NULL, "build" INTEGER NOT NULL, "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "app_installs_pkey" PRIMARY KEY ("userId"))`);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
};

const setting = async (key: string) => ((await db.$queryRawUnsafe(`SELECT "value" FROM "app_settings" WHERE "key" = $1`, key)) as { value: string }[])[0]?.value ?? null;
const setSetting = (key: string, value: string) =>
  db.$executeRawUnsafe(`INSERT INTO "app_settings" ("key", "value") VALUES ($1, $2) ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"`, key, value);

const rows = async (where: string, ...args: unknown[]) => (await db.$queryRawUnsafe(`SELECT * FROM "app_releases" WHERE ${where}`, ...args)) as Release[];
const liveRelease = async () => (await rows(`"status" = 'live'`))[0] ?? null;

let cache: { at: number; value: { live: Release | null; offer: boolean; minBuild: number } } | null = null;
async function current() {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  await ensureAppTables();
  const [live, offer, must] = await Promise.all([
    liveRelease(),
    setting('offer'),
    db.$queryRawUnsafe(`SELECT COALESCE(MAX("build"), 0)::int AS n FROM "app_releases" WHERE "mustUpdate" AND "status" IN ('live', 'old')`) as Promise<{ n: number }[]>,
  ]);
  const value = { live, offer: offer !== 'off', minBuild: Number(must[0]?.n || 0) };
  cache = { at: Date.now(), value };
  return value;
}
export const forgetAppCache = () => {
  cache = null;
};

/* ----------------------------- the website and the app ----------------------------- */

/** What is live. The app sends its own build number; the website asks without one. */
export async function latestAppService(user: { id: string } | undefined, buildParam: unknown) {
  const { live, offer, minBuild } = await current();
  const build = Number(buildParam);
  let hasApp = false;
  if (user) {
    if (Number.isInteger(build) && build > 0 && build < 2_000_000_000) {
      hasApp = true;
      await db.$executeRawUnsafe(
        `INSERT INTO "app_installs" ("userId", "build", "at") VALUES ($1, $2, CURRENT_TIMESTAMP) ON CONFLICT ("userId") DO UPDATE SET "build" = EXCLUDED."build", "at" = CURRENT_TIMESTAMP`,
        user.id,
        build,
      );
    } else {
      hasApp = ((await db.$queryRawUnsafe(`SELECT 1 FROM "app_installs" WHERE "userId" = $1`, user.id)) as unknown[]).length > 0;
    }
  }
  if (!live) return ok({ offered: false, hasApp });
  return ok({ offered: offer && bucketReady(), hasApp, versionName: live.versionName, build: live.build, size: live.size, minSdk: live.minSdk, notes: live.notes, minBuild, liveAt: live.liveAt });
}

/** Where to send someone who taps Download. Null when there is nothing to download. */
export async function appDownloadLink(): Promise<string | null> {
  const { live, offer } = await current();
  if (!live || !offer || !bucketReady()) return null;
  await db.$executeRawUnsafe(`UPDATE "app_releases" SET "downloads" = "downloads" + 1 WHERE "id" = $1`, live.id);
  return downloadLink(live.fileKey, live.pathStyle);
}

/* ----------------------------- Admin ----------------------------- */

const present = (r: Release) => ({
  id: r.id, versionName: r.versionName, build: r.build, size: r.size, notes: r.notes, mustUpdate: r.mustUpdate, downloads: r.downloads, by: r.byName, createdAt: r.createdAt, liveAt: r.liveAt,
});

export async function adminAppService() {
  await ensureAppTables();
  forgetAppCache();
  const { live, offer } = await current();
  const [waiting, older, use] = await Promise.all([
    rows(`"status" = 'checked' ORDER BY "createdAt" DESC LIMIT 1`),
    rows(`"status" = 'old' ORDER BY "build" DESC LIMIT 20`),
    db.$queryRawUnsafe(
      `SELECT COUNT(*) FILTER (WHERE "build" >= $1)::int AS "now", COUNT(*) FILTER (WHERE "build" < $1)::int AS "older" FROM "app_installs" WHERE "at" > $2`,
      live?.build ?? 0,
      new Date(Date.now() - 30 * DAY),
    ) as Promise<{ now: number; older: number }[]>,
  ]);
  return ok({
    bucket: bucketReady(),
    offer,
    live: live ? { ...present(live), students: Number(use[0]?.now || 0), studentsOlder: Number(use[0]?.older || 0) } : null,
    waiting: waiting[0] ? present(waiting[0]) : null,
    older: older.map(present),
  });
}

let uploading = false;

/** Takes the file as the raw body of the request, checks it, and keeps it only when every check is a yes. */
export async function uploadAppService(admin: Admin, req: Request) {
  if (!bucketReady()) return fail(409, 'The bucket for app files is not connected on Railway yet.');
  if (Number(req.headers['content-length'] || 0) > MAX_BYTES) return fail(413, 'This file is larger than 200 MB.');
  if (uploading) return fail(409, 'Another file is being checked. Try again in a minute.');
  uploading = true;
  const file = path.join(os.tmpdir(), `app-${crypto.randomUUID()}.apk`);
  try {
    await ensureAppTables();
    let size = 0;
    const limit = new Transform({
      transform(chunk, _e, next) {
        size += chunk.length;
        next(size > MAX_BYTES ? new ApkError('This file is larger than 200 MB.') : null, chunk);
      },
    });
    await pipeline(req, limit, fs.createWriteStream(file));
    const info = readApk(await fs.promises.readFile(file));

    const live = await liveRelease();
    const wanted = (process.env.APP_KEY_SHA256 || '').replace(/[^0-9a-f]/gi, '').toLowerCase() || (await setting('signKey'));
    const newest = Number(((await db.$queryRawUnsafe(`SELECT COALESCE(MAX("build"), 0)::int AS n FROM "app_releases" WHERE "status" <> 'checked'`)) as { n: number }[])[0]?.n || 0);
    const checks = {
      app: info.packageName === PACKAGE,
      newer: info.build > newest,
      key: !!info.key && !info.testKey && (!wanted || info.key === wanted),
    };
    const answer = { versionName: info.versionName, build: info.build, size, packageName: info.packageName, liveBuild: newest || null, liveName: live?.versionName ?? null, keyProblem: checks.key ? null : !info.key ? 'broken' : info.testKey ? 'test' : 'other', checks };
    if (!checks.app || !checks.newer || !checks.key) return ok({ accepted: false, ...answer });

    // Only one file waits at a time: a new one takes the place of the last.
    for (const old of await rows(`"status" = 'checked'`)) await dropRelease(old);
    const id = crypto.randomUUID(), fileKey = `app/${info.build}-${id.slice(0, 8)}.apk`;
    const pathStyle = await putFile(fileKey, file);
    await db.$executeRawUnsafe(
      `INSERT INTO "app_releases" ("id", "versionName", "build", "size", "minSdk", "signKey", "fileKey", "pathStyle", "byName") VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      id, info.versionName || String(info.build), info.build, size, info.minSdk, info.key, fileKey, pathStyle, nameOf(admin),
    );
    return ok({ accepted: true, id, ...answer });
  } catch (e: any) {
    if (e instanceof ApkError) return fail(400, e.message);
    if (req.destroyed && !req.complete) return fail(400, 'The upload stopped before the end. Try again.');
    if (/bucket/.test(String(e?.message))) return fail(502, e.message);
    throw e;
  } finally {
    uploading = false;
    fs.promises.unlink(file).catch(() => undefined);
  }
}

async function dropRelease(r: Release) {
  await db.$executeRawUnsafe(`DELETE FROM "app_releases" WHERE "id" = $1 AND "status" = 'checked'`, r.id);
  await removeFile(r.fileKey, r.pathStyle);
}

export async function cancelAppService(id: string) {
  await ensureAppTables();
  const r = (await rows(`"id" = $1`, id))[0];
  if (!r || r.status !== 'checked') return fail(404, 'That file is not waiting any more.');
  await dropRelease(r);
  return ok({ id }, 'Removed');
}

export async function publishAppService(admin: Admin, id: string, body: Record<string, unknown>) {
  await ensureAppTables();
  const r = (await rows(`"id" = $1`, id))[0];
  if (!r || r.status !== 'checked') return fail(404, 'That file is not waiting any more.');
  const notes = String(body?.notes ?? '').trim();
  if (notes.length < 5) return fail(400, 'Write what is new, in one or two sentences.');
  if (notes.length > 300) return fail(400, 'Keep what is new under 300 letters.');
  const live = await liveRelease();
  if (live && live.build >= r.build) return fail(409, 'A newer version is already live.');
  await db.$transaction([
    db.$executeRawUnsafe(`UPDATE "app_releases" SET "status" = 'old' WHERE "status" = 'live'`),
    db.$executeRawUnsafe(`UPDATE "app_releases" SET "status" = 'live', "notes" = $2, "mustUpdate" = $3, "byName" = $4, "liveAt" = CURRENT_TIMESTAMP WHERE "id" = $1`, id, notes, body?.mustUpdate === true, nameOf(admin)),
    db.$executeRawUnsafe(`INSERT INTO "app_settings" ("key", "value") VALUES ('signKey', $1) ON CONFLICT ("key") DO NOTHING`, r.signKey),
  ]);
  forgetAppCache();
  return ok({ id }, `Version ${r.versionName} is live`);
}

export async function offerAppService(on: unknown) {
  if (typeof on !== 'boolean') return fail(400, 'Choose on or off.');
  await ensureAppTables();
  await setSetting('offer', on ? 'on' : 'off');
  forgetAppCache();
  return ok({ offer: on }, on ? 'The website offers the app again.' : 'The website no longer offers the app.');
}
