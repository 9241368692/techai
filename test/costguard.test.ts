import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, type Ctx } from './helpers.ts';

let ctx: Ctx; const OWNER = 'owner:t';
const M = async () => ({ db: await import('../src/db.ts'), cg: await import('../src/core/costguard.ts'), em: await import('../src/core/emergency.ts') });
before(async () => { ctx = await bootstrap(); const m = await M(); await m.db.pool.query(`UPDATE app_state SET value='{"active": false}' WHERE key='kill_switch'`); });
after(async () => { await ctx.cleanup(); });
const reg = async (p: string, o: Partial<{ quota: number; period: 'minute' | 'day' | 'month'; exp: Date }> = {}) => { const m = await M(); await m.cg.registerZeroCostProvider(m.db.pool, { provider: p, kind: 'model', evidenceUrl: 'https://provider.example/pricing', evidenceNote: 'free tier, billing disabled', expiresAt: o.exp ?? new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: o.quota ?? 100, quotaPeriod: o.period ?? 'day', billingDisabledEvidence: '2026-12-09 owner: no billing account attached', commercialUseOk: true }); };

test('positive estimated cost is ALWAYS denied (cap is INR 0)', async () => {
  const m = await M(); await reg('p1');
  for (const c of [0.01, 1, 100, '5', 1e-9]) await assert.rejects(m.cg.guardCall({ provider: 'p1', estimatedInr: c }), { code: 'COST:positive_cost' });
  assert.ok(await m.cg.guardCall({ provider: 'p1', estimatedInr: 0 }));
});
test('unknown cost fails closed', async () => {
  const m = await M();
  for (const c of [undefined, null, NaN, 'abc', {}, Infinity]) await assert.rejects(m.cg.guardCall({ provider: 'p1', estimatedInr: c }), { code: 'COST:unknown_cost' });
});
test('non-allowlisted provider, expired zero-cost evidence and open circuit are denied; owner approval required for evidence', async () => {
  const m = await M();
  await assert.rejects(m.cg.guardCall({ provider: 'nope', estimatedInr: 0 }), { code: 'COST:provider_not_allowlisted' });
  await reg('old', { exp: new Date(Date.now() + 1500) }); await new Promise((r) => setTimeout(r, 1700));
  await assert.rejects(m.cg.guardCall({ provider: 'old', estimatedInr: 0 }), { code: 'COST:evidence_expired' });
  await assert.rejects(m.cg.registerZeroCostProvider(m.db.pool, { provider: 'x', kind: 'm', evidenceUrl: 'u', evidenceNote: 'n', expiresAt: new Date(Date.now() + 1e6), approvedBy: 'B01', quotaLimit: 1, quotaPeriod: 'day' }), /owner/);
});
test('quota exhaustion queues (never switches to paid); window rolls over', async () => {
  const m = await M(); await reg('q', { quota: 2, period: 'minute' });
  await m.cg.guardCall({ provider: 'q', estimatedInr: 0 }); await m.cg.guardCall({ provider: 'q', estimatedInr: 0 });
  await assert.rejects(m.cg.guardCall({ provider: 'q', estimatedInr: 0 }), (e: any) => e.code === 'COST:quota_exhausted' && e.queue === true);
  await m.db.pool.query(`UPDATE zero_cost_providers SET period_start = now() - interval '2 minutes' WHERE provider='q'`);
  assert.ok(await m.cg.guardCall({ provider: 'q', estimatedInr: 0 }));
});
test('parallel reservations cannot exceed quota (DB-level guarantee)', async () => {
  const m = await M(); await reg('par', { quota: 5 });
  const res = await Promise.allSettled(Array.from({ length: 25 }, () => m.cg.guardCall({ provider: 'par', estimatedInr: 0 })));
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 5);
  assert.equal((await m.db.one(m.db.pool, `SELECT quota_used FROM zero_cost_providers WHERE provider='par'`)).quota_used, 5);
  await assert.rejects(m.db.pool.query(`UPDATE zero_cost_providers SET quota_used=6 WHERE provider='par'`), /check/i);
});
test('budget_month can never hold a non-zero cap, spend or reservation', async () => {
  const m = await M();
  await assert.rejects(m.db.pool.query(`INSERT INTO budget_month(month,cap_inr) VALUES ('2030-01-01', 1)`), /check/i);
  await m.cg.ensureMonth(m.db.pool);
  await assert.rejects(m.db.pool.query(`UPDATE budget_month SET spent=1`), /check/i);
  await assert.rejects(m.db.pool.query(`UPDATE budget_month SET reserved=0.01`), /check/i);
  await assert.rejects(m.db.pool.query(`INSERT INTO cost_ledger(provider,reserved_inr,state) VALUES ('x',1,'reserved')`), /check/i);
});
test('an actual overrun is recorded, opens the circuit and flags paid work as paused; failures open the breaker', async () => {
  const m = await M(); await reg('over');
  const { ledgerId } = await m.cg.guardCall({ provider: 'over', estimatedInr: 0 });
  await m.cg.settleCall(ledgerId, { actualInr: 3.5, ok: true });
  await assert.rejects(m.cg.guardCall({ provider: 'over', estimatedInr: 0 }), { code: 'COST:circuit_open' });
  assert.equal((await m.db.one(m.db.pool, `SELECT value->>'paid_work_paused' p FROM app_state WHERE key='feature_flag'`)).p, 'true');
  await reg('flaky');
  for (let i = 0; i < 5; i++) { const g = await m.cg.guardCall({ provider: 'flaky', estimatedInr: 0 }); await m.cg.settleCall(g.ledgerId, { ok: false }); }
  await assert.rejects(m.cg.guardCall({ provider: 'flaky', estimatedInr: 0 }), { code: 'COST:circuit_open' });
});
test('kill switch denies every call; denials are logged; existing costs are tracked separately and never counted against the cap', async () => {
  const m = await M(); await reg('ks');
  await m.em.setKillSwitch(true, OWNER, 'drill');
  await assert.rejects(m.cg.guardCall({ provider: 'ks', estimatedInr: 0 }), { code: 'COST:kill_switch' });
  await m.em.setKillSwitch(false, OWNER, 'resume');
  await m.db.pool.query(`INSERT INTO existing_costs(item,monthly_inr,allocated_pct) VALUES ('VPS (existing)', 1500, 10)`);
  const snap = await m.cg.budgetSnapshot();
  assert.equal(snap.cap_inr, '0.00'); assert.equal(snap.spent, '0.00'); assert.equal(snap.existing_costs_separate[0].item, 'VPS (existing)'); assert.ok(snap.denied_last_30d >= 10);
  const rel = await m.cg.guardCall({ provider: 'ks', estimatedInr: 0 }); await m.cg.releaseCall(rel.ledgerId);
});
test('withZeroCost never falls back to another provider', async () => {
  const m = await M(); await reg('only', { quota: 1 });
  await m.cg.withZeroCost('only', null, async () => 1);
  await assert.rejects(m.cg.withZeroCost('only', null, async () => 2), { code: 'COST:quota_exhausted' });
});

