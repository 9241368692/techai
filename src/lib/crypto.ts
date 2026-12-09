import { hkdfSync, createHash, randomBytes, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.ts';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const h = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, saltHex, hashHex] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const h = scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(hashHex, 'hex');
  return want.length === h.length && timingSafeEqual(want, h);
}

// ---- vault: AES-256-GCM, master key lives in a file OUTSIDE the database (0600).
function masterKey(): Buffer {
  const f = config.masterKeyFile;
  if (!existsSync(f)) {
    if (config.appEnv === 'production') throw new Error('master key file missing in production');
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return Buffer.from(readFileSync(f, 'utf8').trim(), 'hex');
}
/** Purpose-bound subkey derived from the master key BYTES (HKDF-SHA256). Never from paths, constants or defaults. */
export function deriveKey(purpose: string): Buffer { return Buffer.from(hkdfSync('sha256', masterKey(), Buffer.alloc(0), `pubos:${purpose}:v2`, 32)); }
export function seal(plain: string): string {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', masterKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
}
export function open(sealed: string): string {
  const [iv, tag, ct] = sealed.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = createDecipheriv('aes-256-gcm', masterKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

// ---- signed webhooks with replay protection: HMAC(secret, ts + '.' + nonce + '.' + body)
export function signWebhook(secret: string, body: string, ts = Math.floor(Date.now() / 1000), nonce = token(12)) {
  const sig = createHmac('sha256', secret).update(`${ts}.${nonce}.${body}`).digest('hex');
  return { ts, nonce, sig };
}
export function verifyWebhookSig(secret: string, body: string, h: { ts: number; nonce: string; sig: string }, now = Math.floor(Date.now() / 1000), skew = 300): 'ok' | 'bad_signature' | 'expired' {
  if (Math.abs(now - h.ts) > skew) return 'expired';
  const want = createHmac('sha256', secret).update(`${h.ts}.${h.nonce}.${body}`).digest();
  const got = Buffer.from(h.sig, 'hex');
  return got.length === want.length && timingSafeEqual(got, want) ? 'ok' : 'bad_signature';
}
/** Redact obvious secrets before logging or writing audit details. */
export function redact(v: unknown): unknown {
  const s = JSON.stringify(v ?? null) ?? 'null';
  return JSON.parse(s.replace(/(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|"(password|secret|token|api[_-]?key|authorization)"\s*:\s*"[^"]*")/gi, (m) => m.startsWith('"') ? m.replace(/:\s*"[^"]*"/, ': "[REDACTED]"') : '[REDACTED]'));
}
