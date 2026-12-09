// Centralised outbound cost guard (FREE_STACK.md). Every external call that could cost money goes through guardCall().
// Rules: provider allowlist, unexpired zero-cost evidence, quota counters, fail-closed on unknown cost,
// no paid fallback, circuit breaker, audit trail. Positive cost is ALWAYS denied (cap = INR 0).
import { type Q, one, tx, pool } from '../db.ts';
import { audit } from './audit.ts';
import { killSwitch } from './emergency.ts';

export type CostCode = 'COST:positive_cost' | 'COST:unknown_cost' | 'COST:provider_not_allowlisted' | 'COST:evidence_expired' | 'COST:circuit_open' | 'COST:kill_switch' | 'COST:quota_exhausted' | 'COST:invalid_units' | 'COST:billing_not_verified' | 'COST:site_fair_share_exhausted' | 'COST:resource_pressure';
export class CostDenied extends Error {
  code: CostCode; queue: boolean;
  constructor(code: CostCode, detail = '') { super(`${code} ${detail}`.trim()); this.code = code; this.queue = code === 'COST:quota_exhausted'; }
}
const PERIOD_SQL: Record<string, string> = { minute: `date_trunc('minute', now())`, day: `date_trunc('day', now())`, month: `date_trunc('month', now())` };