test('V5: billable providers need billing-disabled evidence; per-site fair share; resource pressure stops non-essential calls', async () => {
  const m = await M();
  await m.cg.registerZeroCostProvider(m.db.pool, { provider: 'nobill', kind: 'model', evidenceUrl: 'https://p.example/pricing', evidenceNote: 'free tier', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 10, quotaPeriod: 'day' });
  await assert.rejects(m.cg.guardCall({ provider: 'nobill', estimatedInr: 0 }), /billing_not_verified/);
  await m.cg.registerZeroCostProvider(m.db.pool, { provider: 'fair', kind: 'other', evidenceUrl: 'https://p.example/free', evidenceNote: 'free', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 10, quotaPeriod: 'day', perSiteShare: 0.3 });
  const { one, pool } = m.db; const a = (await one(pool, `INSERT INTO sites(slug,name) VALUES ('fa','A') RETURNING id`)).id, b = (await one(pool, `INSERT INTO sites(slug,name) VALUES ('fb','B') RETURNING id`)).id;
  for (let i = 0; i < 3; i++) await m.cg.guardCall({ provider: 'fair', estimatedInr: 0, siteId: a });
  await assert.rejects(m.cg.guardCall({ provider: 'fair', estimatedInr: 0, siteId: a }), /site_fair_share_exhausted/);
  await m.cg.guardCall({ provider: 'fair', estimatedInr: 0, siteId: b });          // the other site still gets its share
  await pool.query(`INSERT INTO resource_samples(at, load1, mem_free_mb, disk_free_mb, pressure) VALUES (now(), 9, 50, 100, true)`);
  await assert.rejects(m.cg.guardCall({ provider: 'fair', estimatedInr: 0, siteId: b }), /resource_pressure/);
  await m.cg.guardCall({ provider: 'fair', estimatedInr: 0, siteId: b, essential: true });   // essential work (e.g. takedown) continues
  await pool.query(`DELETE FROM resource_samples`);
});
