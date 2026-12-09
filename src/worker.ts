// Long-running worker: single leader (advisory lock), schedules, outbox publisher, task runner. Never spends money; defers when free quota is exhausted.
import { pool, all, one } from './db.ts';
import { processOutbox } from './core/outbox.ts';
import { releaseHandlers } from './publish/release.ts';
import { InternalCms, type CmsAdapter } from './publish/cms.ts';
import { nextRunnable, runEditorialTask, trendScan, dailyPlan, type Deps } from './agents/pipeline.ts';
import { checkLinks } from './monetization/workflows.ts';
import { audit } from './core/audit.ts';
import { backup } from './core/backup.ts';
import { FreeOpenAiCompatible, LlmBlocked } from './agents/llm.ts';
import { config } from './config.ts';

export async function tick(deps: Deps, cms: CmsAdapter = new InternalCms()) {
  const out: Record<string, unknown> = {};
  const due = await all(pool, `SELECT name FROM schedules WHERE enabled AND (last_run_at IS NULL OR last_run_at < now() - make_interval(secs => every_seconds))`);
  for (const { name } of due) {
    try {
      const sites = await all(pool, `SELECT id FROM sites WHERE NOT paused`);
      for (const s of sites) {
        if (name === 'trends') { const f = await one(pool, `SELECT value FROM app_state WHERE key=$1`, [`feeds:${s.id}`]); if (f?.value?.length) out[`trends:${s.id}`] = await trendScan(s.id, f.value, deps); }
        if (name === 'editorial_queue') out[`plan:${s.id}`] = await dailyPlan(s.id);
        if (name === 'analytics') await pool.query('SELECT aggregate_first_party((now() AT TIME ZONE \'UTC\')::date - 1)');
        if (name === 'link_audit') out[`links:${s.id}`] = await checkLinks(s.id, deps.fetchOpts);
        if (name === 'content_refresh') await pool.query(`UPDATE tasks SET run_after=now() WHERE false`); // refresh candidates are surfaced on the dashboard (articles older than 180 days)
      }
      await pool.query('UPDATE schedules SET last_run_at=now() WHERE name=$1', [name]);
    } catch (e) { await audit(pool, 'system', 'schedule.failed', { name, error: String((e as Error).message).slice(0, 200) }); }
  }
  for (const { id } of await nextRunnable()) out[`task:${id}`] = await runEditorialTask(id, deps);
  out.outbox = await processOutbox(releaseHandlers(cms));
  return out;
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const lock = await pool.query('SELECT pg_try_advisory_lock(7013002) AS ok'); if (!lock.rows[0].ok) { console.log('another worker is the leader'); process.exit(0); }
  let llm; try { llm = new FreeOpenAiCompatible({ providerKey: 'openrouter-free', baseUrl: 'https://openrouter.ai/api/v1', secretName: 'openrouter_api_key', freeModels: (process.env.PUBOS_FREE_MODELS ?? 'nvidia/nemotron-3.5-super-vl:free').split(','), model: (process.env.PUBOS_FREE_MODELS ?? 'nvidia/nemotron-3.5-super-vl:free').split(',')[0] }); }
  catch (e) { console.error(e instanceof LlmBlocked ? e.message : e); process.exit(1); }
  let lastBackup = 0;
  for (;;) {
    try { const r = await tick({ llm }); if (Object.keys(r).length > 1) console.log(JSON.stringify(r)); if (Date.now() - lastBackup > 864e5) { await backup(config.backupDir); lastBackup = Date.now(); } } catch (e) { console.error('tick failed', (e as Error).message); }
    await new Promise((r) => setTimeout(r, 30000));
  }
}
