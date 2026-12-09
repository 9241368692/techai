import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';

let ctx: Ctx;
before(async () => { ctx = await bootstrap(); });
after(async () => { await ctx.cleanup(); });
const M = async () => ({ db: await import('../src/db.ts'), b: await import('../src/publish/blogger.ts'), run: await import('../src/blogger/run.ts'), rel: await import('../src/publish/release.ts'),
  qc: await import('../src/qc/engine.ts'), fc: await import('../src/agents/factcheck.ts'), em: await import('../src/core/emergency.ts') });

/** In-memory Blogger API + Google token endpoint. */
function fakeBlogger() {
  const posts = new Map<string, any>(); let n = 1000; const calls: string[] = [];
  const f = async (url: string | URL, init: any = {}) => {
    const u = new URL(String(url)); const m = init.method ?? 'GET'; calls.push(`${m} ${u.pathname}${u.search}`);
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
    if (u.hostname === 'oauth2.googleapis.com') return String(init.body).includes('refresh_token=good') ? json(200, { access_token: 'at', expires_in: 3600 }) : json(400, { error: 'invalid_grant' });
    if (init.headers?.authorization !== 'Bearer at') return json(401, { error: { message: 'unauthorised' } });
    const p = u.pathname.replace('/blogger/v3', '').split('/').filter(Boolean);   // blogs, id, posts, pid, action
    if (p.length === 2) return json(200, { id: p[1], url: `https://t${p[1]}.blogspot.com/` });
    if (p.length === 3 && m === 'POST') { const id = String(n++); const b = JSON.parse(init.body); const post = { id, title: b.title, content: b.content, labels: b.labels, status: u.searchParams.get('isDraft') === 'true' ? 'DRAFT' : 'LIVE', url: `https://t.blogspot.com/2026/12/${id}.html` }; posts.set(id, post); return json(200, post); }
    const post = posts.get(p[3]); if (!post) return json(404, { error: { message: 'Not Found' } });
    if (p[4] === 'publish') { post.status = 'LIVE'; return json(200, post); }
    if (p[4] === 'revert') { post.status = 'DRAFT'; return json(200, post); }
    return json(200, post);
  };
  return { posts, calls, fetch: f as unknown as typeof fetch };
}
const auth = { clientId: 'c', clientSecret: 's', refreshToken: 'good' };

async function reviewable(siteId: string, title: string) {
  const m = await M(); const d = await draft(siteId, { title, sensitive: 'financial' });
  await m.fc.verifyClaims(d.revisionId); const q = await m.qc.auditRevision(d.revisionId);
  assert.equal(q.decision, 'approve', JSON.stringify(q.hardBlocks));
  await m.db.pool.query(`UPDATE articles SET state='review' WHERE current_revision_id=$1`, [d.revisionId]);
  return d.revisionId as string;
}

test('client: bad refresh token gives a clear error; missing credentials refuse construction', async () => {
  const m = await M(); const fb = fakeBlogger();
  assert.throws(() => new m.b.BloggerClient({ clientId: '', clientSecret: '', refreshToken: '' }), /credentials missing/);
  const bad = new m.b.BloggerClient({ ...auth, refreshToken: 'nope' }, fb.fetch);
  await assert.rejects(bad.blog('123456789'), /token refresh failed/);
  assert.throws(() => new m.b.BloggerCms(bad, 'not-a-number'), /blog_id/);
});

test('BloggerCms: publish is idempotent (one post per release, even after a retry)', async () => {
  const m = await M(); const fb = fakeBlogger(); const c = new m.b.BloggerClient(auth, fb.fetch); const cms = new m.b.BloggerCms(c, '123456789', () => ['TechAI']);
  const post = { idempotencyKey: 'rel:11111111-1111-1111-1111-111111111111:h', slug: 's', locale: 'en', title: 'T', html: '<p>x</p>', canonicalUrl: 'https://x' };
  const a = await cms.publish(post); const b = await cms.publish(post);
  assert.deepEqual(a, b); assert.equal(fb.posts.size, 1); assert.equal([...fb.posts.values()][0].status, 'LIVE'); assert.deepEqual([...fb.posts.values()][0].labels, ['TechAI']);
  await cms.unpublish(a.cmsId); assert.equal([...fb.posts.values()][0].status, 'DRAFT');
});

