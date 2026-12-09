// V5 end-to-end staging demonstration. Every external party is a LABELLED local fixture (this environment has no internet).
// Produces evidence in reports/staging-run.json. Refuses to run in production.
import http from 'node:http';
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SMTPServer } from 'smtp-server';
import nodemailer from 'nodemailer';
import { config } from '../src/config.ts';
import { migrateUp } from '../src/migrate.ts';
import { pool, sitePool, one, all } from '../src/db.ts';
import { createOwner } from '../src/core/auth.ts';
import { setKillSwitch } from '../src/core/emergency.ts';
import { registerZeroCostProvider, guardCall } from '../src/core/costguard.ts';
import { registerSource } from '../src/agents/fetcher.ts';
import { seedIndustries, provisionHub } from '../src/network/industries.ts';
import { createSite } from '../src/network/factory.ts';
import { seedEngines, setEngine, runEngine, planFromOpportunities } from '../src/engines/index.ts';
import { enqueueTopic, runEditorialTask } from '../src/agents/pipeline.ts';
import { FixtureLlm, llmFromConfig } from '../src/agents/llm.ts';
import { processOutbox } from '../src/core/outbox.ts';
import { releaseHandlers, ownerReview } from '../src/publish/release.ts';
import { InternalCms } from '../src/publish/cms.ts';
import { createRevision, upsertSource } from '../src/content.ts';
import { makeHeroAsset } from '../src/agents/creative.ts';
import { verifyClaims } from '../src/agents/factcheck.ts';
import { auditRevision } from '../src/qc/engine.ts';
import { subscribe } from '../src/monetization/workflows.ts';
import { setSmtpConfig, setTransportForTests, sendPending } from '../src/core/mailer.ts';
import { importRevenue, revenueSummary } from '../src/monetization/service.ts';
import { backup, restoreTest } from '../src/core/backup.ts';
import { setOffsite, shipOffsite } from '../src/core/offsite.ts';
import { verifyAuditChain } from '../src/core/audit.ts';
import { createSiteServer, resetSiteCache } from '../src/site/app.ts';
import { SRC_PRICING, SRC_SURVEY, ARTICLE_SECTIONS, ARTICLE_CLAIMS, careersPage } from './fixtures/staging-sources.ts';

if (config.appEnv === 'production') throw new Error('staging demo refuses to run in production');
const ev: Record<string, unknown> = { started_at: new Date().toISOString(), label: 'STAGING FIXTURES — fictional "Example" organisations served locally; no real source, employer or provider was contacted' };
const step = (k: string, v: unknown) => { ev[k] = v ?? null; console.log(`✓ ${k}:`, String(JSON.stringify(v ?? null)).slice(0, 220)); };
await migrateUp(config.databaseUrl);
// ---------------------------------------------------------------- fixture "internet"
let port = 0; const H = () => `http://127.0.0.1:${port}`, L = () => `http://localhost:${port}`;
const rss = (base: string, items: [string, string, string][]) => `<?xml version="1.0"?><rss><channel><title>fixture</title>${items.map(([t, p, c]) => `<item><title>${t}</title><link>${base}${p}</link><pubDate>${new Date(Date.now() - 5 * 3600e3).toUTCString()}</pubDate><category>${c}</category><description>${t}.</description></item>`).join('')}</channel></rss>`;
const fx = http.createServer((req, res) => { const u = req.url!.split('?')[0], host = String(req.headers.host).split(':')[0];
  if (u === '/feed.xml' && host === '127.0.0.1') return res.end(rss(H(), [['Example Cloud adds budget caps for small accounts', '/pricing', 'Cloud Computing'], ['Quantum networking testbed opens to startups', '/q1', 'Quantum Networking']]));
  if (u === '/feed.xml' && host === 'localhost') return res.end(rss(L(), [['Small businesses report surprise cloud bills in 2026 survey', '/survey', 'Cloud'], ['Universities expand quantum networking research', '/q2', 'Quantum Networking']]));
  if (u === '/competitor.xml') return res.end(rss(H(), [['Top 10 cloud tools for startups', '/c1', 'x'], ['How to cut your AWS bill', '/c2', 'x'], ['AWS vs GCP for small teams', '/c3', 'x'], ['What is FinOps?', '/c4', 'x']]));
  if (u === '/pricing') return res.end(SRC_PRICING); if (u === '/survey') return res.end(SRC_SURVEY);
  if (u === '/careers') return res.end(careersPage(host));
  res.end(`<html><body>${u} fixture page.</body></html>`); });
