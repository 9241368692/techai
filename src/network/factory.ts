// Website factory: tenants on the SAME engine, isolated by site_id. New sites start PRIVATE (owner preview token only, noindex)
// and can only go public after readiness checks pass AND the owner activates them. No domain is bought: a factory site uses a
// sub-host of an owner-authorised base hostname (e.g. <slug>.techaihub.duckdns.org via a wildcard record) or stays a hub.
import { pool, one, all } from '../db.ts';
import { sha256, token } from '../lib/crypto.ts';
import { audit } from '../core/audit.ts';
import { siteCardPng } from '../agents/creative.ts';
import { provisionHub } from './industries.ts';
import { ensureActivationRows } from '../monetization/service.ts';

export async function factoryBaseHost(): Promise<string | null> { const r = await one(pool, `SELECT value FROM app_state WHERE key='factory_base_host'`); return r?.value?.host ?? null; }
export async function setFactoryBaseHost(host: string, actor: string) {
  if (!actor.startsWith('owner:')) throw new Error('owner only'); if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) throw new Error('invalid host');
  await pool.query(`INSERT INTO app_state(key,value) VALUES ('factory_base_host',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify({ host: host.toLowerCase() })]);
  await audit(pool, actor, 'factory.base_host', { host });
}
export interface NewSite { slug: string; name: string; template?: 'magazine' | 'jobs' | 'industry'; tagline?: string; industries?: string[]; locales?: string[]; primary?: string; }
export async function createSite(n: NewSite, actor: string) {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(n.slug)) throw new Error('invalid slug');
  if (/karmyug/i.test(n.slug + n.name)) throw new Error('publishing brands are independent: corporate brand names are not allowed');
  const base = await factoryBaseHost(); const domain = base ? `${n.slug}.${base}` : null;
  const preview = token(18);
  const card = siteCardPng(n.name, n.tagline ?? '', n.slug);
  const s = await one(pool, `INSERT INTO sites(slug,name,domain,visibility,template,site_kind,branding,preview_token_hash,paused,created_by,enabled_locales)
    VALUES ($1,$2,$3,'private',$4,$5,$6,$7,false,$8,$9) ON CONFLICT (slug) DO NOTHING RETURNING id`,
    [n.slug, n.name, domain, n.template ?? 'industry', n.template === 'jobs' ? 'jobs' : 'blog', JSON.stringify({ tagline: n.tagline ?? '', primary: n.primary ?? null, share_image: card }), sha256(preview), actor, n.locales ?? ['en']]);
  if (!s) { const ex = await one(pool, 'SELECT id FROM sites WHERE slug=$1', [n.slug]); return { siteId: ex.id as string, created: false, previewToken: null, domain }; }
  await ensureActivationRows(s.id);
  for (const ind of n.industries ?? []) await provisionHub(pool, s.id, ind, (n.locales ?? ['en'])[0], actor);
  await audit(pool, actor, 'site.created', { slug: n.slug, domain, template: n.template ?? 'industry', visibility: 'private' }, s.id);
  return { siteId: s.id as string, created: true, previewToken: preview, domain };   // token is shown ONCE to the owner; only its hash is stored
}
export async function rotatePreview(siteId: string, actor: string) { const t = token(18); await pool.query('UPDATE sites SET preview_token_hash=$2 WHERE id=$1', [siteId, sha256(t)]); await audit(pool, actor, 'site.preview_rotated', {}, siteId); return t; }
/** Readiness checks before a private site may be public. Every item is a fact read from the database, not a checkbox. */
export async function checkActivation(siteId: string, minArticles = 10) {
  const s = await one(pool, 'SELECT * FROM sites WHERE id=$1', [siteId]);
  const pub = await one(pool, `SELECT count(*)::int n FROM articles WHERE site_id=$1 AND published_revision_id IS NOT NULL AND NOT demo AND state <> 'archived'`, [siteId]);
  const demo = await one(pool, `SELECT count(*)::int n FROM articles WHERE site_id=$1 AND published_revision_id IS NOT NULL AND demo`, [siteId]);
  const crit = await one(pool, `SELECT count(*)::int n FROM alerts WHERE (site_id=$1 OR site_id IS NULL) AND severity='critical' AND acknowledged_at IS NULL`, [siteId]);
  const pi = s.publisher_identity ?? {};
  const items = [
    { id: 'publisher_identity', ok: !!(pi.legal_name && pi.address && pi.contact_email), detail: 'legal name, address and contact email recorded' },
    { id: 'grievance_contact', ok: s.site_kind !== 'jobs' || !!(pi.grievance_officer && pi.grievance_email), detail: 'jobs sites host third-party listings: grievance officer name + email' },
    { id: 'substantial_content', ok: pub.n >= minArticles, detail: `${pub.n}/${minArticles} published real articles` },
    { id: 'no_demo_content', ok: demo.n === 0, detail: `${demo.n} demo article(s) published` },
    { id: 'no_open_critical_alerts', ok: crit.n === 0, detail: `${crit.n} open critical alert(s)` },
    { id: 'hostname', ok: !!s.domain, detail: s.domain ?? 'no authorised hostname (set factory base host)' },
  ];
  const passed = items.every((i) => i.ok);
  await pool.query(`UPDATE sites SET activation_checks=$2 WHERE id=$1`, [siteId, JSON.stringify({ passed, items, checked_at: new Date().toISOString(), approved_by: s.activation_checks?.approved_by ?? null })]);
  return { passed, items };
}
export async function activateSite(siteId: string, actor: string) {
  if (!actor.startsWith('owner:')) throw new Error('owner only');
  const c = await checkActivation(siteId); if (!c.passed) throw new Error(`SITE:activation_checks_not_passed ${c.items.filter((i) => !i.ok).map((i) => i.id).join(',')}`);
  await pool.query(`UPDATE sites SET activation_checks = activation_checks || jsonb_build_object('approved_by', $2::text), visibility='active' WHERE id=$1`, [siteId, actor]);
  await audit(pool, actor, 'site.activated', {}, siteId); return c;
}
/** B01: propose (never publish) an industry portal once a hub has proven content and demand; the portal is created PRIVATE. */
export async function proposePortals(minPublished = 15) {
  const base = await factoryBaseHost(); if (!base) return { proposed: 0, reason: 'no_factory_base_host' };
  const rows = await all(pool, `SELECT h.industry_id, i.name, count(a.*)::int n FROM industry_hubs h JOIN industry_registry i ON i.id=h.industry_id
    JOIN articles a ON a.industry_id=h.industry_id AND a.site_id=h.site_id AND a.published_revision_id IS NOT NULL AND NOT a.demo
    WHERE h.state='indexable' AND i.risk <> 'restricted' GROUP BY 1,2 HAVING count(a.*) >= $1`, [minPublished]);
  let proposed = 0;
  for (const r of rows) { const slug = r.industry_id.slice(0, 40); if (await one(pool, 'SELECT 1 x FROM sites WHERE slug=$1', [slug])) continue; await createSite({ slug, name: `${r.name} Desk`, template: 'industry', industries: [r.industry_id], tagline: `Sourced explainers on ${r.name.toLowerCase()}.` }, 'B01'); proposed++; }
  return { proposed };
}
/** Caddy on-demand TLS asks this before issuing a certificate: only hosts of real, non-paused sites get one. */
export async function tlsAllowed(host: string) { return !!(await one(pool, `SELECT 1 x FROM sites WHERE domain=$1 AND NOT paused`, [host.toLowerCase()])); }
