import crypto from 'crypto';
import zlib from 'zlib';

/*
  Reads an Android app file (.apk) before any student can get it (26 Dec 2026).

  - The manifest inside says which app it is and its version.
  - The signature says who made it. It is checked the way a phone checks it (APK signature
    scheme v2 and v3): the key's signature is right, and nothing in the file changed since.

  An .apk is a zip: [files][signing block][list of files][end record].
*/

export class ApkError extends Error {}

export type ApkInfo = {
  packageName: string;
  versionName: string;
  build: number;
  minSdk: number;
  /** Fingerprint (SHA-256) of the key that signed the file, or null when the signature is missing or broken. */
  key: string | null;
  /** Signed with the throwaway key that every test build gets. */
  testKey: boolean;
};

const BROKEN = 'This file is not a complete Android app file. Download it again and try once more.';

/** Reads "length, then that many bytes" one after another. */
class Reader {
  at = 0;
  constructor(public b: Buffer) {}
  get more() {
    return this.at < this.b.length;
  }
  u32() {
    const v = this.b.readUInt32LE(this.at);
    this.at += 4;
    return v;
  }
  part() {
    const n = this.u32();
    if (this.at + n > this.b.length) throw new ApkError(BROKEN);
    const out = this.b.subarray(this.at, this.at + n);
    this.at += n;
    return new Reader(out);
  }
}

/* ----------------------------- the zip ----------------------------- */

function layout(b: Buffer) {
  // The end record is 22 bytes, plus a comment of up to 65,535 bytes.
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50 && b.readUInt16LE(i + 20) === b.length - i - 22) {
      const list = b.readUInt32LE(i + 16);
      if (list > i) break;
      return { end: i, list, count: b.readUInt16LE(i + 10) };
    }
  }
  throw new ApkError(BROKEN);
}

function readEntry(b: Buffer, z: { list: number; end: number; count: number }, name: string): Buffer {
  let at = z.list;
  for (let i = 0; i < z.count && at + 46 <= z.end; i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) break;
    const method = b.readUInt16LE(at + 10), packed = b.readUInt32LE(at + 20), size = b.readUInt32LE(at + 24);
    const n = b.readUInt16LE(at + 28), skip = b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32), local = b.readUInt32LE(at + 42);
    if (b.toString('utf8', at + 46, at + 46 + n) === name) {
      const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
      const data = b.subarray(start, start + packed);
      if (size > 5_000_000) throw new ApkError(BROKEN);
      return method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 5_000_000 }) : data;
    }
    at += 46 + n + skip;
  }
  throw new ApkError(BROKEN);
}

/* ----------------------------- the manifest (Android's binary XML) ----------------------------- */

function strings(c: Buffer): string[] {
  const count = c.readUInt32LE(8), utf8 = (c.readUInt32LE(16) & 256) !== 0, start = c.readUInt32LE(20), out: string[] = [];
  for (let i = 0; i < count; i++) {
    let at = start + c.readUInt32LE(28 + i * 4);
    if (utf8) {
      at += c[at] & 0x80 ? 2 : 1; // length in letters, not needed
      let n = c[at++];
      if (n & 0x80) n = ((n & 0x7f) << 8) | c[at++];
      out.push(c.toString('utf8', at, at + n));
    } else {
      let n = c.readUInt16LE(at);
      at += 2;
      if (n & 0x8000) {
        n = ((n & 0x7fff) << 16) | c.readUInt16LE(at);
        at += 2;
      }
      out.push(c.toString('utf16le', at, at + n * 2));
    }
  }
  return out;
}

function readManifest(xml: Buffer) {
  let pool: string[] = [], ids: number[] = [];
  const out = { packageName: '', versionName: '', build: 0, minSdk: 0 };
  for (let at = 8; at + 8 <= xml.length; ) {
    const type = xml.readUInt16LE(at), size = xml.readUInt32LE(at + 4);
    if (size < 8 || at + size > xml.length) throw new ApkError(BROKEN);
    const c = xml.subarray(at, at + size);
    if (type === 0x0001) pool = strings(c);
    else if (type === 0x0180) ids = Array.from({ length: (size - 8) / 4 }, (_, i) => c.readUInt32LE(8 + i * 4));
    else if (type === 0x0102) {
      const el = pool[c.readUInt32LE(20)];
      if (el === 'manifest' || el === 'uses-sdk') {
        const first = 16 + c.readUInt16LE(24), step = c.readUInt16LE(26), n = c.readUInt16LE(28);
        for (let i = 0; i < n; i++) {
          const a = first + i * step, name = c.readUInt32LE(a + 4), id = ids[name], raw = c.readInt32LE(a + 8), num = c.readUInt32LE(a + 16);
          if (el === 'manifest' && pool[name] === 'package') out.packageName = pool[raw] || '';
          else if (el === 'manifest' && id === 0x0101021b) out.build = num;
          else if (el === 'manifest' && id === 0x0101021c) out.versionName = raw >= 0 ? pool[raw] || '' : '';
          else if (el === 'uses-sdk' && id === 0x0101020c) out.minSdk = num;
        }
      }
    }
    at += size;
  }
  if (!out.packageName) throw new ApkError(BROKEN);
  return out;
}