export const istMonth = (d = new Date()) => { const t = new Date(d.getTime() + 5.5 * 3600e3); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-01`; };
export async function ensureMonth(q: Q, d = new Date()) {
  await q.query('INSERT INTO budget_month(month) VALUES ($1) ON CONFLICT DO NOTHING', [istMonth(d)]);
  return istMonth(d);
}
/** Providers whose misuse can bill money (model/API/email/social) additionally need owner-stated billing-disabled evidence and commercial-use terms. */
export const BILLABLE_KINDS = ['model', 'api', 'email', 'social'];
export async function registerZeroCostProvider(q: Q, p: { provider: string; kind: string; evidenceUrl: string; evidenceNote: string; expiresAt: Date; approvedBy: string; quotaLimit: number; quotaPeriod: 'minute' | 'day' | 'month'; perSiteShare?: number; billingDisabledEvidence?: string; commercialUseOk?: boolean }) {
  if (!p.approvedBy.startsWith('owner:')) throw new Error('zero-cost evidence must be approved by the owner');
  if (!/^https:\/\//.test(p.evidenceUrl) && !p.evidenceUrl.startsWith('internal:')) throw new Error('evidence URL must be the provider\'s https terms/pricing page');
  await q.query(`INSERT INTO zero_cost_providers(provider,kind,evidence_url,evidence_note,evidence_verified_at,evidence_expires_at,approved_by,quota_limit,quota_period)
    VALUES ($1,$2,$3,$4,now(),$5,$6,$7,$8)
    ON CONFLICT (provider) DO UPDATE SET evidence_url=$3, evidence_note=$4, evidence_verified_at=now(), evidence_expires_at=$5, approved_by=$6, quota_limit=$7, quota_period=$8, circuit_open=false, failures=0`,
    [p.provider, p.kind, p.evidenceUrl, p.evidenceNote, p.expiresAt, p.approvedBy, p.quotaLimit, p.quotaPeriod]);
  await q.query('UPDATE zero_cost_providers SET per_site_share=$2, billing_disabled_evidence=$3, commercial_use_ok=$4 WHERE provider=$1', [p.provider, p.perSiteShare ?? 1, p.billingDisabledEvidence ?? null, p.commercialUseOk ?? false]);
  await audit(q, p.approvedBy, 'costguard.provider_registered', { provider: p.provider, quota: `${p.quotaLimit}/${p.quotaPeriod}`, evidence: p.evidenceUrl });
}

export interface GuardRequest { provider: string; units?: number; estimatedInr: unknown; taskId?: string | null; actor?: string; siteId?: string | null; essential?: boolean; }
/** Reserve one zero-cost call. Throws CostDenied (and logs a 'denied' ledger row) otherwise. */
export async function guardCall(r: GuardRequest): Promise<{ ledgerId: string }> {
  const units = r.units ?? 1;
  const deny = async (code: CostCode, detail = '') => {
    await pool.query(`INSERT INTO cost_ledger(provider, units, reserved_inr, state, deny_reason, task_id) VALUES ($1,$2,0,'denied',$3,$4)`, [r.provider, Math.max(1, Math.trunc(units) || 1), `${code} ${detail}`.trim(), r.taskId ?? null]);
    await audit(pool, r.actor ?? 'system', 'costguard.denied', { provider: r.provider, code, detail });
    throw new CostDenied(code, detail);
  };
  if (!Number.isInteger(units) || units < 1) return deny('COST:invalid_units');
  const est = typeof r.estimatedInr === 'string' ? Number(r.estimatedInr) : r.estimatedInr;
  if (est === null || est === undefined || typeof est !== 'number' || Number.isNaN(est) || !Number.isFinite(est)) return deny('COST:unknown_cost');
  if (est !== 0) return deny('COST:positive_cost', `estimate=${est}`);
  if ((await killSwitch()).active) return deny('COST:kill_switch');
  if (!r.essential) { const rp = await one(pool, `SELECT pressure FROM resource_samples ORDER BY at DESC LIMIT 1`).catch(() => null); if (rp?.pressure) return deny('COST:resource_pressure', 'non-essential work stops while the server is under pressure'); }

  const out = await tx(async (c): Promise<{ ledgerId: string } | { code: CostCode; detail?: string }> => {
    const p = await one(c, 'SELECT * FROM zero_cost_providers WHERE provider=$1 FOR UPDATE', [r.provider]);
    if (!p) return { code: 'COST:provider_not_allowlisted' };
    if (new Date(p.evidence_expires_at) <= new Date()) return { code: 'COST:evidence_expired' };
    if (p.circuit_open) return { code: 'COST:circuit_open' };
    if (BILLABLE_KINDS.includes(p.kind) && (!p.billing_disabled_evidence || !p.commercial_use_ok)) return { code: 'COST:billing_not_verified', detail: 'owner must record billing-disabled evidence and commercial-use terms' };
    // roll the quota window if it has elapsed
    await c.query(`UPDATE zero_cost_providers SET quota_used = 0, period_start = ${PERIOD_SQL[p.quota_period]} WHERE provider=$1 AND period_start < ${PERIOD_SQL[p.quota_period]}`, [r.provider]);
    if (r.siteId && Number(p.per_site_share) < 1) {        // fairness: one site may not starve the others
      const fresh = await one(c, 'SELECT period_start FROM zero_cost_providers WHERE provider=$1', [r.provider]);
      const used = await one(c, `SELECT coalesce(sum(units),0)::int n FROM cost_ledger WHERE provider=$1 AND site_id=$2 AND state IN ('reserved','settled') AND created_at >= $3`, [r.provider, r.siteId, fresh.period_start]);
      if (used.n + units > Math.max(1, Math.floor(p.quota_limit * Number(p.per_site_share)))) return { code: 'COST:site_fair_share_exhausted', detail: 'queued until the window resets' };
    }
    const up = await c.query('UPDATE zero_cost_providers SET quota_used = quota_used + $2 WHERE provider=$1 AND quota_used + $2 <= quota_limit RETURNING quota_used', [r.provider, units]);
    if (!up.rowCount) return { code: 'COST:quota_exhausted', detail: 'queue the task; never switch to a paid service' };
    const month = await ensureMonth(c);
    const row = await one(c, `INSERT INTO cost_ledger(month, task_id, provider, units, reserved_inr, state, site_id) VALUES ($1,$2,$3,$4,0,'reserved',$5) RETURNING id`, [month, r.taskId ?? null, r.provider, units, r.siteId ?? null]);
    return { ledgerId: row.id as string };
  });
  if ('code' in out) return deny(out.code, out.detail ?? '');
  return out;
}
/** Settle after the call. actualInr > 0 is an overrun: it is recorded, the provider circuit opens and paid work pauses. */
export async function settleCall(ledgerId: string, o: { actualInr?: number; ok: boolean; providerRef?: string }) {
  const actual = o.actualInr ?? 0;
  await tx(async (c) => {
    const l = await one(c, `UPDATE cost_ledger SET state='settled', actual_inr=$2, provider_ref=coalesce($3, provider_ref) WHERE id=$1 AND state='reserved' RETURNING provider`, [ledgerId, actual, o.providerRef ?? null]);
    if (!l) return;
    if (actual > 0) {
      await c.query('UPDATE zero_cost_providers SET circuit_open=true WHERE provider=$1', [l.provider]);
      await c.query(`UPDATE app_state SET value = value || '{"paid_work_paused": true}'::jsonb WHERE key='feature_flag'`);
      await audit(c, 'system', 'costguard.overrun', { provider: l.provider, actual_inr: actual, ledger: ledgerId });
    } else if (!o.ok) {
      const f = await one(c, 'UPDATE zero_cost_providers SET failures = failures + 1 WHERE provider=$1 RETURNING failures', [l.provider]);
      if (f.failures >= 5) { await c.query('UPDATE zero_cost_providers SET circuit_open=true WHERE provider=$1', [l.provider]); await audit(c, 'system', 'costguard.circuit_open', { provider: l.provider }); }
    } else await c.query('UPDATE zero_cost_providers SET failures = 0 WHERE provider=$1', [l.provider]);
  });
}
export async function releaseCall(ledgerId: string) {
  await tx(async (c) => {
    const l = await one(c, `UPDATE cost_ledger SET state='released' WHERE id=$1 AND state='reserved' RETURNING provider, units`, [ledgerId]);
    if (l) await c.query('UPDATE zero_cost_providers SET quota_used = greatest(0, quota_used - $2) WHERE provider=$1', [l.provider, l.units]);
  });
}
/** Wrapper: guard → run → settle. Never falls back to another (paid) provider. */
export async function withZeroCost<T>(provider: string, taskId: string | null, fn: () => Promise<T>, o: { siteId?: string | null; essential?: boolean } = {}): Promise<T> {
  const { ledgerId } = await guardCall({ provider, estimatedInr: 0, taskId, siteId: o.siteId ?? null, essential: o.essential });
  try { const v = await fn(); await settleCall(ledgerId, { ok: true }); return v; }
  catch (e) { await settleCall(ledgerId, { ok: false }); throw e; }
}
export async function budgetSnapshot(q: Q = pool) {
  const m = istMonth();
  const b = await one(q, 'SELECT * FROM budget_month WHERE month=$1', [m]);
  const prov = (await q.query('SELECT provider, kind, quota_limit, quota_used, quota_period, evidence_expires_at, circuit_open FROM zero_cost_providers ORDER BY provider')).rows;
  const denied = await one(q, `SELECT count(*)::int AS n FROM cost_ledger WHERE state='denied' AND created_at > now() - interval '30 days'`);
  const ex = (await q.query('SELECT item, monthly_inr, allocated_pct FROM existing_costs ORDER BY item')).rows;
  return { month: m, cap_inr: b?.cap_inr ?? '0.00', spent: b?.spent ?? '0.00', reserved: b?.reserved ?? '0.00', providers: prov, denied_last_30d: denied.n, existing_costs_separate: ex };
}
