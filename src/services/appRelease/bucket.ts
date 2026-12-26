import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';

/*
  The private Railway bucket that keeps the app files (26 Dec 2026).

  Students never get the bucket's keys: the server hands out a link that works for one hour.
  Downloads go straight from the bucket, so they cost nothing and do not slow the server down.
  The names on the left are the ones Railway gives; the AWS names work too.
*/
const env = (...names: string[]) => names.map((n) => process.env[n]?.trim()).find(Boolean) || '';

const config = () => ({
  bucket: env('APP_BUCKET', 'BUCKET', 'AWS_S3_BUCKET_NAME', 'AWS_BUCKET_NAME'),
  id: env('ACCESS_KEY_ID', 'AWS_ACCESS_KEY_ID'),
  secret: env('SECRET_ACCESS_KEY', 'AWS_SECRET_ACCESS_KEY'),
  region: env('REGION', 'AWS_REGION', 'AWS_DEFAULT_REGION') || 'auto',
  endpoint: env('ENDPOINT', 'AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_S3').replace(/\/+$/, ''),
});

export const bucketReady = () => {
  const c = config();
  return !!(c.bucket && c.id && c.secret && c.endpoint);
};

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key: crypto.BinaryLike, text: string) => crypto.createHmac('sha256', key).update(text).digest();

/** A signed link for one file (S3 signature version 4). `path` puts the bucket's name in the path, for older buckets. */
export function signedLink(method: 'GET' | 'PUT' | 'DELETE', key: string, seconds: number, extra: Record<string, string> = {}, path = false, now = new Date(), c = config()) {
  const base = new URL(c.endpoint), host = path ? base.host : `${c.bucket}.${base.host}`;
  const uri = `${path ? `/${enc(c.bucket)}` : ''}/${key.split('/').map(enc).join('/')}`;
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = time.slice(0, 8), scope = `${day}/${c.region}/s3/aws4_request`;
  const query: Record<string, string> = { ...extra, 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${c.id}/${scope}`, 'X-Amz-Date': time, 'X-Amz-Expires': String(seconds), 'X-Amz-SignedHeaders': 'host' };
  const q = Object.keys(query)
    .map((k) => [enc(k), enc(query[k])])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const request = [method, uri, q, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const text = ['AWS4-HMAC-SHA256', time, scope, crypto.createHash('sha256').update(request).digest('hex')].join('\n');
  const signing = [day, c.region, 's3', 'aws4_request'].reduce<crypto.BinaryLike>((k, part) => hmac(k, part), `AWS4${c.secret}`);
  return `${base.protocol}//${host}${uri}?${q}&X-Amz-Signature=${crypto.createHmac('sha256', signing).update(text).digest('hex')}`;
}

function send(url: string, method: string, file?: string): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = (url.startsWith('http:') ? http : https).request(
      url,
      { method, headers: file ? { 'content-length': fs.statSync(file).size, 'content-type': 'application/vnd.android.package-archive' } : {}, timeout: 10 * 60 * 1000 },
      (res) => {
        let text = '';
        res.on('data', (d) => (text = (text + d).slice(0, 2000)));
        res.on('end', () => done({ status: res.statusCode || 0, text }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('The bucket took too long to answer.')));
    req.on('error', fail);
    if (file) fs.createReadStream(file).on('error', fail).pipe(req);
    else req.end();
  });
}

/** Saves the file. Returns whether this bucket wants its name in the path. */
export async function putFile(key: string, file: string): Promise<boolean> {
  let last = '';
  for (const path of [false, true]) {
    try {
      const r = await send(signedLink('PUT', key, 3600, {}, path), 'PUT', file);
      if (r.status >= 200 && r.status < 300) return path;
      last = `${r.status} ${r.text.match(/<Code>([^<]+)/)?.[1] || ''}`.trim();
    } catch (e: any) {
      last = String(e?.code || e?.message || e);
    }
  }
  console.error('[app] The bucket refused the file:', last); // never the link, which is a key
  throw new Error('The file is fine, but the bucket did not take it. Check the bucket settings on Railway.');
}

export async function removeFile(key: string, path: boolean) {
  await send(signedLink('DELETE', key, 300, {}, path), 'DELETE').catch(() => undefined);
}

export const downloadLink = (key: string, path: boolean) =>
  signedLink('GET', key, 3600, { 'response-content-disposition': 'attachment; filename="AlignTraits.apk"', 'response-content-type': 'application/vnd.android.package-archive' }, path);
