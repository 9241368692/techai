// A01: the ONLY way agents read the web. Every fetch must be: to a domain the owner authorised (with dated terms evidence),
// within that domain's politeness interval, through the zero-cost guard, SSRF-safe, size/time capped, and cached.
import { pool, one, type Q } from '../db.ts';
import { safeFetch, type FetchOpts } from '../lib/ssrf.ts';
import { withZeroCost } from '../core/costguard.ts';
import { sha256 } from '../lib/crypto.ts';
import { audit } from '../core/audit.ts';

export const WEB_PROVIDER = 'web_fetch';
export class FetchBlocked extends Error { code: string; retryAfterSec?: number; constructor(code: string, msg = '', retryAfterSec?: number) { super(`${code} ${msg}`.trim()); this.code = code; this.retryAfterSec = retryAfterSec; } }
const TERMS_MAX_AGE_DAYS = 365;

export async function registerSource(q: Q, s: { domain: string; label: string; kind: string; termsUrl: string; approvedBy: string; minIntervalSec?: number; notes?: string }) {
  if (!s.approvedBy.startsWith('owner:')) throw new Error('sources are authorised by the owner');
  const domain = s.domain.toLowerCase().replace(/^www\./, '');
  await q.query(`INSERT INTO source_registry(domain,label,kind,terms_url,terms_checked_at,allowed,min_interval_sec,approved_by,notes) VALUES ($1,$2,$3,$4,now(),true,$5,$6,$7)
    ON CONFLICT (domain) DO UPDATE SET label=$2, kind=$3, terms_url=$4, terms_checked_at=now(), allowed=true, min_interval_sec=$5, approved_by=$6, notes=$7`,
    [domain, s.label, s.kind, s.termsUrl, s.minIntervalSec ?? 10, s.approvedBy, s.notes ?? '']);
  await audit(q, s.approvedBy, 'source.authorised', { domain, terms: s.termsUrl });
}
export async function revokeSource(q: Q, domain: string, actor: string) { await q.query('UPDATE source_registry SET allowed=false WHERE domain=$1', [domain]); await audit(q, actor, 'source.revoked', { domain }); }

async function registryFor(host: string) {
  const h = host.toLowerCase().replace(/^www\./, ''); const parts = h.split('.');
  for (let i = 0; i < parts.length - 1 || (i === 0 && parts.length === 1); i++) { const d = parts.slice(i).join('.'); const r = await one(pool, 'SELECT * FROM source_registry WHERE domain=$1', [d]); if (r) return r; if (parts.length === 1) break; }
  return null;
}
export interface FetchResult { status: number; text: string; finalUrl: string; fromCache: boolean; contentSha256: string; }
export async function authorizedFetch(url: string, ctx: { siteId?: string | null; taskId?: string | null; maxAgeSec?: number; fetchOpts?: FetchOpts } = {}): Promise<FetchResult> {
  let u: URL; try { u = new URL(url); } catch { throw new FetchBlocked('FETCH:invalid_url'); }
  const reg = await registryFor(u.hostname);
  if (!reg || !reg.allowed) throw new FetchBlocked('FETCH:source_not_authorised', u.hostname);
  if (Date.now() - new Date(reg.terms_checked_at).getTime() > TERMS_MAX_AGE_DAYS * 864e5) throw new FetchBlocked('FETCH:terms_review_expired', reg.domain);
  const key = sha256(u.toString()), cached = await one(pool, 'SELECT * FROM fetch_cache WHERE url_hash=$1', [key]);
  if (cached && new Date(cached.expires_at) > new Date() && cached.status === 200) return { status: 200, text: cached.body, finalUrl: cached.url, fromCache: true, contentSha256: cached.content_sha256 };
  // politeness: claim the slot atomically so parallel workers cannot hammer one domain
  const slot = await pool.query(`UPDATE source_registry SET last_fetch_at=now() WHERE domain=$1 AND (last_fetch_at IS NULL OR last_fetch_at <= now() - make_interval(secs => min_interval_sec)) RETURNING domain`, [reg.domain]);
  if (!slot.rowCount) { const wait = Math.max(1, reg.min_interval_sec - Math.floor((Date.now() - new Date(reg.last_fetch_at).getTime()) / 1000)); throw new FetchBlocked('FETCH:rate_limited', reg.domain, wait); }
  const headers: Record<string, string> = {};
  if (cached?.etag) headers['if-none-match'] = cached.etag; if (cached?.last_modified) headers['if-modified-since'] = cached.last_modified;
  const r = await withZeroCost(WEB_PROVIDER, ctx.taskId ?? null, () => safeFetch(u.toString(), { ...(ctx.fetchOpts ?? {}), headers }), { siteId: ctx.siteId ?? null });
  const ttl = Math.max(60, ctx.maxAgeSec ?? 6 * 3600);
  if (r.status === 304 && cached) {
    await pool.query(`UPDATE fetch_cache SET fetched_at=now(), expires_at=now() + make_interval(secs => $2) WHERE url_hash=$1`, [key, ttl]);
    return { status: 200, text: cached.body, finalUrl: cached.url, fromCache: true, contentSha256: cached.content_sha256 };
  }
  const body = r.text.slice(0, 500_000), h = sha256(body);
  await pool.query(`INSERT INTO fetch_cache(url_hash,url,fetched_at,status,etag,last_modified,content_sha256,body,expires_at) VALUES ($1,$2,now(),$3,$4,$5,$6,$7,now() + make_interval(secs => $8))
    ON CONFLICT (url_hash) DO UPDATE SET fetched_at=now(), status=$3, etag=$4, last_modified=$5, content_sha256=$6, body=$7, expires_at=now() + make_interval(secs => $8)`,
    [key, r.finalUrl, r.status, r.headers.get('etag'), r.headers.get('last-modified'), h, body, ttl]);
  return { status: r.status, text: body, finalUrl: r.finalUrl, fromCache: false, contentSha256: h };
}
