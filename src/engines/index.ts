// V4/V5 growth engines: logical capabilities (not extra daemons) run by the worker. Every run is recorded with its evidence,
// fails closed on missing permission/evidence/quota, and is skipped when the engine is disabled/paused or the server is under pressure.
import { readFileSync } from 'node:fs';
import { pool, one, all } from '../db.ts';
import { audit } from '../core/audit.ts';
import { CostDenied } from '../core/costguard.ts';
import { FetchBlocked } from '../agents/fetcher.ts';
import { killSwitch } from '../core/emergency.ts';
import { viral, competitor } from './signals.ts';
import { jobsEngine } from './jobs.ts';
import { linkedin, distribution, repurposing } from './distribution.ts';
import { organic, retention, hybrid, formats } from './insight.ts';

export type EngineId = 'viral' | 'jobs' | 'linkedin' | 'distribution' | 'organic' | 'competitor' | 'retention' | 'repurposing' | 'hybrid' | 'formats';
export interface EngineCtx { siteId: string; fetchOpts?: Record<string, unknown>; now?: Date; }
export type EngineFn = (ctx: EngineCtx) => Promise<Record<string, unknown>>;
export const ENGINES: Record<EngineId, EngineFn> = { viral, jobs: jobsEngine, linkedin, distribution, organic, competitor, retention, repurposing, hybrid, formats };
const ESSENTIAL = new Set<EngineId>(['jobs', 'organic']);          // keep verified data fresh and sites healthy even under pressure

