// Blogger (blogspot.com) as the public site. Google hosts the pages for free; this module only talks to the Blogger API v3.
// Auth: the owner's own OAuth client + refresh token (scope https://www.googleapis.com/auth/blogger), read from env/secrets.
// Nothing here spends money: the Blogger API has no per-call charge.
import { pool, one } from '../db.ts';
import type { CmsAdapter, CmsPost } from './cms.ts';

const API = 'https://www.googleapis.com/blogger/v3';
export interface GoogleAuth { clientId: string; clientSecret: string; refreshToken: string; }
export interface BloggerPost { id: string; url?: string; status?: 'LIVE' | 'DRAFT' | 'SCHEDULED' | 'SOFT_TRASHED'; title?: string; }

export class BloggerError extends Error { status: number; constructor(status: number, msg: string) { super(`blogger ${status}: ${msg}`); this.status = status; } }

export class BloggerClient {
  private token: { value: string; exp: number } | null = null;
  private auth: GoogleAuth; private fetchImpl: typeof fetch;
  constructor(auth: GoogleAuth, fetchImpl: typeof fetch = fetch) {
    this.auth = auth; this.fetchImpl = fetchImpl;
    if (!auth.clientId || !auth.clientSecret || !auth.refreshToken) throw new Error('Blogger credentials missing (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / BLOGGER_REFRESH_TOKEN)');
  }
  private async accessToken() {
    if (this.token && this.token.exp > Date.now() + 60_000) return this.token.value;
    const r = await this.fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.auth.clientId, client_secret: this.auth.clientSecret, refresh_token: this.auth.refreshToken, grant_type: 'refresh_token' }) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new BloggerError(r.status, `token refresh failed (${j.error ?? 'unknown'}): check the refresh token and that the OAuth app is "In production"`);
    this.token = { value: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3000) * 1000 };
    return this.token.value;
  }
  async call(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.fetchImpl(API + path, { method, signal: AbortSignal.timeout(30000),
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 204) return null;
    const j: any = await r.json().catch(() => null);
    if (!r.ok) throw new BloggerError(r.status, j?.error?.message ?? r.statusText);
    return j;
  }
  blog(blogId: string) { return this.call('GET', `/blogs/${enc(blogId)}`); }
  insert(blogId: string, p: { title: string; content: string; labels?: string[] }, draft: boolean): Promise<BloggerPost> {
    return this.call('POST', `/blogs/${enc(blogId)}/posts?isDraft=${draft}`, { kind: 'blogger#post', title: p.title, content: p.content, labels: p.labels?.slice(0, 20) });
  }
  /** null when the post no longer exists (owner deleted it). */
  async get(blogId: string, postId: string): Promise<BloggerPost | null> {
    try { return await this.call('GET', `/blogs/${enc(blogId)}/posts/${enc(postId)}?view=ADMIN&fetchBody=false`); }
    catch (e) { if (e instanceof BloggerError && e.status === 404) return null; throw e; }
  }
  publish(blogId: string, postId: string): Promise<BloggerPost> { return this.call('POST', `/blogs/${enc(blogId)}/posts/${enc(postId)}/publish`); }
  revert(blogId: string, postId: string): Promise<BloggerPost> { return this.call('POST', `/blogs/${enc(blogId)}/posts/${enc(postId)}/revert`); }
  update(blogId: string, postId: string, p: { title: string; content: string; labels?: string[] }): Promise<BloggerPost> {
    return this.call('PUT', `/blogs/${enc(blogId)}/posts/${enc(postId)}`, { kind: 'blogger#post', id: postId, title: p.title, content: p.content, labels: p.labels?.slice(0, 20) });
  }
}
const enc = encodeURIComponent;
export const editUrl = (blogId: string, postId: string) => `https://www.blogger.com/blog/post/edit/${blogId}/${postId}`;

/** Post mapping kept in app_state so every publish is idempotent (one Blogger post per release / review / job). */
export async function getMap(key: string): Promise<any | null> { return (await one(pool, 'SELECT value FROM app_state WHERE key=$1', [key]))?.value ?? null; }
export async function setMap(key: string, value: unknown) {
  await pool.query(`INSERT INTO app_state(key,value,updated_by) VALUES ($1,$2,'blogger') ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now(), updated_by='blogger'`, [key, JSON.stringify(value)]);
}
const revisionOf = (idem: string) => idem.split(':')[1] ?? '';

/** CMS adapter for the editorial pipeline (B08). A post the owner already approved as a review draft is adopted, never duplicated. */
export class BloggerCms implements CmsAdapter {
  readonly name = 'blogger';
  private client: BloggerClient; private blogId: string; private labels: (p: CmsPost) => string[];
  constructor(client: BloggerClient, blogId: string, labels: (p: CmsPost) => string[] = () => []) {
    this.client = client; this.blogId = blogId; this.labels = labels;
    if (!/^\d{5,25}$/.test(blogId)) throw new Error('Blogger blog_id missing or invalid in blogger/config.json');
  }
  async publish(p: CmsPost) {
    const found = await this.find(p); if (found) return found;
    const post = await this.client.insert(this.blogId, { title: p.title, content: p.html, labels: this.labels(p) }, false);
    const v = { cmsId: `${this.blogId}/${post.id}`, canonicalUrl: post.url ?? p.canonicalUrl };
    await setMap(`blogger:release:${p.idempotencyKey}`, v);
    return v;
  }
  async find(p: Pick<CmsPost, 'idempotencyKey' | 'slug'>) {
    const m = await getMap(`blogger:release:${p.idempotencyKey}`); if (m?.cmsId) return m;
    const review = await getMap(`blogger:review:${revisionOf(p.idempotencyKey)}`);           // owner published the review draft
    if (review?.postId && review.blogId === this.blogId) {
      let post = await this.client.get(this.blogId, review.postId);
      if (post && post.status !== 'LIVE') post = await this.client.publish(this.blogId, review.postId);
      if (post) { const v = { cmsId: `${this.blogId}/${post.id}`, canonicalUrl: post.url ?? '' }; await setMap(`blogger:release:${p.idempotencyKey}`, v); return v; }
    }
    return null;
  }
  async unpublish(cmsId: string) { const [blogId, postId] = cmsId.split('/'); if (blogId && postId) await this.client.revert(blogId, postId); }
}
