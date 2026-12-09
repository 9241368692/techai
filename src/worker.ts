// Long-running worker (single leader via advisory lock). Runs schedules, the ten growth engines, the editorial pipeline, the
// outbox publisher, the mailer, alerts, uptime/resource checks and backups. Never spends money: free quota exhausted => defer.
import { pool, all, one } from './db.ts';
import { processOutbox } from './core/outbox.ts';
import { releaseHandlers } from './publish/release.ts';
import { InternalCms, type CmsAdapter } from './publish/cms.ts';
import { nextRunnable, runEditorialTask, enqueueTopic, type Deps } from './agents/pipeline.ts';
import { checkLinks } from './monetization/workflows.ts';
import { audit } from './core/audit.ts';
import { backup, restoreTest } from './core/backup.ts';
import { shipOffsite } from './core/offsite.ts';
import { llmFromConfig } from './agents/llm.ts';
import { runEngine, planFromOpportunities, type EngineId } from './engines/index.ts';
import { sendPending } from './core/mailer.ts';
import { raiseAlert, notifyAlerts, uptimeCheck, backupFreshness, sampleResources } from './core/alerts.ts';
import { proposePortals } from './network/factory.ts';
import { config } from './config.ts';

/** Engine cadence (seconds). Jobs are re-checked daily (spec); trends every 6 h; reports daily. Resource-aware via runEngine. */
export const ENGINE_EVERY: Record<EngineId, number> = { viral: 6 * 3600, competitor: 7 * 86400, hybrid: 6 * 3600, jobs: 86400, organic: 86400, linkedin: 3600, repurposing: 3600, distribution: 900, retention: 7 * 86400, formats: 7 * 86400 };
async function due(key: string, every: number) {
  const r = await one(pool, `SELECT value FROM app_state WHERE key=$1`, [key]); const last = r?.value?.at ? Date.parse(r.value.at) : 0;
  if (Date.now() - last < every * 1000) return false;
  await pool.query(`INSERT INTO app_state(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [key, JSON.stringify({ at: new Date().toISOString() })]); return true;
}
export async function tick(deps: Deps, cms: CmsAdapter = new InternalCms(), o: { fetchOpts?: Record<string, unknown> } = {}) {
  const out: Record<string, unknown> = {};
  out.resources = await sampleResources().catch((e) => ({ error: (e as Error).message }));
  const sites = await all(pool, `SELECT id, site_kind FROM sites WHERE NOT paused`);
  for (const s of sites) for (const [id, every] of Object.entries(ENGINE_EVERY) as [EngineId, number][]) {
    if (id === 'jobs' && s.site_kind !== 'jobs') continue;
    if (await due(`engine:${id}:${s.id}`, every)) out[`engine:${id}:${s.id.slice(0, 8)}`] = (await runEngine(id, { siteId: s.id, fetchOpts: o.fetchOpts })).status;
  }
  for (const s of sites.filter((x: any) => x.site_kind !== 'jobs')) if (await due(`plan:${s.id}`, 86400)) out[`plan:${s.id.slice(0, 8)}`] = await planFromOpportunities(s.id, (t) => enqueueTopic(s.id, t));
  if (await due('link_audit', 7 * 86400)) for (const s of sites) out[`links:${s.id.slice(0, 8)}`] = await checkLinks(s.id, deps.fetchOpts).catch((e) => ({ error: (e as Error).message }));
  if (await due('analytics', 86400)) await pool.query(`SELECT aggregate_first_party((now() AT TIME ZONE 'UTC')::date - 1)`);
  if (await due('portals', 86400)) out.portals = await proposePortals();
  for (const { id } of await nextRunnable()) out[`task:${id.slice(0, 8)}`] = (await runEditorialTask(id, deps)).status;
  out.outbox = await processOutbox(releaseHandlers(cms));
  out.mail = await sendPending();
  if (await due('uptime', 300)) out.uptime = await uptimeCheck();
  if (await due('backup', 86400)) {
    try { const f = await backup(config.backupDir); const rt: any = await restoreTest(f); if (!rt.ok) await raiseAlert({ kind: 'backup_failed', severity: 'critical', message: 'Nightly backup restore test failed', details: rt, dedupeKey: 'backup_failed' }); out.offsite = await shipOffsite(f); }
    catch (e) { await raiseAlert({ kind: 'backup_failed', severity: 'critical', message: `Nightly backup failed: ${(e as Error).message}`, dedupeKey: 'backup_failed' }); }
  }
  out.backup_health = await backupFreshness();
  out.alerts = await notifyAlerts();
  return out;
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const lock = await pool.query('SELECT pg_try_advisory_lock(7013002) AS ok'); if (!lock.rows[0].ok) { console.log('another worker is the leader'); process.exit(0); }
  for (;;) {
    try { const llm = await llmFromConfig(); const r = await tick({ llm }); console.log(new Date().toISOString(), JSON.stringify(r).slice(0, 2000)); }
    catch (e) { console.error('tick failed', (e as Error).message); await audit(pool, 'system', 'worker.tick_failed', { error: String((e as Error).message).slice(0, 200) }).catch(() => {}); }
    await new Promise((r) => setTimeout(r, 30000));
  }
}
