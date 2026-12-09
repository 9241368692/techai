import { safeFetch, assertPublicUrl, type FetchOpts } from '../lib/ssrf.ts';

export interface CmsPost { idempotencyKey: string; slug: string; locale: string; title: string; html: string; canonicalUrl: string; }
export interface CmsAdapter {
  readonly name: string;
  publish(p: CmsPost): Promise<{ cmsId: string; canonicalUrl: string }>;
  /** Used to reconcile ambiguous responses (timeouts) BEFORE any retry. */
  find(p: Pick<CmsPost, 'idempotencyKey' | 'slug'>): Promise<{ cmsId: string; canonicalUrl: string } | null>;
  unpublish(cmsId: string): Promise<void>;
}
/** Built-in CMS: the independent public site reads published revisions straight from the database views. */
export class InternalCms implements CmsAdapter {
  readonly name = 'internal';
  private seen = new Map<string, { cmsId: string; canonicalUrl: string }>();
  async publish(p: CmsPost) { const v = { cmsId: `internal:${p.idempotencyKey.slice(0, 24)}`, canonicalUrl: p.canonicalUrl }; this.seen.set(p.idempotencyKey, v); return v; }
  async find(p: { idempotencyKey: string }) { return this.seen.get(p.idempotencyKey) ?? null; }
  async unpublish() { /* public view hides withdrawn/archived articles automatically */ }
}
/** Optional WordPress REST adapter. Credentials come from the vault; without them construction fails (integration = blocked). */
export class WordPressCms implements CmsAdapter {
  readonly name = 'wordpress';
  private base: string; private user: string; private appPassword: string; private fetchOpts: FetchOpts;
  constructor(base: string, user: string, appPassword: string, fetchOpts: FetchOpts = {}) {
    if (!base || !user || !appPassword) throw new Error('WordPress credentials missing: adapter blocked');
    this.base = base; this.user = user; this.appPassword = appPassword; this.fetchOpts = fetchOpts;
  }
  private auth() { return 'Basic ' + Buffer.from(`${this.user}:${this.appPassword}`).toString('base64'); }
  private async call(method: string, path: string, body?: unknown) {
    const u = await assertPublicUrl(this.base.replace(/\/$/, '') + path, this.fetchOpts);
    const r = await fetch(u, { method, redirect: 'manual', signal: AbortSignal.timeout(this.fetchOpts.timeoutMs ?? 8000), headers: { authorization: this.auth(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) as any };
  }
  async publish(p: CmsPost) {
    const found = await this.find(p); if (found) return found;      // idempotent: never create a second post
    const r = await this.call('POST', '/wp-json/wp/v2/posts', { title: p.title, content: p.html, slug: p.slug, status: 'publish', meta: { pubos_idempotency_key: p.idempotencyKey } });
    if (r.status >= 300) throw new Error(`wordpress ${r.status}`);
    return { cmsId: String(r.json.id), canonicalUrl: r.json.link ?? p.canonicalUrl };
  }
  async find(p: { slug: string }) {
    const r = await this.call('GET', `/wp-json/wp/v2/posts?slug=${encodeURIComponent(p.slug)}&status=any`);
    const hit = Array.isArray(r.json) ? r.json[0] : null;
    return hit ? { cmsId: String(hit.id), canonicalUrl: hit.link as string } : null;
  }
  async unpublish(cmsId: string) { const r = await this.call('POST', `/wp-json/wp/v2/posts/${cmsId}`, { status: 'draft' }); if (r.status >= 300) throw new Error(`wordpress ${r.status}`); }
}
void safeFetch;
