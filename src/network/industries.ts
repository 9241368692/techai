// Industry registry (51 seed industries + evidence-based dynamic discovery), synonym de-duplication, hubs, opportunity scoring.
import { readFileSync } from 'node:fs';
import { pool, one, all, type Q } from '../db.ts';
import { audit } from '../core/audit.ts';
import { slugify } from '../lib/html.ts';

export const normKey = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .split(' ').filter((w) => !['and', 'the', 'of', 'industry', 'sector', 'services', 'market'].includes(w)).map((w) => w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w).sort().join(' ');
/** Seed synonyms: different words for the same industry resolve to one registry row (no duplicate hubs). */
export const SEED_SYNONYMS: Record<string, string[]> = {
  'ai-and-ml': ['artificial intelligence', 'machine learning', 'ai', 'ml', 'generative ai', 'genai', 'llm'], 'b2b-saas': ['saas', 'software as a service'], 'cloud-computing': ['cloud', 'iaas', 'paas'],
  'cybersecurity': ['cyber security', 'infosec', 'information security'], 'hosting-and-vps': ['web hosting', 'vps', 'hosting'], 'e-commerce': ['ecommerce', 'online retail', 'online shopping'],
  'digital-marketing': ['online marketing', 'seo', 'performance marketing'], 'recruitment-and-hr': ['hiring', 'human resources', 'hr tech', 'jobs', 'careers'], 'renewable-energy': ['clean energy', 'solar', 'wind energy', 'green energy'],
  'personal-finance': ['money management', 'budgeting'], 'investment-and-wealth': ['investing', 'wealth management', 'stock market', 'mutual funds'], 'loans-and-mortgages': ['home loans', 'mortgage', 'personal loans'],
  'tax-and-accounting': ['taxation', 'accounting', 'gst', 'income tax'], 'legal-services': ['law', 'legal'], 'healthcare': ['health care', 'health', 'medical'], 'medical-technology': ['medtech', 'medical devices'],
  'automotive': ['cars', 'auto', 'electric vehicles', 'ev'], 'education': ['edtech', 'online learning', 'e-learning'], 'travel': ['tourism'], 'logistics': ['supply chain', 'shipping', 'freight'],
  'telecommunications': ['telecom', '5g'], 'agriculture': ['agritech', 'farming', 'agtech'], 'consumer-electronics': ['gadgets', 'smartphones'], 'gaming': ['video games', 'esports'], 'real-estate': ['property', 'proptech'],
  'biotechnology': ['biotech', 'life sciences'], 'public-sector': ['government', 'govtech'], 'food-and-beverage': ['food', 'beverages', 'f&b'], 'business-automation': ['automation', 'rpa', 'workflow automation'],
};
const EXPERT = /(financ|bank|loan|mortgage|credit|insur|invest|wealth|tax|account|legal|law|health|medic|dental|pharma|drug|clinic|immigra|visa|biotech|crypto|securit(y|ies) trading)/i;
const RESTRICTED = /(gambl|betting|casino|adult|porn|weapon|firearm|tobacco|vap|cannabis|escort|payday)/i;
export const classifyRisk = (name: string) => RESTRICTED.test(name) ? 'restricted' : EXPERT.test(name) ? 'expert_review' : 'standard';
/** Sensitive class applied to EVERY revision in an expert_review industry unless it is a verified official announcement. */
export const sensitiveClassFor = (industryId: string, name = industryId): 'financial' | 'medical' | 'legal' | null =>
  /(financ|bank|loan|mortgage|credit|insur|invest|wealth|crypto)/i.test(name) ? 'financial' : /(health|medic|dental|pharma|biotech|clinic)/i.test(name) ? 'medical' : /(tax|account|legal|law|immigra|visa)/i.test(name) ? 'legal' : null;