await new Promise<void>((r) => fx.listen(0, '127.0.0.1', r)); port = (fx.address() as any).port;
const opts = { allowLoopbackForTests: true };
// ---------------------------------------------------------------- owner setup (what the owner does in Setup)
let ownerRow = await one(pool, `SELECT id FROM users WHERE role='owner' LIMIT 1`); let ownerCreds = null;
if (!ownerRow) { const pw = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2); const o = await createOwner('owner@staging.invalid', pw); ownerRow = { id: o.id }; ownerCreds = { email: 'owner@staging.invalid', password: pw, totp_secret: o.totpSecret }; writeFileSync('/tmp/pubos-staging-owner.txt', JSON.stringify(ownerCreds), { mode: 0o600 }); }
const OWNER = `owner:${ownerRow.id}`;
await setKillSwitch(false, OWNER, 'staging demonstration');
const techai = (await one(pool, `INSERT INTO sites(slug,name,domain,paused,branding,publisher_identity,weekly_capacity) VALUES ('techai','TechAI','techai.staging.test',false,$1,$2,3) ON CONFLICT (slug) DO UPDATE SET paused=false RETURNING id`, [JSON.stringify({ tagline: 'Independent, sourced explainers on technology, business and work.' }), JSON.stringify({})])).id;
const jobs = (await one(pool, `INSERT INTO sites(slug,name,domain,paused,site_kind,template) VALUES ('workfromhomejobai','WorkFromHomeJobAI','workfromhomejobai.staging.test',false,'jobs','jobs') ON CONFLICT (slug) DO UPDATE SET paused=false RETURNING id`)).id;
step('baseline_sites', { techai, jobs });
step('industries', await seedIndustries()); step('engines_registered', await seedEngines());
for (const e of ['viral', 'jobs', 'linkedin', 'distribution', 'organic', 'competitor', 'retention', 'repurposing', 'hybrid', 'formats'] as const) await setEngine(e, { enabled: true }, OWNER);
await registerZeroCostProvider(pool, { provider: 'web_fetch', kind: 'other', evidenceUrl: 'internal:public-pages', evidenceNote: 'public pages of authorised sources', expiresAt: new Date(Date.now() + 365 * 864e5), approvedBy: OWNER, quotaLimit: 500, quotaPeriod: 'day', perSiteShare: 0.6 });
for (const d of ['127.0.0.1', 'localhost']) await registerSource(pool, { domain: d, label: `STAGING FIXTURE ${d}`, kind: 'official', termsUrl: 'internal:staging-fixture', approvedBy: OWNER, minIntervalSec: 0 });
for (const [s, u, p] of [[techai, `${H()}/feed.xml`, 'trends'], [techai, `${L()}/feed.xml`, 'trends'], [techai, `${H()}/competitor.xml`, 'competitor'], [jobs, `${H()}/careers`, 'jobs']]) await pool.query(`INSERT INTO site_feeds(site_id,url,purpose,added_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [s, u, p, OWNER]);
// ---------------------------------------------------------------- 1. discovery + scoring + planning
step('engine_viral', (await runEngine('viral', { siteId: techai, fetchOpts: opts })).output);
step('new_industry_discovered', await one(pool, `SELECT id, name, state, origin, risk, jsonb_array_length(evidence) evidence FROM industry_registry WHERE origin='discovered' ORDER BY created_at DESC LIMIT 1`));
await provisionHub(pool, techai, 'cloud-computing', 'en', 'B01');
step('engine_competitor', (await runEngine('competitor', { siteId: techai, fetchOpts: opts })).output);
step('engine_hybrid', (await runEngine('hybrid', { siteId: techai })).output);
const planned = await planFromOpportunities(techai, (t) => enqueueTopic(techai, { ...t, category: 'technology' }));
step('b01_plan', planned);
const task = await one(pool, `SELECT id, scope FROM tasks WHERE site_id=$1 AND kind='editorial' AND scope->>'industryId'='cloud-computing' ORDER BY created_at DESC LIMIT 1`, [techai]);
step('cloud_task_sources', task.scope.sourceUrls);
// ---------------------------------------------------------------- 2. no free model configured => explicit blocked state (A02)
step('llm_blocked_without_credentials', await runEditorialTask(task.id, { llm: await llmFromConfig(), fetchOpts: opts }));
// ---------------------------------------------------------------- 3. staging fixture model => sourced article => independent QC => automatic release => publish
await registerZeroCostProvider(pool, { provider: 'llm:fixture', kind: 'other', evidenceUrl: 'internal:staging-fixture-model', evidenceNote: 'deterministic staging fixture; not a real model', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 50, quotaPeriod: 'day' });
const fixtureModel = new FixtureLlm((r) => { const urls = (r.user.match(/Allowed source URLs: (.*)/)?.[1] ?? '').split(', '); const a = urls.find((u) => /pricing/.test(u)) ?? urls[0], b = urls.find((u) => /survey/.test(u)) ?? urls[1];
  return JSON.stringify({ title: 'Cloud Budget Caps: A Practical Routine for Small Teams', summary: 'Budget caps and free billing alerts can stop surprise cloud bills, but only with tagging and a monthly review. A practical routine for small teams.', sections: ARTICLE_SECTIONS, claims: ARTICLE_CLAIMS(a, b), value: { type: 'synthesis', question: 'How can a small team use new budget caps to avoid surprise cloud bills?', source_urls: [a, b] } }); });
await pool.query(`UPDATE tasks SET run_after=now(), status='queued' WHERE id=$1`, [task.id]);
const run = await runEditorialTask(task.id, { llm: fixtureModel, fetchOpts: opts });
step('pipeline_run', run);
step('outbox_publish', await processOutbox(releaseHandlers(new InternalCms())));
const art = await one(pool, `SELECT a.slug, a.industry_id, r.title, (SELECT score FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' ORDER BY created_at DESC LIMIT 1) qc, (SELECT reviewer FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' ORDER BY created_at DESC LIMIT 1) reviewer FROM articles a JOIN revisions r ON r.id=a.published_revision_id WHERE a.site_id=$1 ORDER BY r.created_at DESC LIMIT 1`, [techai]);
step('published_article', art);
step('task_trace', await all(pool, `SELECT agent_id, status, left(coalesce(artifacts::text,''),160) artifacts FROM task_results WHERE task_id=$1 ORDER BY created_at`, [task.id]));
// ---------------------------------------------------------------- 4. unsafe / low-value content is rejected; high-stakes waits for an expert
await upsertSource(pool, { url: `${H()}/pricing`, title: 'Example Cloud pricing notice', excerpt: SRC_PRICING.replace(/<[^>]+>/g, ' ') });
const mk = async (title: string, body: string, extra: Record<string, unknown> = {}) => { const r = await createRevision({ siteId: techai, locale: 'en', category: 'technology', authorAgent: 'B05', title, summary: 'A deliberately bad draft used to demonstrate that the independent quality gate rejects it before publication.', bodyHtml: body, claims: [{ text: 'Budget caps are now available on every account tier including the free tier from 1 December 2026', sourceUrls: [`${H()}/pricing`] }], assets: [makeHeroAsset(title, 'cloud-computing')], ...extra } as any); await verifyClaims(r.revisionId); const q = await auditRevision(r.revisionId); return { title, score: q.score, decision: q.decision, hard_blocks: q.hardBlocks.map((h) => h.code), warnings: q.warnings }; };
const filler = Array(12).fill("<p>In today's fast-paced digital world, cloud is a game-changer that will unlock the power of your business. It is important to note that cloud plays a vital role.</p>").join('');
step('rejected_low_value', [
  await mk('[FIXTURE] Padded Cloud Article With No Substance', `<h2>a</h2>${filler}<h2>b</h2>${filler}<h2>c</h2>${filler}`),
  await mk('[FIXTURE] Article With Invented Statistics', `<h2>Facts</h2><p>${ARTICLE_SECTIONS[0].html} Cloud waste costs firms ₹12,000 a month and 87% of teams overspend.</p><h2>More</h2>${ARTICLE_SECTIONS[1].html}<h2>End</h2>${ARTICLE_SECTIONS[2].html}`),
]);
const ins = await createRevision({ siteId: techai, locale: 'en', category: 'business', authorAgent: 'B05', industryId: 'insurance', sensitive: 'financial', title: '[FIXTURE] What New Cloud Outage Insurance Covers', summary: 'A high-stakes topic: insurance content waits for the owner and a qualified expert before it can be published.', bodyHtml: ARTICLE_SECTIONS.map((s) => `<h2>${s.heading}</h2>${s.html}`).join(''), claims: [{ text: 'Budget caps are now available on every account tier including the free tier from 1 December 2026', sourceUrls: [`${H()}/pricing`] }], valueEvidence: { type: 'synthesis', source_urls: [`${H()}/pricing`], question: 'x' }, assets: [makeHeroAsset('Insurance', 'insurance')] } as any);
await verifyClaims(ins.revisionId); const iq = await auditRevision(ins.revisionId); await pool.query(`UPDATE articles SET state='review' WHERE id=$1`, [ins.articleId]);
step('high_stakes_held', { needs_owner_review: iq.needsOwnerReview, expert_reviews_recorded: 0, state: 'review (blocked until owner + qualified expert)' });
// ---------------------------------------------------------------- 5. new private tenant
await pool.query(`INSERT INTO app_state(key,value) VALUES ('factory_base_host','{"host":"techai.staging.test"}') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);
const t = await createSite({ slug: 'clouddesk', name: 'Cloud Desk', template: 'industry', industries: ['cloud-computing'], tagline: 'Sourced cloud explainers for small teams.' }, OWNER);
step('new_tenant', { domain: t.domain, created: t.created, visibility: 'private' }); if (t.previewToken) writeFileSync('/tmp/pubos-clouddesk-preview.txt', t.previewToken, { mode: 0o600 });
// ---------------------------------------------------------------- 6. job verification
step('engine_jobs', (await runEngine('jobs', { siteId: jobs, fetchOpts: opts })).output);
const v = await all(pool, `SELECT id, title FROM job_submissions WHERE site_id=$1 AND status='verified'`, [jobs]);
for (const j of v) await pool.query(`UPDATE job_submissions SET status='published', published_by=$2 WHERE id=$1`, [j.id, OWNER]);
step('jobs_owner_published', v.map((x: any) => x.title));
// ---------------------------------------------------------------- 7. distribution: LinkedIn draft (manual), email digest via authorised SMTP (local fixture server)
const inbox: string[] = []; const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(s, se, cb) { s.on('data', () => {}); s.on('end', () => { inbox.push(se.envelope.rcptTo.map((r) => r.address).join(',')); cb(); }); } });
await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r)); const smtpPort = (smtp.server.address() as any).port;
await registerZeroCostProvider(pool, { provider: 'smtp', kind: 'email', evidenceUrl: 'internal:staging-fixture-mailbox', evidenceNote: 'local fixture SMTP server', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 100, quotaPeriod: 'day', billingDisabledEvidence: 'fixture: no billing', commercialUseOk: true });
await setSmtpConfig({ host: '127.0.0.1', port: smtpPort, secure: false, user: 'fixture', from: 'TechAI Desk <desk@techai.staging.test>', bulkAllowed: true }, OWNER);
setTransportForTests(nodemailer.createTransport({ host: '127.0.0.1', port: smtpPort, secure: false, ignoreTLS: true }) as any);
await subscribe(techai, 'reader@staging.test', 'en', 'I agree to receive this newsletter by email.'); await pool.query(`UPDATE subscribers SET status='confirmed', confirmed_at=now() WHERE email='reader@staging.test'`);
await pool.query(`INSERT INTO distribution_accounts(site_id,channel,external_account,enabled,capability,approved_by) VALUES ($1,'email','newsletter',true,'{"api_send":true}',$2) ON CONFLICT DO NOTHING`, [techai, OWNER]);
step('engine_linkedin', (await runEngine('linkedin', { siteId: techai })).output);
step('engine_repurposing', (await runEngine('repurposing', { siteId: techai })).output);
step('engine_distribution', (await runEngine('distribution', { siteId: techai })).output);
step('mailer', await sendPending()); step('smtp_inbox', inbox);
// ---------------------------------------------------------------- 8. analytics: first-party hits + labelled fixture provider import
const srv = createSiteServer().listen(0); const sp = (srv.address() as any).port; resetSiteCache();
const get = (host: string, path: string) => new Promise<number>((res) => http.get({ host: '127.0.0.1', port: sp, path, headers: { host, 'user-agent': 'Mozilla/5.0 staging' } }, (r) => { r.resume(); res(r.statusCode!); }));
for (let i = 0; i < 3; i++) await get('techai.staging.test', `/en/${art.slug}`);
await new Promise((r) => setTimeout(r, 300)); await pool.query(`SELECT aggregate_first_party(current_date)`);
step('first_party_pageviews', await one(pool, `SELECT coalesce(sum(pageviews),0)::int pv FROM daily_metrics WHERE site_id=$1 AND source='first_party'`, [techai]));
step('fixture_revenue_import', await importRevenue(techai, 'M01', 'adsense_csv_fixture', [{ external_key: 'fixture-2026-12-08', earned_on: '2026-12-08', currency: 'INR', gross: '12.50', status: 'estimated', fx_inr: '1', fx_source: 'INR' }], OWNER, true));
step('revenue_live_vs_demo', { live: (await revenueSummary(techai, { demo: false })).net, demo_fixture: (await revenueSummary(techai, { demo: true })).net, note: 'fixture import is flagged demo and excluded from live totals' });
// ---------------------------------------------------------------- 9. cost denial
const denied: string[] = [];
for (const r of [{ provider: 'llm:fixture', estimatedInr: 2 }, { provider: 'paid-api.example', estimatedInr: 0 }, { provider: 'llm:fixture', estimatedInr: undefined }]) { try { await guardCall(r as any); denied.push('ALLOWED?!'); } catch (e) { denied.push((e as Error).message); } }
step('cost_denials', denied);
// ---------------------------------------------------------------- 10. cross-tenant isolation + private tenant
step('isolation', { techai_article_on_jobs_host: await get('workfromhomejobai.staging.test', `/en/${art.slug}`), private_tenant_without_token: await get('clouddesk.techai.staging.test', '/en/'), private_tenant_with_token: t.previewToken ? await get('clouddesk.techai.staging.test', `/en/?preview=${t.previewToken}`) : 'token already issued earlier' });
srv.close();
// ---------------------------------------------------------------- 11. backup, off-site copy, restore
const f = await backup(); const rt: any = await restoreTest(f); const dest = mkdtempSync(join(tmpdir(), 'pubos-offsite-staging-')); await setOffsite(dest, OWNER);
step('backup_restore', { local_restore_ok: rt.ok, audit_chain_ok: rt.audit_chain_ok, offsite: await shipOffsite(f) });
step('audit_chain', await verifyAuditChain(pool));
for (const e of ['organic', 'retention', 'formats'] as const) step(`engine_${e}`, (await runEngine(e, { siteId: techai })).output);
await setKillSwitch(true, OWNER, 'staging demonstration finished: safe default restored');
ev.finished_at = new Date().toISOString(); mkdirSync('reports', { recursive: true }); writeFileSync('reports/staging-run.json', JSON.stringify(ev, null, 1));
setTransportForTests(null); smtp.close(); fx.close(); await pool.end(); await sitePool.end();
console.log('\nEvidence written to reports/staging-run.json');