/* ----------------------------- the signature ----------------------------- */

const SCHEMES = [0x7109871a, 0xf05368c0, 0x1b93ad61]; // v2, v3, v3.1
const PSS = crypto.constants.RSA_PKCS1_PSS_PADDING;
const WAYS: Record<number, { hash: 'sha256' | 'sha512'; pss?: number }> = {
  0x0101: { hash: 'sha256', pss: 32 },
  0x0102: { hash: 'sha512', pss: 64 },
  0x0103: { hash: 'sha256' },
  0x0104: { hash: 'sha512' },
  0x0201: { hash: 'sha256' },
  0x0202: { hash: 'sha512' },
  0x0301: { hash: 'sha256' },
};

/** The fingerprint Android signs: every 1 MB piece of the file, then all the pieces together. */
function contentDigest(parts: Buffer[], hash: string) {
  const MB = 1048576, pieces: Buffer[] = [];
  for (const p of parts) {
    for (let i = 0; i < p.length; i += MB) {
      const piece = p.subarray(i, i + MB), head = Buffer.alloc(5);
      head[0] = 0xa5;
      head.writeUInt32LE(piece.length, 1);
      pieces.push(crypto.createHash(hash).update(head).update(piece).digest());
    }
  }
  const head = Buffer.alloc(5);
  head[0] = 0x5a;
  head.writeUInt32LE(pieces.length, 1);
  return crypto.createHash(hash).update(head).update(Buffer.concat(pieces)).digest();
}

function signer(b: Buffer, z: { list: number; end: number }): crypto.X509Certificate | null {
  if (z.list < 32 || b.toString('latin1', z.list - 16, z.list) !== 'APK Sig Block 42') return null;
  const size = Number(b.readBigUInt64LE(z.list - 24)), start = z.list - size - 8;
  if (start < 0 || Number(b.readBigUInt64LE(start)) !== size) return null;

  const end = Buffer.from(b.subarray(z.end));
  end.writeUInt32LE(start, 16); // the end record as it was before the signing block was put in
  const digests = new Map<string, Buffer>();
  const digest = (hash: string) => {
    if (!digests.has(hash)) digests.set(hash, contentDigest([b.subarray(0, start), b.subarray(z.list, z.end), end], hash));
    return digests.get(hash) as Buffer;
  };

  let found: crypto.X509Certificate | null = null;
  for (let at = start + 8; at + 12 <= z.list - 24; ) {
    const len = Number(b.readBigUInt64LE(at)), id = b.readUInt32LE(at + 8);
    if (len < 4 || at + 8 + len > z.list - 24) return null;
    if (SCHEMES.includes(id)) {
      const signers = new Reader(b.subarray(at + 12, at + 8 + len)).part();
      let n = 0;
      while (signers.more) {
        if (++n > 1) return null; // our file has one signer
        const s = signers.part(), signed = s.part();
        if (id !== 0x7109871a) s.at += 8; // v3 names the Android versions it is for
        const signatures = s.part();
        const inner = new Reader(signed.b), listed = inner.part(), certs = inner.part();
        const cert = new crypto.X509Certificate(certs.part().b);
        const claims = new Map<number, Buffer>();
        while (listed.more) {
          const d = listed.part();
          claims.set(d.u32(), d.part().b);
        }
        let good = 0;
        while (signatures.more) {
          const g = signatures.part(), way = g.u32(), value = g.part().b, w = WAYS[way];
          if (!w) continue;
          const claim = claims.get(way);
          if (!claim || !claim.equals(digest(w.hash))) return null;
          if (!crypto.verify(w.hash, signed.b, w.pss ? { key: cert.publicKey, padding: PSS, saltLength: w.pss } : cert.publicKey, value)) return null;
          good++;
        }
        if (!good) return null;
        if (found && found.fingerprint256 !== cert.fingerprint256) return null;
        found = cert;
      }
      if (!n) return null;
    }
    at += 8 + len;
  }
  return found;
}

export function readApk(b: Buffer): ApkInfo {
  if (b.length < 1000 || b.readUInt32LE(0) !== 0x04034b50) throw new ApkError('This is not an Android app file (.apk). If it is a zip from GitHub, unzip it first and use app-release.apk.');
  let info: ReturnType<typeof readManifest>, z: ReturnType<typeof layout>;
  try {
    z = layout(b);
    info = readManifest(readEntry(b, z, 'AndroidManifest.xml'));
  } catch (e) {
    if (e instanceof ApkError && !b.includes('AndroidManifest.xml')) {
      throw new ApkError('This zip is not an Android app file. If it came from GitHub, unzip it first and use app-release.apk.');
    }
    throw e instanceof ApkError ? e : new ApkError(BROKEN);
  }
  let cert: crypto.X509Certificate | null = null;
  try {
    cert = signer(b, z);
  } catch {
    cert = null;
  }
  return { ...info, key: cert ? cert.fingerprint256.replace(/:/g, '').toLowerCase() : null, testKey: !!cert && /CN=Android Debug/i.test(cert.subject) };
}
