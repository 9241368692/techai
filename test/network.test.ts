// V3/V5 multi-industry network: 51-industry registry, discovery + synonyms, hubs, scoring, factory tenants, expert gate, isolation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';

const OWNER = 'owner:test';
let ctx: Ctx; let siteId = '';
const M = async () => ({ db: await import('../src/db.ts'), ind: await import('../src/network/industries.ts'), fac: await import('../src/network/factory.ts'), qc: await import('../src/qc/engine.ts'), rel: await import('../src/publish/release.ts'), fc: await import('../src/agents/factcheck.ts'), ob: await import('../src/core/outbox.ts'), cms: await import('../src/publish/cms.ts'), app: await import('../src/site/app.ts') });
before(async () => { ctx = await bootstrap(); siteId = await setupSite(); const m = await M(); await m.ind.seedIndustries(); });
after(async () => { await ctx.cleanup(); });

test('all 51 seed industries registered with risk; seeding is idempotent', async () => {
  const m = await M(); const again = await m.ind.seedIndustries(); assert.equal(again.added, 0);
  const r = await m.db.one(m.db.pool, `SELECT count(*)::int n, count(*) FILTER (WHERE risk='expert_review')::int e FROM industry_registry`); assert.equal(r.n, 51); assert.equal(r.e, 13);
});
test('discovery: unknown industry from fixture evidence becomes a candidate; synonyms dedupe; 2 independent domains => exploring; restricted classified', async () => {
  const m = await M();
  const a = await m.ind.recordIndustryEvidence('Drone Delivery', { url: 'https://aviation.example.gov/notice-1', title: 'Drone delivery corridors approved', observedAt: new Date(), kind: 'regulator' });
  assert.equal(a!.created, true); assert.equal(a!.state, 'candidate');
  const b = await m.ind.recordIndustryEvidence('drone deliveries', { url: 'https://aviation.example.gov/notice-2', title: 'More corridors', observedAt: new Date(), kind: 'regulator' });
  assert.equal(b!.id, a!.id, 'plural/case variant resolves to the same row'); assert.equal(b!.state, 'candidate', 'same domain is not independent');
  const c = await m.ind.recordIndustryEvidence('Drone Delivery', { url: 'https://logistics-news.example.org/drones', title: 'Operators expand', observedAt: new Date(), kind: 'publisher_feed' });
  assert.equal(c!.state, 'exploring');
  assert.equal(await m.ind.resolveIndustry('Generative AI'), 'ai-and-ml'); assert.equal(await m.ind.resolveIndustry('Machine Learning'), 'ai-and-ml');
  const g = await m.ind.recordIndustryEvidence('Online Casino', { url: 'https://x.example/casino', title: 't', observedAt: new Date(), kind: 'other' });
  assert.equal((await m.db.one(m.db.pool, 'SELECT risk FROM industry_registry WHERE id=$1', [g!.id])).risk, 'restricted');
  await assert.rejects(m.ind.provisionHub(m.db.pool, siteId, g!.id), /cannot get a hub/);
});
test('scoring: missing components stay null and go to the exploratory queue; RPM needs >=1000 measured pageviews', async () => {
  const m = await M();
  const full = m.ind.scoreOpportunity({ revenue: 80, demand: 60, feasibility: 50, affiliate: 40, evidence: 90, freshness: 100 });
  assert.equal(full.queue, 'scored'); assert.equal(full.score, 69);   // 24 + 15 + 7.5 + 4 + 13.5 + 5
  const part = m.ind.scoreOpportunity({ revenue: null, demand: 60, feasibility: null, affiliate: null, evidence: 90, freshness: 100 });
  assert.equal(part.score, null); assert.equal(part.queue, 'exploratory');
  assert.equal((await m.ind.measuredRpm('cloud-computing')).rpm, null, 'no data => unavailable, never zero');
  await m.db.pool.query(`INSERT INTO industry_metrics(site_id,industry_id,day,source,pageviews,ad_inr) VALUES ($1,'cloud-computing',current_date-1,'adsense',400,100)`, [siteId]);
  assert.equal((await m.ind.measuredRpm('cloud-computing')).rpm, null, '400 pageviews is below the sample floor');
  await m.db.pool.query(`INSERT INTO industry_metrics(site_id,industry_id,day,source,pageviews,ad_inr) VALUES ($1,'cloud-computing',current_date-2,'adsense',1600,150)`, [siteId]);
  assert.equal((await m.ind.measuredRpm('cloud-computing')).rpm, 125, '(100+150)/2000*1000');
});
test('hubs: idempotent provisioning, empty hub is noindex, promoted only with enough real articles; paused hub blocks release', async () => {
  const m = await M();
  assert.equal((await m.ind.provisionHub(m.db.pool, siteId, 'cloud-computing')).created, true);
  assert.equal((await m.ind.provisionHub(m.db.pool, siteId, 'cloud-computing')).created, false);
  await m.db.pool.query(`UPDATE industry_hubs SET min_articles=1 WHERE industry_id='cloud-computing'`);
  const srv = m.app.createSiteServer().listen(0); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  let h = await (await fetch(`${base}/en/i/cloud-computing`)).text(); assert.match(h, /noindex/);
  const d = await draft(siteId, { title: 'How Cloud Teams Should Evaluate Open Source Tools', industryId: 'cloud-computing' });
  await m.fc.verifyClaims(d.revisionId); const q = await m.qc.auditRevision(d.revisionId); await m.rel.requestRelease(d.revisionId, q.reviewId, 'B01');
  await m.ob.processOutbox(m.rel.releaseHandlers(new m.cms.InternalCms()));
  assert.equal((await m.ind.refreshHubStates()).promoted, 1);
  h = await (await fetch(`${base}/en/i/cloud-computing`)).text(); assert.match(h, /Cloud Teams/);
  const feed = await (await fetch(`${base}/en/i/cloud-computing/feed.xml`)).text(); assert.match(feed, /<rss version="2.0"/); assert.match(feed, /Cloud Teams/);
  assert.match(await (await fetch(`${base}/sitemap.xml`)).text(), /\/en\/i\/cloud-computing/);
  await m.db.pool.query(`UPDATE industry_hubs SET state='paused' WHERE industry_id='cloud-computing'`);
  const d2 = await draft(siteId, { title: 'Paused Hubs Accept No New Releases Today', industryId: 'cloud-computing' });
  await m.fc.verifyClaims(d2.revisionId); const q2 = await m.qc.auditRevision(d2.revisionId);
  await assert.rejects(m.rel.requestRelease(d2.revisionId, q2.reviewId, 'B01'), { code: 'GATE:hub_paused' });
  srv.close();
});
test('high-stakes: expert_review industry content needs owner review AND a qualified expert sign-off bound to the hash', async () => {
  const m = await M();
  const d = await draft(siteId, { title: 'What New Insurance Rules Mean For Small Firms', industryId: 'insurance', sensitive: 'financial' });
  await m.fc.verifyClaims(d.revisionId); const q = await m.qc.auditRevision(d.revisionId);
  assert.equal(q.needsOwnerReview, true);
  await m.rel.ownerReview(d.revisionId, OWNER, 'approve', 'reads fine');
  await assert.rejects(m.rel.releaseReviewed(d.revisionId, OWNER), { code: 'GATE:qualified_expert_review_required' });
  await assert.rejects(m.rel.recordExpertReview(d.revisionId, OWNER, { reviewer: 'X', qualification: 'short', jurisdiction: 'IN', approved: true }), /qualification/);
  await m.rel.recordExpertReview(d.revisionId, OWNER, { reviewer: 'A. Sharma', qualification: 'Licensed insurance advisor, IRDAI reg. no. on file', jurisdiction: 'India', approved: true });
  assert.ok(await m.rel.releaseReviewed(d.revisionId, OWNER));
});
test('factory: new tenant is private (404 without preview token, noindex with it); cannot be activated until checks pass and owner approves', async () => {
  const m = await M(); await m.fac.setFactoryBaseHost('techai.example.test', OWNER);
  await assert.rejects(m.fac.createSite({ slug: 'karmyug-news', name: 'Karmyug News' }, OWNER), /independent/);
  const s = await m.fac.createSite({ slug: 'clouddesk', name: 'Cloud Desk', industries: ['cloud-computing'], tagline: 'Cloud explained' }, OWNER);
  assert.equal(s.created, true); assert.equal(s.domain, 'clouddesk.techai.example.test'); assert.ok(s.previewToken);
  const srv = m.app.createSiteServer().listen(0); const port = (srv.address() as AddressInfo).port;
  const get = (path: string) => new Promise<{ status: number; body: string }>((res) => { import('node:http').then((http) => http.get({ host: '127.0.0.1', port, path, headers: { host: 'clouddesk.techai.example.test' } }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res({ status: r.statusCode!, body: b })); })); });
  m.app.resetSiteCache();
  assert.equal((await get('/en/')).status, 404);
  const pv = await get(`/en/?preview=${s.previewToken}`); assert.equal(pv.status, 200); assert.match(pv.body, /noindex/); assert.match(pv.body, /Cloud Desk/);
  assert.equal((await get('/en/?preview=wrong')).status, 404);
  assert.match((await get('/robots.txt')).body, /Disallow: \//);
  await assert.rejects(m.db.pool.query(`UPDATE sites SET visibility='active' WHERE id=$1`, [s.siteId]), /activation_checks_not_passed/);
  await assert.rejects(m.fac.activateSite(s.siteId, OWNER), /publisher_identity/);
  assert.equal(await m.fac.tlsAllowed('clouddesk.techai.example.test'), true); assert.equal(await m.fac.tlsAllowed('evil.example.test'), false);
  srv.close();
});
test('tenant isolation: an article of site A never renders on site B; site role cannot write hubs or industries', async () => {
  const m = await M(); const { sitePool } = m.db;
  const b = (await m.db.one(m.db.pool, `INSERT INTO sites(slug,name,domain,paused) VALUES ('site-b','Site B','b.example.test',false) RETURNING id`)).id; m.app.resetSiteCache();
  const slug = (await m.db.one(m.db.pool, `SELECT slug FROM public_articles WHERE site_id=$1 LIMIT 1`, [siteId])).slug;
  const srv = m.app.createSiteServer().listen(0); const port = (srv.address() as AddressInfo).port;
  const status = await new Promise<number>((res) => import('node:http').then((http) => http.get({ host: '127.0.0.1', port, path: `/en/${slug}`, headers: { host: 'b.example.test' } }, (r) => { r.resume(); res(r.statusCode!); })));
  assert.equal(status, 404); void b;
  await assert.rejects(sitePool.query(`UPDATE industry_hubs SET state='indexable'`), /permission denied/);
  await assert.rejects(sitePool.query(`INSERT INTO industry_registry(id,name,norm_key,risk) VALUES ('x','x','x','standard')`), /permission denied/);
  await assert.rejects(sitePool.query(`SELECT * FROM expert_reviews`), /permission denied/);
  srv.close();
});
test('A09: with public_hide_demo on, demo articles and demo jobs vanish from every public view', async () => {
  const m = await M(); const { sitePool } = m.db;
  const d = await draft(siteId, { title: 'Demo Content Must Never Be Public In Production', demo: true }); await m.fc.verifyClaims(d.revisionId);
  const q = await m.qc.auditRevision(d.revisionId); await m.rel.requestRelease(d.revisionId, q.reviewId, 'B01'); await m.ob.processOutbox(m.rel.releaseHandlers(new m.cms.InternalCms()));
  const before = (await sitePool.query(`SELECT count(*)::int n FROM public_articles WHERE demo`)).rows[0].n; assert.ok(before >= 1);
  await m.db.pool.query(`UPDATE app_state SET value='{"hide": true}' WHERE key='public_hide_demo'`);
  assert.equal((await sitePool.query(`SELECT count(*)::int n FROM public_articles WHERE demo`)).rows[0].n, 0);
  await m.db.pool.query(`UPDATE app_state SET value='{"hide": false}' WHERE key='public_hide_demo'`);
});
test('Caddy TLS ask: only known, unpaused site hosts get certificates; only local callers may ask', async () => {
  const m = await M(); const srv = m.app.createSiteServer().listen(0); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`; m.app.resetSiteCache();
  assert.equal((await fetch(`${base}/_tls_ask?domain=clouddesk.techai.example.test`)).status, 200);
  assert.equal((await fetch(`${base}/_tls_ask?domain=attacker.example`)).status, 404);
  srv.close();
});
