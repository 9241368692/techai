import { pool, one, all, tx, gateCode, type Q } from '../db.ts';
import { audit } from '../core/audit.ts';

export class MonetizationError extends Error { code: string; constructor(code: string) { super(code); this.code = code; } }
export const isOwner = (a: string) => a.startsWith('owner:');
const wrap = async <T>(fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (e) { const c = gateCode(e); if (c) throw new MonetizationError(c); throw e; } };

export async function ensureActivationRows(siteId: string, q: Q = pool) {
  await q.query(`INSERT INTO monetization_activation(site_id, method_id) SELECT $1, id FROM monetization_methods ON CONFLICT DO NOTHING`, [siteId]);
}
export async function listMethods(siteId: string) {
  await ensureActivationRows(siteId);
  return all(pool, `SELECT m.*, a.state, a.terms_url, a.terms_version, a.terms_date, a.evidence, a.fee_disclosure, a.fee_acknowledged_by, a.credentials_ref IS NOT NULL AS has_credentials, a.approved_by, a.approved_at, a.updated_at
    FROM monetization_methods m JOIN monetization_activation a ON a.method_id=m.id AND a.site_id=$1 ORDER BY m.id`, [siteId]);
}
export interface Patch { termsUrl?: string; termsVersion?: string; termsDate?: string; evidence?: Record<string, unknown>; feeDisclosure?: string; feeAcknowledgedBy?: string; credentialsRef?: string; }
/** Move a method through disabled → evaluating → eligible → approved → active (paused/rejected). The DB trigger enforces every gate. */
export async function transition(siteId: string, methodId: string, to: string, actor: string, patch: Patch = {}, note = '') {
  await ensureActivationRows(siteId);
  const m = await one(pool, 'SELECT * FROM monetization_methods WHERE id=$1', [methodId]);
  if (!m) throw new MonetizationError('ACT:unknown_method');
  if (['approved', 'active'].includes(to) && !isOwner(actor)) throw new MonetizationError('ACT:owner_approval_missing');
  if (!isOwner(actor)) {
    const ag = await one(pool, 'SELECT * FROM agents WHERE agent_id=$1 AND enabled AND NOT suspended', [actor]);
    if (!ag || !ag.monetization_methods.includes(methodId)) throw new MonetizationError('ACT:agent_not_owner_of_method');
    if (to === 'rejected' || to === 'paused') { /* agents may pause/reject their own methods */ }
  }
  return wrap(() => tx(async (c) => {
    const cur = await one(c, 'SELECT * FROM monetization_activation WHERE site_id=$1 AND method_id=$2 FOR UPDATE', [siteId, methodId]);
    const ev = patch.evidence ? { ...(cur.evidence ?? {}), ...patch.evidence } : cur.evidence;
    await c.query(`UPDATE monetization_activation SET state=$3, terms_url=coalesce($4,terms_url), terms_version=coalesce($5,terms_version), terms_date=coalesce($6::date,terms_date),
      evidence=$7, fee_disclosure=coalesce($8,fee_disclosure), fee_acknowledged_by=coalesce($9,fee_acknowledged_by), credentials_ref=coalesce($10,credentials_ref),
      approved_by=CASE WHEN $3 IN ('approved','active') AND $11 THEN $2 ELSE approved_by END, approved_at=CASE WHEN $3 IN ('approved','active') AND $11 THEN coalesce(approved_at, now()) ELSE approved_at END
      WHERE site_id=$1 AND method_id=$12`,
      [siteId, actor, to, patch.termsUrl ?? null, patch.termsVersion ?? null, patch.termsDate ?? null, JSON.stringify(ev ?? {}), patch.feeDisclosure ?? null, patch.feeAcknowledgedBy ?? null, patch.credentialsRef ?? null, isOwner(actor), methodId]);
    await c.query('INSERT INTO activation_history(site_id, method_id, from_state, to_state, actor, note) VALUES ($1,$2,$3,$4,$5,$6)', [siteId, methodId, cur.state, to, actor, note]);
    await audit(c, actor, 'monetization.transition', { method: methodId, from: cur.state, to }, siteId);
    return { method: methodId, from: cur.state, to };
  }));
}
/** Readiness facts for eligibility evidence (real counts from the database; nothing assumed). */
export async function readiness(siteId: string) {
  const pub = await one(pool, `SELECT count(*)::int n, count(DISTINCT locale)::int locales, min(published_at) first_at FROM public_articles WHERE site_id=$1 AND NOT demo`, [siteId]);
  const demo = await one(pool, `SELECT count(*)::int n FROM public_articles WHERE site_id=$1 AND demo`, [siteId]);
  const pv = await one(pool, `SELECT coalesce(sum(pageviews),0)::bigint n FROM daily_metrics WHERE site_id=$1 AND source='first_party' AND NOT is_demo AND day > current_date - 30`, [siteId]);
  const site = await one(pool, 'SELECT domain, paused, publisher_identity FROM sites WHERE id=$1', [siteId]);
  return { published_real_articles: pub.n, published_demo_articles: demo.n, locales: pub.locales, first_published_at: pub.first_at, pageviews_30d_first_party: Number(pv.n), has_domain: !!site.domain, site_paused: site.paused, publisher_identity_recorded: Object.keys(site.publisher_identity ?? {}).length > 0,
    legal_pages: ['about', 'contact', 'editorial-standards', 'corrections', 'privacy', 'cookies', 'terms', 'affiliate-disclosure'], note: 'No fixed article count is required; approval by any ad network is not guaranteed.' };
}