export async function seedIndustries(file = new URL('../../spec/industry_registry.json', import.meta.url)) {
  const items = JSON.parse(readFileSync(file, 'utf8')) as { id: string; name: string; priority: string; risk: string; state: string }[];
  let added = 0;
  for (const it of items) {
    const r = await pool.query(`INSERT INTO industry_registry(id,name,norm_key,risk,priority,state,origin) VALUES ($1,$2,$3,$4,$5,'candidate','seed') ON CONFLICT (id) DO NOTHING`, [it.id, it.name, normKey(it.name), it.risk === 'expert_review' ? 'expert_review' : 'standard', it.priority]);
    added += r.rowCount ?? 0;
    for (const syn of [it.name, ...(SEED_SYNONYMS[it.id] ?? [])]) await pool.query(`INSERT INTO industry_synonyms(term, industry_id) VALUES ($1,$2) ON CONFLICT (term) DO NOTHING`, [normKey(syn), it.id]);
  }
  return { seeded: items.length, added };
}
export async function resolveIndustry(term: string): Promise<string | null> {
  const k = normKey(term); if (!k) return null;
  const s = await one(pool, 'SELECT industry_id FROM industry_synonyms WHERE term=$1', [k]); if (s) return s.industry_id;
  const r = await one(pool, 'SELECT id FROM industry_registry WHERE norm_key=$1', [k]); return r?.id ?? null;
}
/** Evidence-based discovery: a term seen in authorised sources becomes a CANDIDATE; it needs >=2 independent domains before 'exploring'. */
export async function recordIndustryEvidence(term: string, ev: { url: string; title: string; observedAt: Date; kind: string }) {
  const clean = term.trim().slice(0, 60); if (clean.length < 3 || /^\d+$/.test(clean)) return null;
  let id = await resolveIndustry(clean); let created = false;
  if (!id) {
    const base = slugify(clean).slice(0, 50) || 'industry'; id = base; let n = 1;
    while (await one(pool, 'SELECT 1 x FROM industry_registry WHERE id=$1', [id])) id = `${base}-${++n}`;
    const risk = classifyRisk(clean);
    await pool.query(`INSERT INTO industry_registry(id,name,norm_key,risk,priority,state,origin,evidence) VALUES ($1,$2,$3,$4,'unmeasured','candidate','discovered','[]')`, [id, clean.replace(/\b\w/g, (c) => c.toUpperCase()), normKey(clean), risk]);
    await pool.query(`INSERT INTO industry_synonyms(term, industry_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [normKey(clean), id]);
    await audit(pool, 'B02', 'industry.discovered', { id, term: clean, risk }); created = true;
  }
  const row = await one(pool, 'SELECT evidence, state FROM industry_registry WHERE id=$1', [id]);
  const evs = (row.evidence as any[]).filter((e) => e.url !== ev.url).concat([{ url: ev.url, title: ev.title.slice(0, 200), observed_at: ev.observedAt.toISOString(), kind: ev.kind }]).slice(-50);
  const domains = new Set(evs.map((e) => { try { return new URL(e.url).hostname.replace(/^www\./, ''); } catch { return ''; } }).filter(Boolean));
  const next = row.state === 'candidate' && domains.size >= 2 ? 'exploring' : row.state;
  await pool.query('UPDATE industry_registry SET evidence=$2, state=$3 WHERE id=$1', [id, JSON.stringify(evs), next]);
  return { id, created, state: next, independentDomains: domains.size };
}
export async function setIndustryState(id: string, state: string, actor: string) { await pool.query('UPDATE industry_registry SET state=$2 WHERE id=$1', [id, state]); await audit(pool, actor, 'industry.state', { id, state }); }
export async function addSynonym(term: string, industryId: string, actor: string) { await pool.query(`INSERT INTO industry_synonyms(term, industry_id) VALUES ($1,$2) ON CONFLICT (term) DO UPDATE SET industry_id=$2`, [normKey(term), industryId]); await audit(pool, actor, 'industry.synonym', { term, industryId }); }

/** Idempotent hub provisioning inside an existing site (no new domain): starts noindex until it has useful content. */
export async function provisionHub(q: Q, siteId: string, industryId: string, locale = 'en', actor = 'B01') {
  const ind = await one(q, 'SELECT id, name, risk, state FROM industry_registry WHERE id=$1', [industryId]); if (!ind) throw new Error('unknown industry');
  if (ind.risk === 'restricted' || ['rejected', 'paused'].includes(ind.state)) throw new Error(`industry ${industryId} cannot get a hub (${ind.risk}/${ind.state})`);
  const r = await q.query(`INSERT INTO industry_hubs(site_id,industry_id,locale,slug,state,editorial_scope) VALUES ($1,$2,$3,$4,'noindex',$5) ON CONFLICT (site_id,industry_id,locale) DO NOTHING RETURNING slug`,
    [siteId, industryId, locale, slugify(ind.name), ind.risk === 'expert_review' ? 'Factual explainers and verified announcements only. Advice-like content is reviewed by a qualified expert before publication.' : '']);
  if (r.rowCount) await audit(q, actor, 'hub.provisioned', { siteId, industryId, locale });
  return { created: !!r.rowCount };
}
/** Promote hubs that now have enough published, non-demo articles; demote ones that fell below (e.g. after takedowns). Paused hubs untouched. */
export async function refreshHubStates() {
  const hubs = await all(pool, `SELECT h.*, (SELECT count(*)::int FROM articles a WHERE a.site_id=h.site_id AND a.locale=h.locale AND a.industry_id=h.industry_id AND a.published_revision_id IS NOT NULL AND NOT a.demo AND a.state <> 'archived') n FROM industry_hubs h WHERE h.state <> 'paused'`);
  let promoted = 0, demoted = 0;
  for (const h of hubs) {
    const want = h.n >= h.min_articles ? 'indexable' : 'noindex';
    if (want !== h.state) { await pool.query(`UPDATE industry_hubs SET state=$4 WHERE site_id=$1 AND industry_id=$2 AND locale=$3`, [h.site_id, h.industry_id, h.locale, want]); want === 'indexable' ? promoted++ : demoted++; }
  }
  return { promoted, demoted };
}

// ------------------------------------------------ opportunity scoring (V3): missing components stay NULL, never invented
export const WEIGHTS = { revenue: 0.30, demand: 0.25, feasibility: 0.15, affiliate: 0.10, evidence: 0.15, freshness: 0.05 } as const;
export type Components = { [K in keyof typeof WEIGHTS]: number | null };
export function scoreOpportunity(c: Components) {
  const missing = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).filter((k) => c[k] === null || c[k] === undefined);
  if (missing.length === 0) return { score: Math.round(Object.entries(WEIGHTS).reduce((a, [k, w]) => a + w * (c as any)[k], 0) * 10) / 10, queue: 'scored' as const, confidence: 'measured' as const, missing };
  const have = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).filter((k) => !missing.includes(k));
  return { score: null, queue: 'exploratory' as const, confidence: have.length >= 3 ? 'partial' as const : 'exploratory' as const, missing,
    exploratoryRank: have.length ? Math.round(have.reduce((a, k) => a + WEIGHTS[k] * (c[k] as number), 0) / have.reduce((a, k) => a + WEIGHTS[k], 0) * 10) / 10 : null };
}
/** Measured page RPM only from provider data with >=minPageviews in a 28-day window; otherwise null (advertiser CPC is NOT publisher RPM). */
export async function measuredRpm(industryId: string, minPageviews = 1000) {
  const r = await one(pool, `SELECT sum(pageviews)::bigint pv, sum(ad_inr) ad, count(DISTINCT day)::int days FROM industry_metrics WHERE industry_id=$1 AND day > current_date - 28 AND source IN ('adsense','ga4') AND pageviews IS NOT NULL`, [industryId]);
  const pv = Number(r?.pv ?? 0); if (pv < minPageviews || r?.ad === null) return { rpm: null, pageviews: pv, sample: 'insufficient', window_days: 28 };
  return { rpm: Math.round((Number(r.ad) / pv) * 1000 * 100) / 100, pageviews: pv, sample: 'ok', window_days: 28 };
}
