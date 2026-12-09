// A07: alerts (deduplicated), owner notification by email, uptime checks, backup freshness, resource pressure sampling.
import os from 'node:os';
import { statfsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { pool, one, all } from '../db.ts';
import { audit } from './audit.ts';

export async function raiseAlert(a: { kind: string; severity: 'info' | 'warning' | 'critical'; message: string; details?: unknown; dedupeKey?: string; siteId?: string | null }) {
  const r = await pool.query(`INSERT INTO alerts(kind,severity,site_id,message,details,dedupe_key) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (dedupe_key) WHERE acknowledged_at IS NULL AND dedupe_key IS NOT NULL DO NOTHING RETURNING id`, [a.kind, a.severity, a.siteId ?? null, a.message, JSON.stringify(a.details ?? {}), a.dedupeKey ?? null]);
  return r.rows[0]?.id as string | undefined;
}
export async function resolveAlert(dedupeKey: string, by = 'system') { await pool.query(`UPDATE alerts SET acknowledged_at=now(), acknowledged_by=$2 WHERE dedupe_key=$1 AND acknowledged_at IS NULL`, [dedupeKey, by]); }
export async function ackAlert(id: string, by: string) { await pool.query(`UPDATE alerts SET acknowledged_at=now(), acknowledged_by=$2 WHERE id=$1`, [id, by]); await audit(pool, by, 'alert.acknowledged', { id }); }
/** Warning/critical alerts are emailed to the owner contact once (through the same consented outbox). */
export async function notifyAlerts() {
  const c = await one(pool, `SELECT value FROM app_state WHERE key='owner_contact'`); const to = c?.value?.email;
  const pend = await all(pool, `SELECT * FROM alerts WHERE notified_at IS NULL AND acknowledged_at IS NULL AND severity IN ('warning','critical') ORDER BY created_at LIMIT 20`);
  if (!to) return { notified: 0, reason: 'owner_contact_missing' };
  for (const a of pend) {
    await pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind,idempotency_key) VALUES ($1,$2,$3,$4,'alert',$5) ON CONFLICT (idempotency_key) DO NOTHING`, [a.site_id, to, `[${a.severity.toUpperCase()}] ${a.kind}`, `${a.message}\n\nOpen the dashboard (Alerts) to acknowledge.`, `alert:${a.id}`]);
    await pool.query('UPDATE alerts SET notified_at=now() WHERE id=$1', [a.id]);
  }
  return { notified: pend.length };
}
function probe(url: string, timeoutMs = 8000): Promise<number> {
  return new Promise((res) => { try { const u = new URL(url); const req = (u.protocol === 'https:' ? https : http).get(u, { timeout: timeoutMs }, (r) => { r.resume(); res(r.statusCode ?? 0); }); req.on('timeout', () => { req.destroy(); res(0); }); req.on('error', () => res(0)); } catch { res(0); } });
}
/** Our OWN sites only (not third parties): healthz per site. Two consecutive failures => critical alert; recovery resolves it. */
export async function uptimeCheck(targets?: { siteId: string; url: string }[]) {
  const list = targets ?? (await all(pool, `SELECT id, domain FROM sites WHERE NOT paused AND domain IS NOT NULL AND visibility='active'`)).map((s: any) => ({ siteId: s.id, url: `https://${s.domain}/healthz` }));
  const out: Record<string, number> = {};
  for (const t of list) {
    const code = await probe(t.url); out[t.url] = code;
    const key = `uptime:${t.siteId}`;
    const st = await one(pool, `SELECT value FROM app_state WHERE key=$1`, [key]); const fails = code === 200 ? 0 : (st?.value?.fails ?? 0) + 1;
    await pool.query(`INSERT INTO app_state(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [key, JSON.stringify({ fails, last: code, at: new Date().toISOString() })]);
    if (fails >= 2) await raiseAlert({ kind: 'site_down', severity: 'critical', siteId: t.siteId, message: `${t.url} is not responding (HTTP ${code || 'no response'}, ${fails} checks in a row)`, dedupeKey: key });
    if (code === 200) await resolveAlert(key);
  }
  return out;
}
export async function backupFreshness(maxAgeHours = 36) {
  const last = await one(pool, `SELECT max(created_at) t FROM audit_events WHERE action='backup.created'`);
  const age = last?.t ? (Date.now() - new Date(last.t).getTime()) / 3600e3 : Infinity;
  if (age > maxAgeHours) await raiseAlert({ kind: 'backup_stale', severity: 'critical', message: last?.t ? `Last successful backup is ${Math.round(age)} hours old` : 'No backup has ever completed', dedupeKey: 'backup_stale' });
  else await resolveAlert('backup_stale');
  const off = await one(pool, `SELECT max(verified_at) t FROM offsite_backups WHERE restore_ok`);
  if (!off?.t) await raiseAlert({ kind: 'offsite_backup_missing', severity: 'warning', message: 'No verified off-site backup exists. Production readiness is blocked until one is configured (Setup → Backups).', dedupeKey: 'offsite_backup_missing' });
  else await resolveAlert('offsite_backup_missing');
  return { ageHours: Number.isFinite(age) ? Math.round(age * 10) / 10 : null, offsiteVerifiedAt: off?.t ?? null };
}
/** Measured headroom. Pressure => non-essential engines and model calls stop (cost guard), essential work continues. */
export async function sampleResources(th = { loadPerCpu: 1.5, memFreeMb: 300, diskFreeMb: 2048 }, path = '/') {
  const load1 = os.loadavg()[0], memFree = Math.round(os.freemem() / 1048576); let diskFree = -1;
  try { const s = statfsSync(path); diskFree = Math.round((s.bavail * s.bsize) / 1048576); } catch { /* unsupported */ }
  const pressure = load1 > os.cpus().length * th.loadPerCpu || memFree < th.memFreeMb || (diskFree >= 0 && diskFree < th.diskFreeMb);
  await pool.query(`INSERT INTO resource_samples(at,load1,mem_free_mb,disk_free_mb,pressure) VALUES (now(),$1,$2,$3,$4) ON CONFLICT (at) DO NOTHING`, [load1.toFixed(2), memFree, diskFree, pressure]);
  await pool.query(`DELETE FROM resource_samples WHERE at < now() - interval '7 days'`);
  if (pressure) await raiseAlert({ kind: 'resource_pressure', severity: 'warning', message: `Server under pressure (load ${load1.toFixed(2)}, ${memFree} MB RAM free, ${diskFree} MB disk free). Non-essential engines paused.`, dedupeKey: 'resource_pressure' });
  else await resolveAlert('resource_pressure');
  return { load1, memFree, diskFree, pressure };
}
