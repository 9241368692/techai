import { createHmac, timingSafeEqual } from 'node:crypto';
import { pool, one, tx } from '../db.ts';
import { config } from '../config.ts';
import { deriveKey, hashPassword, verifyPassword, sha256, token, seal, open } from '../lib/crypto.ts';
import { newSecret, verifyTotp, otpauthUri } from '../lib/totp.ts';
import { audit } from './audit.ts';

export interface Principal { kind: 'owner' | 'agent'; id: string; email?: string; agentId?: string; csrf?: string; perms: string[]; }

export async function createOwner(email: string, password: string) {
  if (password.length < 12) throw new Error('password must be at least 12 characters');
  const secret = newSecret();
  const u = await one(pool, `INSERT INTO users(email, pw_hash, role, totp_secret_enc, totp_enabled) VALUES ($1,$2,'owner',$3,true) RETURNING id`, [email.toLowerCase(), hashPassword(password), seal(secret)]);
  await audit(pool, 'system', 'owner.created', { email });
  return { id: u.id as string, totpSecret: secret, otpauth: otpauthUri(email, secret) };
}
export async function login(email: string, password: string, code: string): Promise<{ token: string; csrf: string } | { error: string }> {
  const u = await one(pool, 'SELECT * FROM users WHERE email=$1 AND role=$2', [email.toLowerCase(), 'owner']);
  const fail = async (why: string) => { await audit(pool, `anon:${email.slice(0, 64)}`, 'login.failed', { why }); return { error: 'invalid credentials' }; };
  if (!u) { verifyPassword(password, 'scrypt$00$00'); return fail('no_user'); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) { verifyPassword(password, u.pw_hash); await audit(pool, `anon:${email.slice(0, 64)}`, 'login.failed', { why: 'locked' }); return { error: 'invalid credentials' }; }   // same answer as any failure: no account enumeration
  const bump = async () => {
    const n = u.failed_attempts + 1;
    await pool.query('UPDATE users SET failed_attempts=$2, locked_until=$3 WHERE id=$1', [u.id, n >= config.maxLoginAttempts ? 0 : n, n >= config.maxLoginAttempts ? new Date(Date.now() + config.lockMinutes * 60e3) : null]);
  };
  if (!verifyPassword(password, u.pw_hash)) { await bump(); return fail('bad_password'); }
  const step = u.totp_enabled ? verifyTotp(open(u.totp_secret_enc), code) : null;
  if (u.totp_enabled && step === null) { await bump(); return fail('bad_totp'); }
  if (step !== null) {
    const ins = await pool.query('INSERT INTO totp_used(user_id, step) VALUES ($1,$2) ON CONFLICT DO NOTHING', [u.id, step]);
    if (!ins.rowCount) return fail('totp_replay');
  }
  await pool.query('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=$1', [u.id]);
  const t = token(), csrf = token(16);
  await pool.query('INSERT INTO sessions(token_hash, user_id, csrf, mfa_ok, expires_at) VALUES ($1,$2,$3,true,$4)', [sha256(t), u.id, csrf, new Date(Date.now() + config.sessionHours * 3600e3)]);
  await audit(pool, `owner:${u.id}`, 'login.ok', {});
  return { token: t, csrf };
}
export async function logout(t: string) { await pool.query('DELETE FROM sessions WHERE token_hash=$1', [sha256(t)]); }
export async function sessionPrincipal(t: string | undefined): Promise<Principal | null> {
  if (!t) return null;
  const r = await one(pool, `SELECT s.csrf, s.mfa_ok, u.id, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at > now()`, [sha256(t)]);
  if (!r || !r.mfa_ok) return null;
  return { kind: 'owner', id: `owner:${r.id}`, email: r.email, csrf: r.csrf, perms: ['*'] };
}

// ---- agent service tokens (role-scoped, short-lived, HMAC with a key derived from the master key)
const svcKey = () => deriveKey('service-token');   // from master key bytes: unforgeable without the key file
export function signServiceToken(agentId: string, ttlSec = 900) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec, body = `${agentId}.${exp}`;
  return `${body}.${createHmac('sha256', svcKey()).update(body).digest('hex')}`;
}
export async function servicePrincipal(tok: string | undefined): Promise<Principal | null> {
  if (!tok) return null;
  const [agentId, exp, sig] = tok.split('.');
  if (!agentId || !exp || !sig || !/^[0-9a-f]{64}$/.test(sig) || Number(exp) < Date.now() / 1000) return null;   // strict hex: Buffer.from(...,'hex') silently truncates junk
  const want = createHmac('sha256', svcKey()).update(`${agentId}.${exp}`).digest();
  const got = Buffer.from(sig, 'hex');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  const a = await one(pool, 'SELECT agent_id, permissions FROM agents WHERE agent_id=$1 AND enabled AND NOT suspended', [agentId]);
  return a ? { kind: 'agent', id: a.agent_id, agentId: a.agent_id, perms: a.permissions } : null;
}
export const can = (p: Principal | null, perm: string) => !!p && (p.perms.includes('*') || p.perms.includes(perm));
void tx;
