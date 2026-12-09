import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, type Ctx } from './helpers.ts';

let ctx: Ctx; const OWNER = 'owner:t';
const M = async () => ({ db: await import('../src/db.ts'), cg: await import('../src/core/costguard.ts'), em: await import('../src/core/emergency.ts') });
before(async () => { ctx = await bootstrap(); const m = await M(); await m.db.pool.query(`UPDATE app_state SET value='{"active": false}' WHERE key='kill_switch'`); });
after(async () => { await ctx.cleanup(); });
const reg = async (p: string, o: Partial<{ quota: number; period: 'minute' | 'day' | 'month'; exp: Date }> = {}) => { const m = await M(); await m.cg.registerZeroCostProvider(m.db.pool, { provider: p, kind: 'model', evidenceUrl: 'https://provider.example/pricing', evidenceNote: 'free tier, billing disabled', expiresAt: o.exp ?? new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: o.quota ?? 100, quotaPeriod: o.period ?? 'day' }); };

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
