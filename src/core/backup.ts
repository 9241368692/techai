// Encrypted backups (pg_dump of the publishing schema → AES-256-GCM) with a restore test into a scratch database.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import pg from 'pg';
import { config } from '../config.ts';
import { pool } from '../db.ts';
import { audit } from './audit.ts';
import { open as openSecret, seal } from '../lib/crypto.ts';

const key = () => createHash('sha256').update(openSecret(seal('backup-key')) + config.masterKeyFile + (process.env.PUBOS_BACKUP_PASSPHRASE ?? 'dev')).digest();
export function encryptBuf(b: Buffer) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv); const ct = Buffer.concat([c.update(b), c.final()]); return Buffer.concat([Buffer.from('PUBOSBK1'), iv, c.getAuthTag(), ct]); }
export function decryptBuf(b: Buffer) { if (b.subarray(0, 8).toString() !== 'PUBOSBK1') throw new Error('not a PubOS backup'); const d = createDecipheriv('aes-256-gcm', key(), b.subarray(8, 20)); d.setAuthTag(b.subarray(20, 36)); return Buffer.concat([d.update(b.subarray(36)), d.final()]); }
const pgArgs = (url: string) => { const u = new URL(url); return ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', u.pathname.slice(1)]; };
export async function backup(dir = config.backupDir) {
  mkdirSync(dir, { recursive: true });
  const sql = execFileSync('pg_dump', [...pgArgs(config.databaseUrl), '--schema=publishing', '--no-owner', '--no-privileges', '--inserts'], { maxBuffer: 1 << 30 });
  const file = join(dir, `pubos-${new Date().toISOString().replace(/[:.]/g, '-')}.sql.enc`);
  writeFileSync(file, encryptBuf(sql), { mode: 0o600 });
  await audit(pool, 'system', 'backup.created', { file, bytes: sql.length });
  return file;
}
/** Restore into a scratch database and compare row counts + audit chain head: proves the backup is usable. */
export async function restoreTest(file: string) {
  const sql = decryptBuf(readFileSync(file));
  const admin = new pg.Client({ connectionString: config.databaseUrl.replace(/\/[^/]*$/, '/postgres') }); await admin.connect();
  const name = `pubos_restore_${Date.now()}`; await admin.query(`CREATE DATABASE ${name}`);
  try {
    const url = config.databaseUrl.replace(/\/[^/]*$/, `/${name}`);
    execFileSync('psql', [...pgArgs(url), '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql, stdio: ['pipe', 'ignore', 'pipe'] });
    const c = new pg.Client({ connectionString: url }); await c.connect();
    const cnt = async (cl: pg.Client, t: string) => Number((await cl.query(`SELECT count(*) FROM publishing.${t}`)).rows[0].count);
    const live = new pg.Client({ connectionString: config.databaseUrl }); await live.connect();
    const tables = ['articles', 'revisions', 'claims', 'reviews', 'releases', 'audit_events', 'revenue_entries'];
    const cmp: Record<string, [number, number]> = {}; let ok = true;
    for (const t of tables) { const a = await cnt(live, t), b = await cnt(c, t); cmp[t] = [a, b]; if (a !== b) ok = false; }
    const h1 = (await live.query('SELECT hash FROM publishing.audit_events ORDER BY seq DESC LIMIT 1')).rows[0]?.hash, h2 = (await c.query('SELECT hash FROM publishing.audit_events ORDER BY seq DESC LIMIT 1')).rows[0]?.hash;
    await live.end(); await c.end();
    return { ok: ok && h1 === h2, counts: cmp, audit_head_match: h1 === h2 };
  } finally { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); }
}
export const listBackups = (dir = config.backupDir) => { try { return readdirSync(dir).filter((f) => f.endsWith('.sql.enc')).sort(); } catch { return []; } };
