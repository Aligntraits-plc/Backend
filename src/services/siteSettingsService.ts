import { db } from '../config/db';

/*
  Website switches the admin can turn on or off (20 Dec 2026). Today: the Finances
  section of the public website. Stored in one small key/value table that this file
  creates if it is missing, so no migration is needed.

  The public website reads GET /site-settings on every page load; the answer is
  cached here for 30 seconds, so a change shows within a minute.
*/

export type SiteSettings = { financesEnabled: boolean };
const DEFAULTS: SiteSettings = { financesEnabled: true };
const KEYS = Object.keys(DEFAULTS) as (keyof SiteSettings)[];

let ready: Promise<void> | null = null;
const ensureTable = () => {
  if (!ready) {
    ready = db
      .$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "site_settings" (
          "key" TEXT NOT NULL,
          "value" JSONB NOT NULL,
          "updatedBy" TEXT,
          "updatedByName" TEXT,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "site_settings_pkey" PRIMARY KEY ("key")
        )`,
      )
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
};

type Row = { key: string; value: unknown; updatedBy: string | null; updatedByName: string | null; updatedAt: Date };
let cache: { at: number; rows: Row[] } | null = null;

const readRows = async (): Promise<Row[]> => {
  if (cache && Date.now() - cache.at < 30_000) return cache.rows;
  await ensureTable();
  const rows = (await db.$queryRawUnsafe(`SELECT "key", "value", "updatedBy", "updatedByName", "updatedAt" FROM "site_settings"`)) as Row[];
  cache = { at: Date.now(), rows };
  return rows;
};

const toSettings = (rows: Row[]): SiteSettings => {
  const out: SiteSettings = { ...DEFAULTS };
  for (const r of rows) {
    if (r.key === 'financesEnabled' && typeof r.value === 'boolean') out.financesEnabled = r.value;
  }
  return out;
};

/** Public: what the website should show. Falls back to everything on if the table can't be read. */
export const publicSiteSettingsService = async () => {
  try {
    return { status: 200, ok: true, data: toSettings(await readRows()) };
  } catch {
    return { status: 200, ok: true, data: { ...DEFAULTS } };
  }
};

/** Admin: the switches with who changed each one last. */
export const adminSiteSettingsService = async () => {
  const rows = await readRows();
  const settings = toSettings(rows);
  const changes = Object.fromEntries(
    KEYS.map((k) => {
      const r = rows.find((x) => x.key === k);
      return [k, r ? { by: r.updatedByName || null, at: r.updatedAt } : null];
    }),
  );
  return { status: 200, ok: true, data: { settings, changes } };
};

/** Admin: change one or more switches. Unknown keys and non-boolean values are refused. */
export const updateSiteSettingsService = async (me: any, body: Record<string, unknown>) => {
  const updates = KEYS.filter((k) => k in (body || {}));
  if (!updates.length) return { status: 400, ok: false, message: 'Nothing to change.' };
  for (const k of updates) {
    if (typeof body[k] !== 'boolean') return { status: 400, ok: false, message: `${k} must be true or false.` };
  }
  await ensureTable();
  const name = [me?.firstname, me?.lastname].filter(Boolean).join(' ') || me?.email || null;
  for (const k of updates) {
    await db.$executeRawUnsafe(
      `INSERT INTO "site_settings" ("key", "value", "updatedBy", "updatedByName", "updatedAt")
       VALUES ($1, $2::jsonb, $3, $4, CURRENT_TIMESTAMP)
       ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedBy" = EXCLUDED."updatedBy",
         "updatedByName" = EXCLUDED."updatedByName", "updatedAt" = CURRENT_TIMESTAMP`,
      k,
      JSON.stringify(body[k]),
      me?.id ?? null,
      name,
    );
  }
  cache = null;
  return adminSiteSettingsService();
};