test('owner review via Blogger: draft created once; owner Publish = approve + release adopts the same post', async () => {
  const m = await M(); const siteId = await setupSite(); const fb = fakeBlogger(); const c = new m.b.BloggerClient(auth, fb.fetch);
  const rev = await reviewable(siteId, 'Understanding Mutual Fund Fees In Plain Language');
  const needs: any[] = [], log: string[] = [];
  await m.run.reviewDrafts(c, '123456789', siteId, needs, log);
  assert.equal(fb.posts.size, 1); const [post] = [...fb.posts.values()]; assert.equal(post.status, 'DRAFT');
  assert.ok(needs.some((x) => x.kind === 'review' && x.link?.includes(post.id)));
  await m.run.reviewDrafts(c, '123456789', siteId, [], []); assert.equal(fb.posts.size, 1, 'no duplicate draft on the next run');
  post.status = 'LIVE';                                                             // owner pressed Publish in Blogger
  const log2: string[] = []; await m.run.reviewDrafts(c, '123456789', siteId, [], log2);
  assert.match(log2.join(), /approved by owner/);
  const { processOutbox } = await import('../src/core/outbox.ts');
  const out = await processOutbox(m.rel.releaseHandlers(new m.b.BloggerCms(c, '123456789')));
  assert.equal(out.processed, 1); assert.equal(fb.posts.size, 1, 'release adopted the owner-published post');
  const r = await m.db.one(m.db.pool, `SELECT status, canonical_url FROM releases WHERE revision_id=$1`, [rev]);
  assert.equal(r.status, 'published'); assert.equal(r.canonical_url, post.url);
});

test('owner review via Blogger: deleting the draft rejects; expert industries are never drafted', async () => {
  const m = await M(); const siteId = await setupSite(); const fb = fakeBlogger(); const c = new m.b.BloggerClient(auth, fb.fetch);
  const rev = await reviewable(siteId, 'What Index Fund Expense Ratios Really Mean For Savers');
  await m.run.reviewDrafts(c, '123456789', siteId, [], []); fb.posts.clear();       // owner deleted it
  const log: string[] = []; await m.run.reviewDrafts(c, '123456789', siteId, [], log); assert.match(log.join(), /rejected by owner/);
  assert.equal((await m.db.one(m.db.pool, `SELECT a.state FROM articles a WHERE a.current_revision_id=$1`, [rev])).state, 'blocked');
  await (await import('../src/network/industries.ts')).seedIndustries();
  const ind = await m.db.one(m.db.pool, `SELECT id FROM industry_registry WHERE risk='expert_review' LIMIT 1`);
  const rev2 = await reviewable(siteId, 'How Health Insurance Waiting Periods Usually Work');
  await m.db.pool.query(`UPDATE articles SET industry_id=$2 WHERE current_revision_id=$1`, [rev2, ind.id]);
  const needs: any[] = []; await m.run.reviewDrafts(c, '123456789', siteId, needs, []);
  assert.equal(fb.posts.size, 0); assert.ok(needs.some((x) => x.kind === 'blocked' && /expert/.test(x.text)));
});

test('jobs via Blogger: verified job -> draft; owner Publish -> listing published; closed job -> back to draft', async () => {
  const m = await M(); const fb = fakeBlogger(); const c = new m.b.BloggerClient(auth, fb.fetch); const { pool, one } = m.db;
  const jobs = (await one(pool, `INSERT INTO sites(slug,name,paused,site_kind) VALUES ('wfh-b','WFH',false,'jobs') RETURNING id`)).id;
  const id = (await one(pool, `INSERT INTO job_submissions(site_id,employer_name,employer_domain,contact_email,title,location,apply_url,description,remote,valid_through) VALUES ($1,'Acme Data','acme.example','hr@acme.example','Remote Annotator','India — remote','https://acme.example/careers/a','Label <b>text</b> data. No fees.',true,current_date + 10) RETURNING id`, [jobs])).id;
  await pool.query(`UPDATE job_submissions SET status='verified', verified_by='B07', verification='{"employer_domain_checked":true,"listing_confirmed_at_source":true,"no_applicant_fee":true,"apply_url_matches_domain":true}' WHERE id=$1`, [id]);
  await m.run.jobDrafts(c, '987654321', jobs, [], []);
  const [p] = [...fb.posts.values()]; assert.equal(p.status, 'DRAFT'); assert.match(p.content, /&lt;b&gt;text/); assert.match(p.content, /never pay/);
  p.status = 'LIVE'; await m.run.jobDrafts(c, '987654321', jobs, [], []);
  const j = await one(pool, `SELECT status, published_by FROM job_submissions WHERE id=$1`, [id]); assert.equal(j.status, 'published'); assert.equal(j.published_by, 'owner:blogger');
  await pool.query(`UPDATE job_submissions SET valid_through=current_date - 1 WHERE id=$1`, [id]);
  await m.run.jobDrafts(c, '987654321', jobs, [], []); assert.equal(p.status, 'DRAFT');
});

