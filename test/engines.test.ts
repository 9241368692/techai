// The ten growth engines + B01 planner, exercised against local fixture servers that stand in for authorised public sources.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { authoriseLoopbackSources, bootstrap, type Ctx } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';

const OWNER = 'owner:test'; const opts = { allowLoopbackForTests: true };
let ctx: Ctx; let siteId = ''; let jobsSite = ''; let srv: http.Server; let A = ''; let B = '';
let careers = '';   // mutable employer page
const job = (o: Record<string, unknown>) => ({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Data Annotator (Hindi)', datePosted: new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10), validThrough: new Date(Date.now() + 20 * 864e5).toISOString(),
  description: 'Label Hindi text and audio samples for machine learning datasets. Training is provided online and no payment is ever required from applicants.', employmentType: 'PART_TIME', jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { '@type': 'Country', name: 'India' },
  hiringOrganization: { '@type': 'Organization', name: 'Acme Labs', sameAs: `http://127.0.0.1` }, identifier: { '@type': 'PropertyValue', value: 'REQ-1' }, url: `https://127.0.0.1/careers/req-1`, ...o });
const page = (jobs: unknown[]) => `<html><body><h1>Careers</h1>${jobs.map((j) => `<script type="application/ld+json">${JSON.stringify(j)}</script>`).join('')}</body></html>`;
const rss = (base: string, items: [string, string, string][]) => `<?xml version="1.0"?><rss><channel>${items.map(([t, path, cat]) => `<item><title>${t}</title><link>${base}${path}</link><pubDate>${new Date(Date.now() - 3600e3).toUTCString()}</pubDate><category>${cat}</category><description>${t} summary</description></item>`).join('')}</channel></rss>`;
const M = async () => ({ db: await import('../src/db.ts'), eng: await import('../src/engines/index.ts'), dist: await import('../src/engines/distribution.ts'), jobs: await import('../src/engines/jobs.ts'), ind: await import('../src/network/industries.ts'), qc: await import('../src/qc/engine.ts'), rel: await import('../src/publish/release.ts'), fc: await import('../src/agents/factcheck.ts'), ob: await import('../src/core/outbox.ts'), cms: await import('../src/publish/cms.ts'), pl: await import('../src/agents/pipeline.ts') });
before(async () => {
  ctx = await bootstrap(); await authoriseLoopbackSources(); siteId = await setupSite(); const m = await M();
  await m.ind.seedIndustries(); await m.eng.seedEngines();
  const cg = await import('../src/core/costguard.ts'); await cg.registerZeroCostProvider(m.db.pool, { provider: 'web_fetch', kind: 'other', evidenceUrl: 'internal:public-pages', evidenceNote: 'public pages from authorised sources; no billing', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 500, quotaPeriod: 'day' });
  srv = http.createServer((req, res) => { const u = req.url!.split('?')[0];
    if (u === '/trends.xml') { res.setHeader('content-type', 'application/rss+xml'); return res.end(rss(A, [['Cloud cost controls tighten for small teams', '/a1', 'Cloud Computing'], ['Quantum Networking pilots expand', '/a2', 'Quantum Networking']])); }
    if (u === '/trends2.xml') { res.setHeader('content-type', 'application/rss+xml'); return res.end(rss(B, [['Cloud cost controls: what small teams changed', '/b1', 'Cloud'], ['Quantum networking testbeds announced', '/b2', 'Quantum Networking']])); }
    if (u === '/competitor.xml') { res.setHeader('content-type', 'application/rss+xml'); return res.end(rss(A, [['Top 7 cloud tools for 2027', '/c1', 'x'], ['How to cut cloud bills', '/c2', 'x'], ['AWS vs Azure for startups', '/c3', 'x'], ['What is FinOps?', '/c4', 'x']])); }
    if (u === '/careers') { res.setHeader('content-type', 'text/html'); return res.end(careers); }
    res.setHeader('content-type', 'text/html'); res.end(`<html><body>${u} public page text about cloud cost controls and small teams.</body></html>`);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); const port = (srv.address() as any).port; A = `http://127.0.0.1:${port}`; B = `http://localhost:${port}`;
  jobsSite = (await m.db.one(m.db.pool, `INSERT INTO sites(slug,name,site_kind,template,paused) VALUES ('wfh','WFH Jobs','jobs','jobs',false) RETURNING id`)).id;
  for (const [s, url, purpose] of [[siteId, `${A}/trends.xml`, 'trends'], [siteId, `${B}/trends2.xml`, 'trends'], [siteId, `${A}/competitor.xml`, 'competitor'], [jobsSite, `${A}/careers`, 'jobs']]) await m.db.pool.query(`INSERT INTO site_feeds(site_id,url,purpose,added_by) VALUES ($1,$2,$3,$4)`, [s, url, purpose, OWNER]);
  for (const e of ['viral', 'jobs', 'linkedin', 'distribution', 'organic', 'competitor', 'retention', 'repurposing', 'hybrid', 'formats'] as const) await m.eng.setEngine(e, { enabled: true }, OWNER);
});
after(async () => { srv?.close(); await ctx.cleanup(); });

test('engines: registry has all ten; a disabled or paused engine never runs; kill switch stops outward engines', async () => {
  const m = await M(); assert.equal((await m.eng.engineStatus()).length, 10);
  await m.eng.setEngine('viral', { paused: true }, OWNER); assert.equal((await m.eng.runEngine('viral', { siteId })).status, 'skipped');
  await m.eng.setEngine('viral', { paused: false }, OWNER);
  await m.db.pool.query(`UPDATE app_state SET value='{"active":true}' WHERE key='kill_switch'`); assert.equal((await m.eng.runEngine('distribution', { siteId })).status, 'skipped');
  await m.db.pool.query(`UPDATE app_state SET value='{"active":false}' WHERE key='kill_switch'`);
});
test('viral: dated signals from authorised feeds, corroboration across independent domains, unknown industry discovered from feed categories', async () => {
  const m = await M(); const r = await m.eng.runEngine('viral', { siteId, fetchOpts: opts });
  assert.equal(r.status, 'ok', JSON.stringify(r.output)); assert.ok((r.output.new_signals as number) >= 4, JSON.stringify(r.output));
  const top = (r.output.ranked_candidates as any[])[0]; assert.ok(top.independent_sources >= 2, JSON.stringify(top));
  const q = await m.db.one(m.db.pool, `SELECT id, state, origin FROM industry_registry WHERE norm_key=$1`, [m.ind.normKey('Quantum Networking')]);
  assert.equal(q.origin, 'discovered'); assert.equal(q.state, 'exploring', 'two independent domains');
  assert.equal(await m.ind.resolveIndustry('Cloud'), 'cloud-computing');
});
test('competitor: format/cadence patterns only, no text copied, limitations recorded', async () => {
  const m = await M(); const r = await m.eng.runEngine('competitor', { siteId, fetchOpts: opts }); assert.equal(r.status, 'ok');
  const o = await m.db.one(m.db.pool, `SELECT * FROM competitor_observations LIMIT 1`);
  assert.equal(o.sample_size, 4); assert.ok(o.formats.listicle >= 1 && o.formats.comparison >= 1); assert.match(o.limitations, /no text copied/);
  assert.ok(!JSON.stringify(o).includes('Top 7 cloud tools'), 'headlines themselves are not stored');
});
test('hybrid + planner: scores with explicit nulls; planner respects weekly capacity and needs 2 independent sources', async () => {
  const m = await M(); const h = await m.eng.runEngine('hybrid', { siteId }); assert.equal(h.status, 'ok');
  const ops = await m.db.all(m.db.pool, `SELECT queue, score, components FROM industry_opportunities`); assert.ok(ops.length > 0);
  assert.ok(ops.every((o: any) => o.components.feasibility === null && o.score === null && o.queue === 'exploratory'), 'no measured RPM/feasibility => exploratory, never a fabricated score');
  await m.db.pool.query(`UPDATE sites SET weekly_capacity=2 WHERE id=$1`, [siteId]);
  const p = await m.eng.planFromOpportunities(siteId, (t) => m.pl.enqueueTopic(siteId, { ...t, category: 'technology' }));
  assert.ok(p.planned <= 2); const t = await m.db.one(m.db.pool, `SELECT scope FROM tasks WHERE site_id=$1 ORDER BY created_at DESC LIMIT 1`, [siteId]);
  if (p.planned) { assert.ok(t.scope.sourceUrls.length >= 2); assert.ok(t.scope.industryId); }
  const again = await m.eng.planFromOpportunities(siteId, (t) => m.pl.enqueueTopic(siteId, { ...t, category: 'technology' })); assert.ok(again.planned + p.planned <= 2, 'capacity is weekly');
});
test('jobs: verified from employer JSON-LD; fee, closed, discriminatory and misleading-remote postings blocked; duplicates merged; closed listing expires and hides', async () => {
  const m = await M();
  careers = page([job({}), job({ identifier: { value: 'REQ-1' } }), job({ identifier: { value: 'FEE' }, title: 'Typing Work', description: 'Earn from home. Pay a registration fee of 500 rupees to start this typing job today and get your kit.' }),
    job({ identifier: { value: 'OLD' }, validThrough: new Date(Date.now() - 864e5).toISOString() }), job({ identifier: { value: 'WFH' }, title: 'Work From Home Support Agent', jobLocationType: undefined, jobLocation: { address: { addressLocality: 'Pune', addressCountry: 'IN' } } }),
    job({ identifier: { value: 'BAD' }, url: 'https://other-domain.example/apply' })]);
  // employer domain for the fixture is 127.0.0.1; apply URLs must be https on that domain
  const r = await m.eng.runEngine('jobs', { siteId: jobsSite, fetchOpts: opts }); assert.equal(r.status, 'ok', JSON.stringify(r.output));
  assert.equal(r.output.verified, 2, 'REQ-1 listed twice is one record'); const br = r.output.blocked_reasons as Record<string, number>;
  assert.ok(br.applicant_fee && br.closed && br.misleading_remote_claim && br.apply_url_not_on_employer_domain, JSON.stringify(br));
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM job_records WHERE site_id=$1 AND state='verified'`, [jobsSite])).n, 1);
  const sub = await m.db.one(m.db.pool, `SELECT * FROM job_submissions WHERE site_id=$1 AND status='verified'`, [jobsSite]);
  assert.equal(sub.salary_text, null, 'no salary in the source => none shown');
  await m.db.pool.query(`UPDATE job_submissions SET status='published', published_by=$2 WHERE id=$1`, [sub.id, OWNER]);
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM public_jobs WHERE site_id=$1`, [jobsSite])).n, 1);
  careers = page([]);                                                    // employer removed the listing
  await m.db.pool.query(`DELETE FROM fetch_cache`); const r2 = await m.eng.runEngine('jobs', { siteId: jobsSite, fetchOpts: opts });
  assert.equal(r2.output.expired, 1); assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM public_jobs WHERE site_id=$1`, [jobsSite])).n, 0);
  const v = m.jobs.verifyPosting(job({ baseSalary: { currency: 'INR', value: { minValue: 15000, maxValue: 20000, unitText: 'MONTH' } } }), '127.0.0.1'); assert.match(v.record.salary!, /INR 15000–20000/);
});
test('linkedin, repurposing, distribution: drafts bound to the approved revision; unsupported channel => manual draft; revised article stops queued delivery; ambiguous send never retried blindly', async () => {
  const m = await M();
  const d = await draft(siteId, { title: 'Cloud Cost Controls For Small Teams Explained', industryId: 'cloud-computing' }); await m.fc.verifyClaims(d.revisionId);
  const q = await m.qc.auditRevision(d.revisionId); await m.rel.requestRelease(d.revisionId, q.reviewId, 'B01'); await m.ob.processOutbox(m.rel.releaseHandlers(new m.cms.InternalCms()));
  const li = await m.eng.runEngine('linkedin', { siteId }); assert.equal(li.output.drafts_created, 1, JSON.stringify(await m.db.one(m.db.pool, 'SELECT error FROM engine_runs WHERE id=$1', [li.runId])));
  assert.equal((await m.db.one(m.db.pool, `SELECT d.state FROM distribution_deliveries d JOIN distribution_variants v ON v.id=d.variant_id JOIN distribution_accounts a ON a.id=v.account_id WHERE a.channel='linkedin'`)).state, 'manual_required');
  const rp = await m.eng.runEngine('repurposing', { siteId }); assert.equal(rp.output.revisions_repurposed, 1);
  const car = await m.db.one(m.db.pool, `SELECT files, claim_refs FROM content_variants WHERE kind='carousel'`); assert.ok(car.files.length >= 3); assert.ok(car.claim_refs.length >= 1);
  assert.ok(existsSync(join(process.env.PUBOS_MEDIA_DIR!, car.files[0].replace('/media/', ''))));
  // telegram: authorised account with API capability, fake sender standing in for the Bot API
  const acct = (await m.db.one(m.db.pool, `INSERT INTO distribution_accounts(site_id,channel,external_account,enabled,capability,vault_ref,approved_by) VALUES ($1,'telegram','@techai_channel',true,'{"api_send":true}','telegram:bot',$2) RETURNING id`, [siteId, OWNER])).id;
  let calls = 0; m.dist.setSenderForTests('telegram', async () => { calls++; if (calls === 1) throw new Error('socket timeout'); return { externalId: 'tg-42' }; });
  const r1 = await m.eng.runEngine('distribution', { siteId }); assert.equal(r1.output.newly_queued, 1);
  assert.equal((await m.db.one(m.db.pool, `SELECT state FROM distribution_deliveries d JOIN distribution_variants v ON v.id=d.variant_id WHERE v.account_id=$1`, [acct])).state, 'manual_required', 'ambiguous timeout is not retried automatically');
  // a new revision of the article invalidates any still-queued variant
  await m.db.pool.query(`UPDATE distribution_deliveries d SET state='queued' FROM distribution_variants v WHERE d.variant_id=v.id AND v.account_id=$1`, [acct]);
  const d2 = await draft(siteId, { articleId: d.articleId, title: 'Cloud Cost Controls For Small Teams Explained Again' }); await m.fc.verifyClaims(d2.revisionId);
  const q2 = await m.qc.auditRevision(d2.revisionId); await m.rel.requestRelease(d2.revisionId, q2.reviewId, 'B01'); await m.ob.processOutbox(m.rel.releaseHandlers(new m.cms.InternalCms()));
  await m.eng.runEngine('distribution', { siteId });
  const states = await m.db.all(m.db.pool, `SELECT v.revision_id, d.state FROM distribution_deliveries d JOIN distribution_variants v ON v.id=d.variant_id WHERE v.account_id=$1`, [acct]);
  assert.equal(states.find((s: any) => s.revision_id === d.revisionId).state, 'blocked', 'old revision variant blocked');
  assert.equal(states.find((s: any) => s.revision_id === d2.revisionId).state, 'sent', 'new revision variant sent once');
  await m.db.pool.query(`UPDATE distribution_accounts SET enabled=false WHERE id=$1`, [acct]);
  await m.db.pool.query(`UPDATE distribution_deliveries d SET state='queued', external_id=NULL FROM distribution_variants v WHERE d.variant_id=v.id AND v.revision_id=$1 AND v.account_id=$2`, [d2.revisionId, acct]);
  await m.eng.runEngine('distribution', { siteId }); assert.equal(calls, 2, 'disabled account cannot send');
});
test('organic, retention, formats: measured or explicitly unavailable', async () => {
  const m = await M();
  const o = await m.eng.runEngine('organic', { siteId }); assert.equal(o.status, 'ok'); assert.match(String(o.output.search_console), /unavailable/);
  const r = await m.eng.runEngine('retention', { siteId }); assert.match(String(r.output.returning_readers), /unavailable/); assert.match(String(r.output.experiment), /not proposed/);
  const f = await m.eng.runEngine('formats', { siteId }); assert.equal(f.status, 'ok'); assert.ok(Array.isArray(f.output.decisions));
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM formats`)).n, 7);
});
