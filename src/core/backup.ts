// Encrypted backups (pg_dump of the publishing schema → AES-256-GCM) with a restore test into a scratch database.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import pg from 'pg';
import { config } from '../config.ts';
import { pool } from '../db.ts';
import { audit } from './audit.ts';
import { deriveKey } from '../lib/crypto.ts';
import { verifyAuditChain } from './audit.ts';

const key = () => deriveKey('backup');   // from master key bytes. Keep an offline copy of master.key: without it backups cannot be decrypted.
export function encryptBuf(b: Buffer) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key(), iv); const ct = Buffer.concat([c.update(b), c.final()]); return Buffer.concat([Buffer.from('PUBOSBK1'), iv, c.getAuthTag(), ct]); }
export function decryptBuf(b: Buffer) { if (b.subarray(0, 8).toString() !== 'PUBOSBK1') throw new Error('not a PubOS backup'); const d = createDecipheriv('aes-256-gcm', key(), b.subarray(8, 20)); d.setAuthTag(b.subarray(20, 36)); return Buffer.concat([d.update(b.subarray(36)), d.final()]); }
const pgArgs = (url: string) => { const u = new URL(url); return ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', u.pathname.slice(1)]; };
const TABLES = ['sites', 'articles', 'revisions', 'claims', 'reviews', 'releases', 'audit_events', 'revenue_entries', 'job_submissions', 'monetization_activation'];
/** Consistent backup: the manifest (row counts + audit head) and pg_dump read the SAME exported snapshot, so a restore can be
 *  checked against what the backup actually contains, not against a live database that has moved on. */
export async function backup(dir = config.backupDir) {
  mkdirSync(dir, { recursive: true });
  await audit(pool, 'system', 'backup.started', {});
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snap = (await c.query('SELECT pg_export_snapshot() s')).rows[0].s;
    const counts: Record<string, number> = {};
    for (const t of TABLES) counts[t] = Number((await c.query(`SELECT count(*) n FROM publishing.${t}`)).rows[0].n);
    const head = (await c.query('SELECT seq, hash FROM publishing.audit_events ORDER BY seq DESC LIMIT 1')).rows[0] ?? null;
    const sql = execFileSync('pg_dump', [...pgArgs(config.databaseUrl), `--snapshot=${snap}`, '--schema=publishing', '--no-owner', '--no-privileges', '--inserts'], { maxBuffer: 1 << 30 });
    await c.query('COMMIT');
    const manifest = Buffer.from(JSON.stringify({ v: 2, created_at: new Date().toISOString(), counts, audit_head: head }));
    const file = join(dir, `pubos-${new Date().toISOString().replace(/[:.]/g, '-')}.sql.enc`);
    const hdr = Buffer.alloc(4); hdr.writeUInt32BE(manifest.length);
    writeFileSync(file, encryptBuf(Buffer.concat([Buffer.from('PUBOSV2\n'), hdr, manifest, sql])), { mode: 0o600 });
    await audit(pool, 'system', 'backup.created', { file, bytes: sql.length, counts });
    return file;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
function unpack(buf: Buffer): { manifest: any; sql: Buffer } {
  if (buf.subarray(0, 8).toString() !== 'PUBOSV2\n') return { manifest: null, sql: buf };
  const n = buf.readUInt32BE(8); return { manifest: JSON.parse(buf.subarray(12, 12 + n).toString()), sql: buf.subarray(12 + n) };
}
/** Restore into a scratch database and compare row counts + audit chain head: proves the backup is usable. */
export async function restoreTest(file: string) {
  const { manifest, sql } = unpack(decryptBuf(readFileSync(file)));
  if (!manifest) return { ok: false, reason: 'legacy backup without manifest: take a new backup' };
  const admin = new pg.Client({ connectionString: config.databaseUrl.replace(/\/[^/]*$/, '/postgres') }); await admin.connect();
  const name = `pubos_restore_${Date.now()}`; await admin.query(`CREATE DATABASE ${name}`);
  try {
    const url = config.databaseUrl.replace(/\/[^/]*$/, `/${name}`);
    execFileSync('psql', [...pgArgs(url), '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql, stdio: ['pipe', 'ignore', 'pipe'] });
    const c = new pg.Client({ connectionString: url, options: '-c search_path=publishing,public' }); await c.connect();
    const cmp: Record<string, [number, number]> = {}; let ok = true;
    for (const t of Object.keys(manifest.counts)) { const b = Number((await c.query(`SELECT count(*) n FROM publishing.${t}`)).rows[0].n); cmp[t] = [manifest.counts[t], b]; if (b !== manifest.counts[t]) ok = false; }
    const head = (await c.query('SELECT seq, hash FROM publishing.audit_events ORDER BY seq DESC LIMIT 1')).rows[0] ?? null;
    const headOk = JSON.stringify(head) === JSON.stringify(manifest.audit_head);
    const chain = await verifyAuditChain(c);
    await c.end();
    return { ok: ok && headOk && chain.ok, counts: cmp, audit_head_match: headOk, audit_chain_ok: chain.ok };
  } finally { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); }
}
export const listBackups = (dir = config.backupDir) => { try { return readdirSync(dir).filter((f) => f.endsWith('.sql.enc')).sort(); } catch { return []; } };