// ---------------------------------------------------------------- revenue ledger
export interface RevenueRow { external_key: string; earned_on: string; currency: string; gross: string; fees?: string; refunds?: string; withholding?: string; fx_inr?: string; fx_source?: string; status: string; article_slug?: string; locale?: string; paid_on?: string; }
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let cur: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) { const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (ch === '"') q = false; else f += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { cur.push(f); f = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; cur.push(f); f = ''; if (cur.some((x) => x.trim() !== '')) rows.push(cur); cur = []; } else f += ch; }
  if (f !== '' || cur.length) { cur.push(f); if (cur.some((x) => x.trim() !== '')) rows.push(cur); }
  const [h, ...rest] = rows; if (!h) return [];
  return rest.map((r) => Object.fromEntries(h.map((k, i) => [k.trim(), (r[i] ?? '').trim()])));
}
export async function importRevenue(siteId: string, methodId: string, provider: string, rows: RevenueRow[], actor: string, demo = false) {
  const res = { inserted: 0, updated: 0, duplicates: 0, ignored_stale_estimate: 0, rejected: [] as { key: string; reason: string }[] };
  if (!isOwner(actor)) { const ag = await one(pool, 'SELECT permissions FROM agents WHERE agent_id=$1 AND enabled AND NOT suspended', [actor]); if (!ag?.permissions.includes('revenue.import')) throw new MonetizationError('REV:not_permitted'); }
  for (const r of rows) {
    try {
      await tx(async (c) => {
        const gross = Number(r.gross); if (!Number.isFinite(gross)) throw new Error('bad gross');
        if (!['estimated', 'final', 'paid', 'void'].includes(r.status)) throw new Error('bad status');
        const cur = (r.currency ?? 'INR').toUpperCase(), fx = r.fx_inr ? r.fx_inr : cur === 'INR' ? '1' : '';
        if (!fx) throw new Error('fx_inr with fx_source evidence required for non-INR');
        const art = r.article_slug ? await one(c, 'SELECT id FROM articles WHERE site_id=$1 AND slug=$2 AND locale=coalesce($3,locale) LIMIT 1', [siteId, r.article_slug, r.locale ?? null]) : null;
        const ex = await one(c, 'SELECT * FROM revenue_entries WHERE site_id=$1 AND provider=$2 AND external_key=$3 FOR UPDATE', [siteId, provider, r.external_key]);
        if (!ex) {
          await c.query(`INSERT INTO revenue_entries(site_id,method_id,provider,external_key,article_id,locale,currency,gross,fees,refunds,withholding,fx_inr,fx_source,status,earned_on,paid_on,is_demo)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`, [siteId, methodId, provider, r.external_key, art?.id ?? null, r.locale ?? null, cur, r.gross, r.fees ?? '0', r.refunds ?? '0', r.withholding ?? '0', fx, r.fx_source ?? null, r.status, r.earned_on, r.paid_on ?? null, demo]);
          res.inserted++; return;
        }
        const rank: Record<string, number> = { estimated: 1, final: 2, paid: 3, void: 4 };
        if (rank[r.status] < rank[ex.status]) { res.ignored_stale_estimate++; return; }
        const same = ex.status === r.status && Number(ex.gross) === gross && Number(ex.fees) === Number(r.fees ?? 0) && Number(ex.refunds) === Number(r.refunds ?? 0);
        if (same) { res.duplicates++; return; }
        await c.query('UPDATE revenue_entries SET gross=$2, fees=$3, refunds=$4, withholding=$5, status=$6, paid_on=$7, fx_inr=$8, fx_source=coalesce($9,fx_source) WHERE id=$1', [ex.id, r.gross, r.fees ?? ex.fees, r.refunds ?? ex.refunds, r.withholding ?? ex.withholding, r.status, r.paid_on ?? ex.paid_on, fx, r.fx_source ?? null]);
        res.updated++;
      });
    } catch (e) { res.rejected.push({ key: r.external_key, reason: gateCode(e) ?? String((e as Error).message).slice(0, 120) }); }
  }
  await audit(pool, actor, 'revenue.import', { provider, method: methodId, ...res, rejected: res.rejected.length }, siteId);
  return res;
}
export async function recordRefund(siteId: string, entryId: string, amount: string, actor: string) {
  if (!(Number(amount) > 0)) throw new Error('refund must be positive');
  const r = await one(pool, `UPDATE revenue_entries SET refunds = refunds + $3 WHERE id=$1 AND site_id=$2 AND status <> 'void' RETURNING id, gross, refunds`, [entryId, siteId, amount]);
  if (!r) throw new Error('entry not found'); if (Number(r.refunds) > Number(r.gross)) throw new Error('refunds exceed gross');
  await audit(pool, actor, 'revenue.refund', { entry: entryId, amount }, siteId); return r;
}
/** Reconcile a provider payout against FINAL (not yet paid) entries in the period; mark them paid only when amounts agree. */
export async function reconcilePayout(siteId: string, p: { provider: string; periodStart: string; periodEnd: string; currency: string; received: string; paidOn: string; reference: string }, actor: string) {
  return tx(async (c) => {
    const exp = await one(c, `SELECT coalesce(sum(gross - fees - refunds - withholding),0) AS net, count(*)::int n FROM revenue_entries WHERE site_id=$1 AND provider=$2 AND currency=$3 AND status='final' AND earned_on BETWEEN $4 AND $5`, [siteId, p.provider, p.currency, p.periodStart, p.periodEnd]);
    const diff = Number(p.received) - Number(exp.net), ok = Math.abs(diff) < 0.01 && exp.n > 0;
    const row = await one(c, `INSERT INTO payouts(site_id,provider,period_start,period_end,currency,received,paid_on,reference,expected_net,difference,reconciled) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [siteId, p.provider, p.periodStart, p.periodEnd, p.currency, p.received, p.paidOn, p.reference, exp.net, diff.toFixed(4), ok]);
    if (ok) await c.query(`UPDATE revenue_entries SET status='paid', paid_on=$6 WHERE site_id=$1 AND provider=$2 AND currency=$3 AND status='final' AND earned_on BETWEEN $4 AND $5`, [siteId, p.provider, p.currency, p.periodStart, p.periodEnd, p.paidOn]);
    await audit(c, actor, ok ? 'payout.reconciled' : 'payout.mismatch', { payout: row.id, expected: exp.net, received: p.received, diff }, siteId);
    return { id: row.id as string, reconciled: ok, expected_net: exp.net as string, difference: diff.toFixed(4) };
  });
}
export interface Filters { from?: string; to?: string; methodId?: string; provider?: string; locale?: string; demo?: boolean; }
export async function revenueSummary(siteId: string, f: Filters = {}) {
  const args: unknown[] = [siteId, f.from ?? '1970-01-01', f.to ?? '2999-12-31', f.demo ?? false]; let extra = '';
  if (f.methodId) { args.push(f.methodId); extra += ` AND method_id=$${args.length}`; }
  if (f.provider) { args.push(f.provider); extra += ` AND provider=$${args.length}`; }
  if (f.locale) { args.push(f.locale); extra += ` AND locale=$${args.length}`; }
  const base = `FROM revenue_entries WHERE site_id=$1 AND earned_on BETWEEN $2 AND $3 AND is_demo=$4 AND status <> 'void'${extra}`;
  const tot = await one(pool, `SELECT coalesce(sum(gross_inr),0) gross, coalesce(sum(gross_inr - (fees+refunds+withholding)*fx_inr),0) net, coalesce(sum(fees*fx_inr),0) fees, coalesce(sum(refunds*fx_inr),0) refunds, coalesce(sum(withholding*fx_inr),0) withholding, count(*)::int entries ${base}`, args);
  const byStatus = await all(pool, `SELECT status, coalesce(sum(net_inr),0) net_inr, count(*)::int n ${base} GROUP BY status ORDER BY status`, args);
  const byMethod = await all(pool, `SELECT method_id, coalesce(sum(net_inr),0) net_inr, coalesce(sum(gross_inr),0) gross_inr, count(*)::int n ${base} GROUP BY method_id ORDER BY method_id`, args);
  const byDay = await all(pool, `SELECT earned_on::text AS day, coalesce(sum(net_inr),0) AS net_inr ${base} GROUP BY 1 ORDER BY 1`, args);
  const topArticles = await all(pool, `SELECT a.slug, a.locale, coalesce(sum(r.net_inr),0) net_inr FROM revenue_entries r JOIN articles a ON a.id=r.article_id WHERE r.site_id=$1 AND r.earned_on BETWEEN $2 AND $3 AND r.is_demo=$4 AND r.status<>'void' GROUP BY 1,2 ORDER BY 3 DESC LIMIT 10`, args.slice(0, 4));
  // Ad RPM = ad revenue / matching pageviews * 1000. Prefer AdSense pageviews; first-party is labelled as a proxy; no data => null.
  const ad = await one(pool, `SELECT coalesce(sum(r.net_inr),0) v FROM revenue_entries r JOIN monetization_methods m ON m.id=r.method_id WHERE r.site_id=$1 AND r.earned_on BETWEEN $2 AND $3 AND r.is_demo=$4 AND r.status<>'void' AND m.family='ad'`, args.slice(0, 4));
  const pvSrc = async (src: string) => (await one(pool, `SELECT sum(pageviews) pv FROM daily_metrics WHERE site_id=$1 AND day BETWEEN $2 AND $3 AND is_demo=$4 AND source=$5 AND pageviews IS NOT NULL`, [...args.slice(0, 4), src])).pv;
  let rpm: { value: string | null; basis: string; pageviews: number | null } = { value: null, basis: 'unavailable', pageviews: null };
  for (const [src, basis] of [['adsense', 'AdSense pageviews (official)'], ['first_party', 'first-party pageviews (proxy, not official AdSense RPM)'], ['ga4', 'GA4 pageviews (proxy)']] as const) {
    const pv = await pvSrc(src); if (pv && Number(pv) > 0) { rpm = { value: ((Number(ad.v) / Number(pv)) * 1000).toFixed(2), basis, pageviews: Number(pv) }; break; }
  }
  const alloc = await all(pool, `SELECT item, monthly_inr, allocated_pct, round(monthly_inr*allocated_pct/100,2) AS allocated_inr FROM existing_costs ORDER BY item`);
  const allocated = alloc.reduce((a: number, r: any) => a + Number(r.allocated_inr), 0);
  return { filters: f, currency: 'INR', ...tot, by_status: byStatus, by_method: byMethod, by_day: byDay, top_articles: topArticles, ad_rpm: rpm,
    incremental_cost_inr: '0.00', net_before_tax_incremental: tot.net, allocated_existing_costs: { items: alloc, monthly_allocated_inr: allocated.toFixed(2) }, net_before_tax_fully_allocated: (Number(tot.net) - allocated).toFixed(2) };
}
export async function exportCsv(siteId: string, f: Filters = {}) {
  const rows = await all(pool, `SELECT earned_on::text, method_id, provider, external_key, currency, gross, fees, refunds, withholding, fx_inr, status, paid_on::text, net_inr FROM revenue_entries WHERE site_id=$1 AND earned_on BETWEEN $2 AND $3 AND is_demo=$4 ORDER BY earned_on, external_key`, [siteId, f.from ?? '1970-01-01', f.to ?? '2999-12-31', f.demo ?? false]);
  const head = ['earned_on', 'method_id', 'provider', 'external_key', 'currency', 'gross', 'fees', 'refunds', 'withholding', 'fx_inr', 'status', 'paid_on', 'net_inr'];
  const cell = (v: unknown) => { const s = String(v ?? ''); return /^[=+\-@]/.test(s) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };   // CSV-injection safe
  return [head.join(','), ...rows.map((r: any) => head.map((h) => cell(r[h])).join(','))].join('\n');
}
