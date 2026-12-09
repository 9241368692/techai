// Secrets live only in vault_secrets (AES-256-GCM under the master key). They are never logged, returned to the UI or committed.
import { pool, one, type Q } from '../db.ts';
import { seal, open } from '../lib/crypto.ts';
import { audit } from './audit.ts';
export const SECRET_NAME = /^[a-z0-9][a-z0-9_.:-]{1,60}$/;
export async function putSecret(q: Q, name: string, value: string, actor: string) {
  if (!actor.startsWith('owner:')) throw new Error('only the owner can store secrets');
  if (!SECRET_NAME.test(name)) throw new Error('invalid secret name');
  if (!value || value.length > 8192) throw new Error('invalid secret value');
  await q.query(`INSERT INTO vault_secrets(name, ciphertext) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, created_at=now()`, [name, seal(value)]);
  await audit(q, actor, 'vault.secret_stored', { name });            // name only, never the value
}
export async function getSecret(name: string): Promise<string | null> { const r = await one(pool, 'SELECT ciphertext FROM vault_secrets WHERE name=$1', [name]); return r ? open(r.ciphertext) : null; }
export async function hasSecret(name: string) { return !!(await one(pool, 'SELECT 1 x FROM vault_secrets WHERE name=$1', [name])); }
export async function deleteSecret(q: Q, name: string, actor: string) { await q.query('DELETE FROM vault_secrets WHERE name=$1', [name]); await audit(q, actor, 'vault.secret_deleted', { name }); }
