import crypto from 'crypto';

/*
  Sends one alert to one phone through Firebase Cloud Messaging (25 Dec 2026).

  Firebase only delivers. AlignTraits decides who hears what and when (./phone.ts), and the words that
  leave here never hold a score, a chance or a course name.

  A phone is known by its Firebase installation id ("fid"), the way Google asks new apps to do it.
  Off until FIREBASE_KEY is set on Railway: the service account file from Firebase, pasted whole.
*/

type Key = { client_email: string; private_key: string; project_id: string };
let complained = false;
function readKey(): Key | null {
  const raw = (process.env.FIREBASE_KEY || '').trim();
  if (!raw) return null;
  try {
    const j = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    if (typeof j.client_email === 'string' && typeof j.private_key === 'string' && typeof j.project_id === 'string') return j;
  } catch {
    // told below
  }
  if (!complained) console.error('[phone alerts] FIREBASE_KEY is set but could not be read. Paste the whole file from Firebase again.');
  complained = true;
  return null;
}
export const firebaseReady = () => !!readKey();

async function call(url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 12000);
  try {
    const r = await fetch(url, { ...init, signal: stop.signal });
    const text = await r.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: r.status, body };
  } catch {
    return { status: 0, body: null }; // no answer
  } finally {
    clearTimeout(timer);
  }
}

let pass: { token: string; until: number; who: string } | null = null;
async function accessToken(key: Key): Promise<string | null> {
  if (pass && pass.who === key.client_email && pass.until > Date.now()) return pass.token;
  const now = Math.floor(Date.now() / 1000);
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const words = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: key.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const signed = `${words}.${crypto.createSign('RSA-SHA256').update(words).sign(key.private_key).toString('base64url')}`;
  const r = await call('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signed }).toString(),
  });
  if (!r.body?.access_token) {
    console.error('[phone alerts] Google refused the key:', r.status, String(r.body?.error_description || r.body?.error || '').slice(0, 200));
    return null;
  }
  pass = { token: r.body.access_token, until: Date.now() + (Math.min(Number(r.body.expires_in) || 3600, 3600) - 300) * 1000, who: key.client_email };
  return pass.token;
}

export type Alert = { title: string; body: string; data: Record<string, string>; tag: string; channel: 'dates' | 'courses' | 'messages' | 'account' };

/** sent, gone (the app was removed from that phone), or later (try again). `check`: Firebase only looks, nothing is shown. */
export async function sendToPhone(fid: string, a: Alert, check = false): Promise<'sent' | 'gone' | 'later'> {
  const key = readKey();
  if (!key) return 'later';
  try {
    const token = await accessToken(key);
    if (!token) return 'later';
    const r = await call(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(key.project_id)}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(check ? { validate_only: true } : {}),
        message: {
          fid,
          notification: { title: a.title, body: a.body },
          data: a.data,
          // The tag replaces an older alert about the same thing on the phone. After 12 hours it is no longer news.
          android: { priority: 'HIGH', ttl: '43200s', notification: { channel_id: a.channel, tag: a.tag } },
        },
      }),
    });
    if (r.status >= 200 && r.status < 300) return 'sent';
    const code = (r.body?.error?.details || []).map((d: any) => d?.errorCode).find(Boolean) || r.body?.error?.status || '';
    if (r.status === 404 || code === 'UNREGISTERED') return 'gone';
    if (r.status === 401) pass = null;
    console.error('[phone alerts] Firebase answered', r.status, code, String(r.body?.error?.message || '').slice(0, 200));
    return 'later';
  } catch (e) {
    console.error('[phone alerts]', e);
    return 'later';
  }
}
