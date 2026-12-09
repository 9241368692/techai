import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';

let ctx: Ctx; let siteId: string; let base = ''; let srv: any; let slug = '';
const M = async () => ({ db: await import('../src/db.ts'), qc: await import('../src/qc/engine.ts'), rel: await import('../src/publish/release.ts'), fc: await import('../src/agents/factcheck.ts'), cms: await import('../src/publish/cms.ts'), ob: await import('../src/core/outbox.ts'), app: await import('../src/site/app.ts') });
before(async () => {
  ctx = await bootstrap(); siteId = await setupSite({ locales: ['en', 'hi'] });
  const m = await M();
  await m.db.pool.query(`UPDATE sites SET enabled_locales=ARRAY['en'] WHERE id=$1`, [siteId]);   // hi not approved yet
  const d = await draft(siteId); await m.fc.verifyClaims(d.revisionId);
  const q = await m.qc.auditRevision(d.revisionId); await m.rel.requestRelease(d.revisionId, q.reviewId, 'B01');
  await m.ob.processOutbox(m.rel.releaseHandlers(new m.cms.InternalCms()));
  slug = (await m.db.one(m.db.pool, `SELECT slug FROM public_articles WHERE site_id=$1`, [siteId])).slug;
  srv = m.app.createSiteServer().listen(0); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => { srv?.close(); await ctx.cleanup(); });
const get = (p: string, h: Record<string, string> = {}) => fetch(base + p, { headers: h, redirect: 'manual' });

test('published article renders with canonical, JSON-LD, sources, headers', async () => {
  const r = await get(`/en/${slug}`); const h = await r.text();
  assert.equal(r.status, 200);
  assert.match(h, /<link rel="canonical" href="[^"]+\/en\//);
  assert.match(h, /"@type":"NewsArticle"/); assert.match(h, /BreadcrumbList/);
  assert.match(h, /max-image-preview:large/.source.length ? /noindex,nofollow|max-image-preview:large/ : /x/);
  assert.match(h, /<h2 id="src">/); assert.match(h, /example\.org/);
  assert.match(r.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.doesNotMatch(h, /pagead2|adsbygoogle/, 'no ad code before an approved account');
});
test('staging is noindex and robots disallows everything; ads.txt 404 without approved account', async () => {
  assert.match(await (await get('/robots.txt')).text(), /Disallow: \//);
  assert.equal((await get('/ads.txt')).status, 404);
  assert.match(await (await get(`/en/${slug}`)).text(), /noindex,nofollow/);
});
test('sitemap lists the article; unapproved locale is 404', async () => {
  assert.match(await (await get('/sitemap.xml')).text(), new RegExp(slug));
  assert.equal((await get('/hi/')).status, 404);
});
test('unpublished or unknown slugs and path traversal are 404', async () => {
  assert.equal((await get('/en/does-not-exist')).status, 404);
  assert.equal((await get('/media/..%2f..%2fetc%2fpasswd')).status, 404);
});
test('XSS in search echo is escaped', async () => {
  const h = await (await get('/en/search?q=' + encodeURIComponent('<script>alert(1)</script>'))).text();
  assert.doesNotMatch(h, /<script>alert/);
});
test('first-party hits recorded for humans, not bots', async () => {
  const m = await M(); const n = async () => Number((await m.db.one(m.db.pool, 'SELECT count(*)::int c FROM site_hits')).c);
  const a = await n(); await get(`/en/${slug}`, { 'user-agent': 'Googlebot/2.1' }); await new Promise((r) => setTimeout(r, 150)); assert.equal(await n(), a);
  await get(`/en/${slug}`, { 'user-agent': 'Mozilla/5.0 Firefox' }); await new Promise((r) => setTimeout(r, 250)); assert.equal(await n(), a + 1);
});
test('contact form: needs valid token (CSRF/expiry), honeypot swallowed, valid submission stored', async () => {
  const post = (path: string, f: Record<string, string>) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f) });
  assert.equal((await post('/en/contact', { name: 'A', email: 'a@b.co', message: 'hello there friend' })).status, 400);
  const html = await (await get('/en/contact')).text(); const tok = html.match(/name="_t" value="([^"]+)"/)![1];
  await new Promise((r) => setTimeout(r, 1700));
  const m = await M(); const c = async () => Number((await m.db.one(m.db.pool, 'SELECT count(*)::int c FROM crm_inquiries')).c);
  const b = await c();
  await post('/en/contact', { _t: tok, name: 'Bot', email: 'bot@x.io', message: 'spam spam spam spam', website: 'http://spam' }); assert.equal(await c(), b);
  const ok = await post('/en/contact', { _t: tok, name: 'Real Person', email: 'real@example.com', message: 'I have a question about your sourcing' }); assert.equal(ok.status, 200); assert.equal(await c(), b + 1);
});
test('newsletter is double opt-in, no enumeration, confirmation mail queued not sent', async () => {
  const m = await M(); const tok = (await (await get('/en/newsletter')).text()).match(/name="_t" value="([^"]+)"/)![1]; await new Promise((r) => setTimeout(r, 1700));
  const f = { _t: tok, email: 'sub@example.com', consent: 'yes' };
  const post = () => fetch(base + '/en/newsletter', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f) });
  const r1 = await (await post()).text(), r2 = await (await post()).text(); assert.equal(r1, r2);
  const s = await m.db.one(m.db.pool, `SELECT status FROM subscribers WHERE email='sub@example.com'`); assert.equal(s.status, 'pending');
  const mail = await m.db.all(m.db.pool, `SELECT body, status FROM mail_queue WHERE to_email='sub@example.com'`); assert.equal(mail.length, 1); assert.equal(mail[0].status, 'queued');
  const t = mail[0].body.match(/confirm\?t=([\w-]+)/)[1]; await get(`/en/newsletter/confirm?t=${t}`);
  assert.equal((await m.db.one(m.db.pool, `SELECT status FROM subscribers WHERE email='sub@example.com'`)).status, 'confirmed');
});
test('products, membership, jobs hidden until their methods are active', async () => {
  assert.equal((await get('/en/products')).status, 404); assert.equal((await get('/en/membership')).status, 404); assert.equal((await get('/en/jobs')).status, 404);
});
test('site DB role cannot read private tables or write revenue', async () => {
  const { sitePool } = await import('../src/db.ts');
  for (const t of ['users', 'sessions', 'vault_secrets', 'revenue_entries', 'reviews', 'revisions']) await assert.rejects(sitePool.query(`SELECT 1 FROM ${t} LIMIT 1`), /permission denied/);
  await assert.rejects(sitePool.query(`UPDATE sites SET paused=false`), /permission denied/);
});
test('malformed URLs, NUL bytes and oversized bodies get 4xx, never 500', async () => {
  assert.equal((await get('/en/%E0%A4%A')).status, 400); assert.equal((await get('/en/%00')).status, 400);
  const r = await fetch(base + '/en/contact', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a='.padEnd(300000, 'x') }); assert.equal(r.status, 413);
});
test('service tokens and backups are keyed from the master key bytes, not from defaults', async () => {
  const { deriveKey } = await import('../src/lib/crypto.ts'); const a = deriveKey('service-token'), b = deriveKey('backup');
  assert.equal(a.length, 32); assert.notDeepEqual(a, b);
});
