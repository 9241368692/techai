// A04: off-site encrypted backups. Destination = a directory the OWNER provides that lives on another machine or medium
// (rclone/sshfs/NFS mount, external disk). Nothing is bought. A copy only counts once it is read back and restore-tested.
import { copyFileSync, readFileSync, existsSync, statSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { pool, one } from '../db.ts';
import { audit } from './audit.ts';
import { restoreTest } from './backup.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';

const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
export async function offsiteConfig(): Promise<{ kind: 'dir'; path: string; keep: number } | null> { const r = await one(pool, `SELECT value FROM app_state WHERE key='offsite_backup'`); return r?.value?.path ? r.value : null; }
export async function setOffsite(path: string, actor: string, keep = 14) {
  if (!actor.startsWith('owner:')) throw new Error('owner only');
  if (!path.startsWith('/')) throw new Error('absolute path required');
  if (/^\/(proc|sys|dev)(\/|$)/.test(path)) throw new Error('not a storage path');   // mkdir -p on procfs can spin forever
  await pool.query(`INSERT INTO app_state(key,value) VALUES ('offsite_backup',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify({ kind: 'dir', path, keep })]);
  await audit(pool, actor, 'offsite.configured', { path });
}
export async function shipOffsite(localFile: string) {
  const cfg = await offsiteConfig();
  if (!cfg) { await raiseAlert({ kind: 'offsite_backup_missing', severity: 'warning', message: 'Off-site backup destination not configured (Setup → Backups).', dedupeKey: 'offsite_backup_missing' }); return { status: 'blocked', reason: 'no_destination' }; }
  try {
    if (!existsSync(cfg.path)) mkdirSync(cfg.path, { recursive: true });
    const dest = join(cfg.path, basename(localFile)); copyFileSync(localFile, dest);
    const a = sha(localFile), b = sha(dest); if (a !== b) throw new Error('checksum mismatch after copy');
    const rt: any = await restoreTest(dest);                                         // prove the OFF-SITE copy restores, not the local one
    await pool.query(`INSERT INTO offsite_backups(file,destination,sha256,verified_at,restore_ok,details) VALUES ($1,$2,$3,now(),$4,$5)`, [basename(localFile), dest, a, !!rt.ok, JSON.stringify({ bytes: statSync(dest).size, counts: rt.counts, chain: rt.audit_chain_ok })]);
    const files = readdirSync(cfg.path).filter((f) => f.endsWith('.sql.enc')).sort(); for (const f of files.slice(0, Math.max(0, files.length - cfg.keep))) unlinkSync(join(cfg.path, f));
    if (!rt.ok) throw new Error('restore test of off-site copy failed');
    await resolveAlert('offsite_backup_missing'); await resolveAlert('offsite_failed');
    await audit(pool, 'system', 'offsite.verified', { file: basename(localFile) });
    return { status: 'ok', dest, sha256: a };
  } catch (e) {
    await raiseAlert({ kind: 'offsite_failed', severity: 'critical', message: `Off-site backup failed: ${(e as Error).message}`, dedupeKey: 'offsite_failed' });
    return { status: 'failed', reason: (e as Error).message };
  }
}