export async function seedEngines(file = new URL('../../spec/engine_registry.json', import.meta.url)) {
  const list = JSON.parse(readFileSync(file, 'utf8')) as { id: string; owner: string; procedure: string; output: string }[];
  for (const e of list) await pool.query(`INSERT INTO engines(id,owner_agent,procedure,output,enabled,essential) VALUES ($1,$2,$3,$4,false,$5) ON CONFLICT (id) DO UPDATE SET owner_agent=$2, procedure=$3, output=$4`, [e.id, e.owner, e.procedure, e.output, ESSENTIAL.has(e.id as EngineId)]);
  return list.length;
}
export async function setEngine(id: EngineId, patch: { enabled?: boolean; paused?: boolean }, actor: string) {
  await pool.query('UPDATE engines SET enabled=coalesce($2,enabled), paused=coalesce($3,paused) WHERE id=$1', [id, patch.enabled ?? null, patch.paused ?? null]);
  await audit(pool, actor, 'engine.updated', { id, ...patch });
}
export async function runEngine(id: EngineId, ctx: EngineCtx): Promise<{ status: string; output: Record<string, unknown>; runId: string }> {
  const e = await one(pool, 'SELECT * FROM engines WHERE id=$1', [id]);
  const rec = async (status: string, output: Record<string, unknown>, error: string | null = null) => {
    const r = await one(pool, `INSERT INTO engine_runs(engine_id,site_id,status,output,error,finished_at) VALUES ($1,$2,$3,$4,$5,now()) RETURNING id`, [id, ctx.siteId, status, JSON.stringify(output), error]);
    await pool.query('UPDATE engines SET last_run_at=now(), last_status=$2 WHERE id=$1', [id, status]); return { status, output, runId: r.id as string };
  };
  if (!e) return rec('blocked', { reason: 'engine not registered' });
  if (!e.enabled) return rec('skipped', { reason: 'engine disabled (owner enables it in the dashboard)' });
  if (e.paused) return rec('skipped', { reason: 'engine paused' });
  if ((await killSwitch()).active && !['organic', 'retention', 'formats'].includes(id)) return rec('skipped', { reason: 'global kill switch active' });
  const site = await one(pool, 'SELECT paused FROM sites WHERE id=$1', [ctx.siteId]); if (!site) return rec('blocked', { reason: 'unknown site' });
  if (site.paused && id !== 'organic') return rec('skipped', { reason: 'site paused' });
  if (!e.essential) { const rp = await one(pool, 'SELECT pressure FROM resource_samples ORDER BY at DESC LIMIT 1'); if (rp?.pressure) return rec('skipped', { reason: 'resource pressure: non-essential engine stopped' }); }
  try { const out = await ENGINES[id as EngineId](ctx); return rec(out.blocked === true ? 'blocked' : 'ok', out); }
  catch (err) {
    if (err instanceof CostDenied || err instanceof FetchBlocked) return rec('blocked', { reason: (err as Error).message }, (err as Error).message);
    return rec('failed', {}, String((err as Error).message).slice(0, 300));
  }
}
export async function engineStatus() {
  return all(pool, `SELECT e.id, e.owner_agent, e.enabled, e.paused, e.essential, e.last_run_at, e.last_status,
    (SELECT count(*)::int FROM engine_runs r WHERE r.engine_id=e.id AND r.started_at > now() - interval '7 days') runs_7d,
    (SELECT count(*)::int FROM engine_runs r WHERE r.engine_id=e.id AND r.status='failed' AND r.started_at > now() - interval '7 days') failed_7d,
    (SELECT output FROM engine_runs r WHERE r.engine_id=e.id ORDER BY started_at DESC LIMIT 1) last_output FROM engines e ORDER BY e.id`);
}
/** B01 planner: pick next topics within the site's weekly capacity — ~80% best scored, ~20% exploratory — each with >=2 independent authorised sources. */
export async function planFromOpportunities(siteId: string, enqueue: (t: { topic: string; locale: string; category: string; sourceUrls: string[]; industryId: string | null; angle?: string }) => Promise<string | undefined>) {
  const s = await one(pool, 'SELECT weekly_capacity, site_kind FROM sites WHERE id=$1', [siteId]); if (!s || s.site_kind === 'jobs') return { planned: 0, reason: 'not a blog site' };
  const used = (await one(pool, `SELECT count(*)::int n FROM tasks WHERE site_id=$1 AND kind='editorial' AND created_at > now() - interval '7 days'`, [siteId])).n;
  const room = Math.max(0, s.weekly_capacity - used); if (!room) return { planned: 0, reason: `weekly capacity ${s.weekly_capacity} reached` };
  const pick = async (queue: string, n: number) => n <= 0 ? [] : all(pool, `SELECT * FROM industry_opportunities WHERE site_id=$1 AND queue=$2 AND state='open' AND (expires_at IS NULL OR expires_at > now()) ORDER BY ${queue === 'scored' ? 'score DESC' : "(evidence->>'exploratory_rank')::numeric DESC NULLS LAST, created_at DESC"} LIMIT $3`, [siteId, queue, n]);
  // ~20% of capacity is reserved for exploration; if there is not enough measured (scored) work, exploration fills the remaining room
  const reserve = Math.max(room > 1 ? 1 : 0, Math.round(room * 0.2)); const scored = await pick('scored', room - reserve);
  const chosen = [...scored, ...await pick('exploratory', room - scored.length)];
  let planned = 0; const skipped: string[] = [];
  for (const o of chosen) {
    // sources: same industry, fresh, ranked by word overlap with the topic; one per independent domain
    const words = new Set<string>(o.topic_key.split(' ').filter((w: string) => w.length > 3));
    const cand = await all(pool, `SELECT source_url, topic_key FROM growth_signals WHERE site_id=$1 AND industry_id=$2 AND (expires_at IS NULL OR expires_at > now())`, [siteId, o.industry_id]);
    const seenHost = new Set<string>(); const srcs: { source_url: string }[] = [];
    for (const c of cand.map((c: any) => ({ ...c, overlap: c.topic_key.split(' ').filter((w: string) => words.has(w)).length })).sort((a: any, b: any) => b.overlap - a.overlap)) {
      const h = new URL(c.source_url).hostname; if (seenHost.has(h)) continue; if (c.overlap < 1 && srcs.length === 0) continue; seenHost.add(h); srcs.push(c); if (srcs.length >= 4) break;
    }
    if (srcs.length < 2) { skipped.push(`${o.topic}: fewer than 2 independent sources`); await pool.query(`UPDATE industry_opportunities SET state='rejected' WHERE id=$1`, [o.id]); continue; }
    const id = await enqueue({ topic: o.topic, locale: o.locale, category: 'technology', sourceUrls: srcs.map((x: any) => x.source_url), industryId: o.industry_id, angle: `What a reader in ${o.industry_id.replace(/-/g, ' ')} needs to know` });
    await pool.query(`UPDATE industry_opportunities SET state='queued' WHERE id=$1`, [o.id]); if (id) planned++;
  }
  return { planned, capacity: s.weekly_capacity, used_this_week: used, skipped };
}