test('config sync: kill switch + sites follow the flag; sources need a dated terms review; incomplete setup is reported', async () => {
  const m = await M(); const { pool, one } = m.db;
  const cfg: any = { publishing_enabled: false, publisher: { legal_name: 'Karmyug AI', contact_email: 'a@b.in' },
    techai: { blog_id: '123456789', weekly_capacity: 2, feeds: [{ url: 'https://news.example.org/rss' }] }, jobs: { blog_id: '', feeds: [] },
    sources: [{ domain: 'news.example.org', terms_url: 'https://news.example.org/terms', terms_reviewed_on: '2026-12-01' }, { domain: 'other.example', terms_url: 'https://other.example/t', terms_reviewed_on: null }],
    llm: { provider: 'gemini', models: ['gemini-2.5-flash'], terms_url: 'https://ai.google.dev/gemini-api/terms', reviewed_on: '2026-12-01', quota_per_day: 50, billing_disabled_evidence: 'No billing account on the AI Studio project', commercial_use_ok: true } };
  let needs: any[] = []; const ids = await m.run.syncConfig(cfg, { GEMINI_API_KEY: 'k1' } as any, needs);
  assert.equal((await m.em.killSwitch()).active, true); assert.ok(needs.some((n) => /publishing_enabled is false/.test(n.text)));
  assert.ok(needs.some((n) => /other\.example/.test(n.text))); assert.ok(needs.some((n) => /Jobs blog_id/.test(n.text)));
  const src = await one(pool, `SELECT terms_checked_at::date::text d, allowed FROM source_registry WHERE domain='news.example.org'`); assert.equal(src.d, '2026-12-01'); assert.equal(src.allowed, true);
  assert.ok(!(await one(pool, `SELECT 1 x FROM source_registry WHERE domain='other.example'`)));
  const { getSecret } = await import('../src/core/vault.ts'); assert.equal(await getSecret('llm:gemini'), 'k1');
  cfg.publishing_enabled = true; needs = []; await m.run.syncConfig(cfg, { GEMINI_API_KEY: 'k1' } as any, needs);
  assert.equal((await m.em.killSwitch()).active, false);
  assert.equal((await one(pool, `SELECT paused, weekly_capacity FROM sites WHERE id=$1`, [ids.techai])).paused, false);
  assert.equal((await one(pool, `SELECT paused FROM sites WHERE id=$1`, [ids.jobs])).paused, true, 'jobs site stays paused without a blog id');
  cfg.sources = []; await m.run.syncConfig(cfg, { GEMINI_API_KEY: 'k1' } as any, []);
  assert.equal((await one(pool, `SELECT allowed FROM source_registry WHERE domain='news.example.org'`)).allowed, false, 'removed from config = revoked');
  await pool.query(`UPDATE agents SET suspended=true WHERE agent_id='B05'`);
  cfg.reinstate_agents = { B05: '2026-12-10' }; await m.run.syncConfig(cfg, {} as any, []);
  assert.equal((await one(pool, `SELECT suspended FROM agents WHERE agent_id='B05'`)).suspended, false);
  await pool.query(`UPDATE agents SET suspended=true WHERE agent_id='B05'`); await m.run.syncConfig(cfg, {} as any, []);
  assert.equal((await one(pool, `SELECT suspended FROM agents WHERE agent_id='B05'`)).suspended, true, 'same date does not reinstate twice');
  await pool.query(`UPDATE agents SET suspended=false WHERE agent_id='B05'`);
});

test('a full run without Google credentials finishes and reports what is missing (no crash, nothing published)', async () => {
  const m = await M(); const dir = mkdtempSync(join(tmpdir(), 'bcfg-')); const f = join(dir, 'config.json'); const sum = join(dir, 'summary.md');
  writeFileSync(f, JSON.stringify({ publishing_enabled: true, publisher: {}, techai: { blog_id: '', feeds: [] }, jobs: { blog_id: '', feeds: [] }, sources: [], llm: { provider: 'gemini', models: [], terms_url: '', reviewed_on: null, quota_per_day: 0, billing_disabled_evidence: '', commercial_use_ok: false } }));
  writeFileSync(sum, '');
  const r = await m.run.runOnce({ BLOGGER_CONFIG: f, GITHUB_STEP_SUMMARY: sum } as any);
  const t = r.needs.map((n) => n.text).join('\n');
  assert.match(t, /credentials missing/); assert.match(t, /GEMINI_API_KEY/); assert.match(t, /TechAI blog_id missing/);
  const { readFileSync } = await import('node:fs'); assert.match(readFileSync(sum, 'utf8'), /# TechAI status/);
});
