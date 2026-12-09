import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { authoriseLoopbackSources, bootstrap, type Ctx } from './helpers.ts';
import { setupSite } from './fixtures.ts';

let ctx: Ctx; let siteId: string; let srv: http.Server; let base: string;
const OWNER = 'owner:test-founder';
const T = { loopback: { allowLoopbackForTests: true } };
const M = async () => ({ db: await import('../src/db.ts'), svc: await import('../src/monetization/service.ts'), wf: await import('../src/monetization/workflows.ts'), em: await import('../src/core/emergency.ts'), cg: await import('../src/core/costguard.ts') });
before(async () => {
  ctx = await bootstrap(); await authoriseLoopbackSources(); siteId = await setupSite();
  srv = http.createServer((req, res) => {
    if (req.url === '/job') { res.setHeader('content-type', 'text/html'); res.end('<h1>Senior Data Engineer</h1><p>Apply for the Senior Data Engineer role</p>'); }
    else if (req.url === '/ok') res.end('fine'); else { res.statusCode = 404; res.end('nope'); }
  }); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const m = await M();
  await m.cg.registerZeroCostProvider(m.db.pool, { provider: 'web_fetch', kind: 'other', evidenceUrl: 'https://example.org/free-public-fetch', evidenceNote: 'public pages, no billing', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 1000, quotaPeriod: 'day' });
});
after(async () => { srv.close(); await ctx.cleanup(); });

async function activate(methodId: string, siteId2 = siteId) {
  const m = await M(); const meth = await m.db.one(m.db.pool, 'SELECT * FROM monetization_methods WHERE id=$1', [methodId]);
  await m.svc.transition(siteId2, methodId, 'evaluating', meth.owner_agent, {});
  await m.svc.transition(siteId2, methodId, 'eligible', meth.owner_agent, { termsUrl: 'https://provider.example/terms', termsVersion: 'v1', termsDate: '2026-12-01', evidence: { eligibility_notes: 'checked against provider policy' } });
  if (meth.needs_contract) { const c = await m.wf.createContract(siteId2, { methodId, title: 'Agreement', termsVersion: 'v1', documentRef: 'drive://contract' }, OWNER); await m.wf.recordContractSigned(c, OWNER); }
  const fee = meth.takes_fee ? { feeDisclosure: 'Provider keeps 32% revenue share', feeAcknowledgedBy: OWNER } : {};
  await m.svc.transition(siteId2, methodId, 'approved', OWNER, fee);
  await m.svc.transition(siteId2, methodId, 'active', OWNER, meth.needs_external_account ? { credentialsRef: 'vault:' + methodId } : {});
}

test('all 25 methods are registered, match the registry file, and start disabled', async () => {
  const m = await M(); const reg = JSON.parse(readFileSync(new URL('../spec/monetization_registry.json', import.meta.url), 'utf8'));
  const list = await m.svc.listMethods(siteId);
  assert.equal(list.length, 25); assert.equal(reg.length, 25);
  for (const r of reg) { const d = list.find((x: any) => x.id === r.id); assert.ok(d, r.id); assert.equal(d.owner_agent, r.owner); assert.equal(d.gate, r.gate); assert.equal(d.phase, r.phase); assert.equal(d.state, 'disabled'); }
});

for (const n of Array.from({ length: 25 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`)) {
  test(`${n}: lifecycle gates — cannot skip states, needs terms+evidence, owner approval, credentials/contract, fee disclosure`, async () => {
    const m = await M(); const s2 = await setupSite({ unlock: true });
    const meth = await m.db.one(m.db.pool, 'SELECT * FROM monetization_methods WHERE id=$1', [n]);
    await m.svc.ensureActivationRows(s2);
    await assert.rejects(m.svc.transition(s2, n, 'active', OWNER, {}), { code: 'ACT:illegal_transition' });
    await m.svc.transition(s2, n, 'evaluating', meth.owner_agent, {});
    await assert.rejects(m.svc.transition(s2, n, 'eligible', meth.owner_agent, {}), { code: 'ACT:terms_missing' });
    await assert.rejects(m.svc.transition(s2, n, 'eligible', meth.owner_agent, { termsUrl: 'https://p.example/t', termsVersion: 'v1', termsDate: '2026-12-01' }), { code: 'ACT:eligibility_evidence_missing' });
    await m.svc.transition(s2, n, 'eligible', meth.owner_agent, { termsUrl: 'https://p.example/t', termsVersion: 'v1', termsDate: '2026-12-01', evidence: { eligibility_notes: 'ok' } });
    await assert.rejects(m.svc.transition(s2, n, 'approved', meth.owner_agent, {}), { code: 'ACT:owner_approval_missing' });
    if (meth.takes_fee) await assert.rejects(m.svc.transition(s2, n, 'approved', OWNER, {}), { code: 'ACT:fee_disclosure_not_acknowledged' });
    await m.svc.transition(s2, n, 'approved', OWNER, meth.takes_fee ? { feeDisclosure: 'Provider keeps 32%', feeAcknowledgedBy: OWNER } : {});
    if (meth.needs_contract) await assert.rejects(m.svc.transition(s2, n, 'active', OWNER, meth.needs_external_account ? { credentialsRef: 'v' } : {}), { code: 'ACT:signed_contract_missing' });
    if (meth.needs_contract) { const c = await m.wf.createContract(s2, { methodId: n, title: 'A', termsVersion: 'v1', documentRef: 'drive://x' }, OWNER); await m.wf.recordContractSigned(c, OWNER); }
    if (meth.needs_external_account) await assert.rejects(m.svc.transition(s2, n, 'active', OWNER, {}), { code: 'ACT:credentials_missing' });
    await m.svc.transition(s2, n, 'active', OWNER, meth.needs_external_account ? { credentialsRef: 'vault:x' } : {});
    // wrong agent cannot drive someone else's method
    const other = meth.owner_agent === 'B05' ? 'B04' : 'B05';
    await assert.rejects(m.svc.transition(s2, n, 'paused', other, {}), { code: 'ACT:agent_not_owner_of_method' });
    // fixture transaction accepted when authorised; same transaction key never double counts
    const row = { external_key: `fx-${n}-1`, earned_on: '2026-12-01', currency: 'INR', gross: '100.00', fees: '20.00', status: 'estimated' };
    const r1 = await m.svc.importRevenue(s2, n, 'fixture', [row], OWNER, true); assert.equal(r1.inserted, 1);
    const r2 = await m.svc.importRevenue(s2, n, 'fixture', [row], OWNER, true); assert.equal(r2.duplicates, 1);
    // kill switch pauses every active method immediately
    await m.em.setKillSwitch(true, OWNER, 'drill');
    const st = await m.db.one(m.db.pool, 'SELECT state FROM monetization_activation WHERE site_id=$1 AND method_id=$2', [s2, n]); assert.equal(st.state, 'paused');
    await m.em.setKillSwitch(false, OWNER, 'resume');
  });
}

test('revenue: non-demo revenue is refused for a disabled method; blocked state is explicit', async () => {
  const m = await M(); await m.svc.ensureActivationRows(siteId);
  const r = await m.svc.importRevenue(siteId, 'M01', 'adsense', [{ external_key: 'k1', earned_on: '2026-12-01', currency: 'INR', gross: '10', status: 'final' }], OWNER, false);
  assert.equal(r.inserted, 0); assert.match(r.rejected[0].reason, /REV:method_not_authorized/);
});

test('revenue ledger: estimated→final→paid, stale estimates ignored, refunds, FX evidence, payout reconciliation, no double counting', async () => {
  const m = await M(); const s = await setupSite(); await activate('M01', s);
  const row = (o: any = {}) => ({ external_key: 'tx-1', earned_on: '2026-12-02', currency: 'USD', gross: '10.00', fees: '3.20', fx_inr: '84.5', fx_source: 'RBI reference 2026-12-02', status: 'estimated', ...o });
  assert.equal((await m.svc.importRevenue(s, 'M01', 'adsense', [row()], 'B10')).inserted, 1);
  assert.equal((await m.svc.importRevenue(s, 'M01', 'adsense', [row({ status: 'final', gross: '10.50' })], 'B10')).updated, 1);
  assert.equal((await m.svc.importRevenue(s, 'M01', 'adsense', [row()], 'B10')).ignored_stale_estimate, 1, 'older estimated copy must not overwrite final');
  assert.match((await m.svc.importRevenue(s, 'M01', 'adsense', [row({ external_key: 'tx-2', fx_inr: undefined, fx_source: undefined })], 'B10')).rejected[0].reason, /fx_inr/);
  const sum1 = await m.svc.revenueSummary(s);
  assert.equal(sum1.entries, 1); assert.equal(Number(sum1.net).toFixed(2), ((10.5 - 3.2) * 84.5).toFixed(2));
  const e = await m.db.one(m.db.pool, `SELECT id FROM revenue_entries WHERE site_id=$1`, [s]);
  await m.svc.recordRefund(s, e.id, '1.00', OWNER);
  assert.equal(Number((await m.svc.revenueSummary(s)).net).toFixed(2), ((10.5 - 3.2 - 1) * 84.5).toFixed(2));
  const bad = await m.svc.reconcilePayout(s, { provider: 'adsense', periodStart: '2026-12-01', periodEnd: '2026-12-31', currency: 'USD', received: '5.00', paidOn: '2026-12-21', reference: 'P-1' }, OWNER);
  assert.equal(bad.reconciled, false);
  const good = await m.svc.reconcilePayout(s, { provider: 'adsense', periodStart: '2026-12-01', periodEnd: '2026-12-31', currency: 'USD', received: '6.30', paidOn: '2026-12-21', reference: 'P-2' }, OWNER);
  assert.equal(good.reconciled, true);
  assert.equal((await m.db.one(m.db.pool, `SELECT status FROM revenue_entries WHERE site_id=$1`, [s])).status, 'paid');
  await assert.rejects(m.db.pool.query(`UPDATE revenue_entries SET status='estimated' WHERE site_id=$1`, [s]), /REV:/);
  // RPM is unavailable (null) with no pageviews; never zero-filled
  assert.equal((await m.svc.revenueSummary(s)).ad_rpm.value, null);
  await m.db.pool.query(`INSERT INTO daily_metrics(site_id,day,locale,channel,pageviews,source) VALUES ($1,'2026-12-02','en','search',1000,'first_party')`, [s]);
  const rpm = (await m.svc.revenueSummary(s)).ad_rpm; assert.match(rpm.basis, /proxy/); assert.ok(Number(rpm.value) > 0);
  // demo data is separate from live data
  await m.svc.importRevenue(s, 'M01', 'demo', [{ external_key: 'd1', earned_on: '2026-12-02', currency: 'INR', gross: '999', status: 'final' }], OWNER, true);
  assert.equal((await m.svc.revenueSummary(s)).entries, 1); assert.equal((await m.svc.revenueSummary(s, { demo: true })).entries, 1);
  const csv = await m.svc.exportCsv(s); assert.match(csv.split('\n')[0], /^earned_on,/);
});

test('CSV export neutralises formula injection and CSV parser handles quotes', async () => {
  const m = await M(); const rows = m.svc.parseCsv('external_key,gross\n"=HYPERLINK(""x"")",1\n');
  assert.equal(rows[0].external_key, '=HYPERLINK("x")');
  const s = await setupSite(); await m.svc.ensureActivationRows(s);
  await m.svc.importRevenue(s, 'M01', 'x', [{ external_key: '=1+1', earned_on: '2026-12-01', currency: 'INR', gross: '1', status: 'final' }], OWNER, true);
  assert.match(await m.svc.exportCsv(s, { demo: true }), /'=1\+1/);
});

test('ads: placements need an ACTIVE method, approved creative for direct ads, no custom interstitials, reserved height', async () => {
  const m = await M(); const s = await setupSite(); await m.svc.ensureActivationRows(s);
  const p = await m.wf.createPlacement(s, { methodId: 'M01', slotKey: 'top', format: 'display', position: 'header', network: 'adsense', reservedHeightPx: 250 }, 'B10');
  await assert.rejects(m.wf.setPlacementEnabled(p, true, 'B10'), { code: 'ACT:owner_approval_missing' });
  await assert.rejects(m.wf.setPlacementEnabled(p, true, OWNER), { code: 'AD:method_not_active' });
  await assert.rejects(m.wf.createPlacement(s, { methodId: 'M07', slotKey: 'x', format: 'interstitial', position: 'header', network: 'custom', reservedHeightPx: 300 }, 'B10'), { code: 'AD:custom_interstitials_forbidden' });
  await assert.rejects(m.wf.createPlacement(s, { methodId: 'M01', slotKey: 'tall', format: 'display', position: 'header', network: 'adsense', reservedHeightPx: 5 }, 'B10'));
  await activate('M01', s); await m.wf.setPlacementEnabled(p, true, OWNER);
  await activate('M04', s);
  const p4 = await m.wf.createPlacement(s, { methodId: 'M04', slotKey: 'banner', format: 'banner', position: 'sidebar', network: 'direct', reservedHeightPx: 250 }, 'B10');
  await assert.rejects(m.wf.setPlacementEnabled(p4, true, OWNER), { code: 'AD:approved_creative_required' });
});

test('affiliate: only owner-approved programs on active methods; rel=sponsored enforced; broken links auto-deactivate; disclosure text exists', async () => {
  const m = await M(); const s = await setupSite(); await m.svc.ensureActivationRows(s);
  const prog = await m.wf.createProgram(s, { methodId: 'M12', name: 'Acme SaaS', termsUrl: 'https://acme.example/aff' }, 'B11');
  await assert.rejects(m.wf.addLink(prog, { label: 'Acme', url: 'http://insecure.example' }));
  const l = await m.wf.addLink(prog, { label: 'Acme', url: `${base}/ok` }).catch(() => null);
  assert.equal(l, null, 'https only');
  await m.db.pool.query(`ALTER TABLE affiliate_links DROP CONSTRAINT IF EXISTS affiliate_links_url_check`);   // test-only: allow http loopback mock
  const l2 = await m.wf.addLink(prog, { label: 'Acme', url: `${base}/ok` });
  await assert.rejects(m.wf.setLinkActive(l2, true, 'B11'), { code: 'AFF:program_not_approved' });
  await m.wf.approveProgram(prog, OWNER);
  await assert.rejects(m.wf.setLinkActive(l2, true, 'B11'), { code: 'AFF:method_not_active' });
  await activate('M12', s); await m.wf.setLinkActive(l2, true, 'B11');
  assert.equal((await m.db.one(m.db.pool, 'SELECT rel FROM affiliate_links WHERE id=$1', [l2])).rel, 'sponsored nofollow noopener');
  const l3 = await m.wf.addLink(prog, { label: 'Dead', url: `${base}/gone` });
  const res = await m.wf.checkLinks(s, T.loopback); assert.equal(res.ok, 1); assert.equal(res.broken, 1);
  await assert.rejects(m.wf.setLinkActive(l3, true, 'B11'), { code: 'AFF:link_unhealthy' });
  assert.match(m.wf.AFFILIATE_DISCLOSURE, /affiliate links/);
});

test('B2B leads need explicit consent and an owner-approved recipient; erasure supported', async () => {
  const m = await M(); const s = await setupSite();
  await assert.rejects(m.wf.captureLead(s, { name: 'A', email: 'a@b.co', need: 'x', consent: false, consentText: 't', consentVersion: 'v1' }), { code: 'LEAD:consent_required' });
  const id = await m.wf.captureLead(s, { name: 'Asha', email: 'asha@corp.example', need: 'Data labelling', consent: true, consentText: 'I agree to share my details with approved partners', consentVersion: 'v1' });
  const org = await m.wf.addOrg({ name: 'Partner Co', kind: 'recipient' });
  await assert.rejects(m.wf.shareLead(id, org.id, 'B11'), { code: 'ACT:owner_approval_missing' });
  await m.wf.shareLead(id, org.id, OWNER);
  await m.wf.eraseLead(id, OWNER); assert.equal((await m.db.one(m.db.pool, 'SELECT status,name FROM b2b_leads WHERE id=$1', [id])).name, '[erased]');
});

test('sponsorship: paid label, signed contract, independent verdict (M16), issuer verification (M17), published labelled article (delivery)', async () => {
  const m = await M(); const s = await setupSite(); await activate('M15', s); await activate('M16', s); await activate('M17', s);
  const org = await m.wf.addOrg({ name: 'Sponsor Ltd', kind: 'sponsor' });
  const o15 = await m.wf.createOrder(s, { methodId: 'M15', orgId: org.id }, 'B01');
  await assert.rejects(m.wf.advanceOrder(o15, 'in_production', OWNER), { code: 'SPN:signed_contract_required' });
  const c = await m.wf.createContract(s, { methodId: 'M15', orgId: org.id, title: 'SOW', termsVersion: 'v1', documentRef: 'drive://sow' }, OWNER);
  await m.db.pool.query('UPDATE sponsorship_orders SET contract_id=$2 WHERE id=$1', [o15, c]);
  await assert.rejects(m.wf.advanceOrder(o15, 'in_production', OWNER), { code: 'SPN:contract_not_signed_or_approved' });
  await m.wf.recordContractSigned(c, OWNER);
  await assert.rejects(m.wf.advanceOrder(o15, 'in_production', OWNER), { code: 'SPN:paid_label_required' });
  await m.wf.advanceOrder(o15, 'in_production', OWNER, { labelText: 'Sponsored content' });
  await assert.rejects(m.wf.advanceOrder(o15, 'delivered', OWNER, { articleId: (await m.db.one(m.db.pool, `INSERT INTO articles(site_id,locale,slug,category,kind) VALUES ($1,'en','spons','ai','sponsored') RETURNING id`, [s])).id }), { code: 'SPN:published_labeled_article_required' });
  const o16 = await m.wf.createOrder(s, { methodId: 'M16', contractId: c, orgId: org.id, labelText: 'Sponsored review' }, 'B07');
  await assert.rejects(m.wf.advanceOrder(o16, 'in_review', 'B07'), { code: 'SPN:independent_verdict_attestation_required' });
  await m.wf.advanceOrder(o16, 'in_review', 'B07', { independentVerdictAttested: true });
  const o17 = await m.wf.createOrder(s, { methodId: 'M17', labelText: 'Press release - supplied by issuer' }, 'B01');
  await assert.rejects(m.wf.advanceOrder(o17, 'in_production', 'B01'), { code: 'SPN:issuer_verification_required' });
  await m.wf.advanceOrder(o17, 'in_production', 'B01', { issuerVerifiedBy: 'B04', issuerEvidence: { domain: 'issuer.example', checked: true } });
});

test('newsletter: double opt-in, token-hashed, unsubscribe works, only confirmed exported, sponsored issue needs agreed order + label', async () => {
  const m = await M(); const s = await setupSite();
  const a = await m.wf.subscribe(s, 'reader@example.com', 'en', 'I agree to receive the newsletter');
  assert.equal(a.status, 'pending'); assert.equal((await m.wf.exportSubscribers(s)).length, 0);
  assert.equal(await m.wf.confirmSubscription('bogus'), false);
  assert.equal(await m.wf.confirmSubscription(a.confirmToken), true); assert.equal((await m.wf.exportSubscribers(s)).length, 1);
  const raw = await m.db.one(m.db.pool, 'SELECT confirm_token_hash FROM subscribers WHERE site_id=$1', [s]); assert.notEqual(raw.confirm_token_hash, a.confirmToken);
  assert.equal(await m.wf.unsubscribe(a.unsubToken), true); assert.equal((await m.wf.exportSubscribers(s)).length, 0);
  const issue = await m.wf.draftIssue(s, 'Weekly', 'Body without label', (await m.db.one(m.db.pool, `INSERT INTO sponsorship_orders(site_id,method_id,status) VALUES ($1,'M15','draft') RETURNING id`, [s])).id);
  await assert.rejects(m.wf.approveIssue(issue, OWNER), /sponsor order not agreed/);
});

test('jobs: fee-charging listings are rejected; verification requires domain match + live source listing', async () => {
  const m = await M(); const s = await setupSite();
  await assert.rejects(m.wf.submitJob(s, { employerName: 'X', employerDomain: 'x.example', contactEmail: 'h@x.example', title: 'Data Entry', location: 'Remote', applyUrl: 'https://x.example/j', description: 'Pay a registration fee to apply' }), /charge applicants/);
  const host = new URL(base).hostname;
  const good = await m.wf.submitJob(s, { employerName: 'Acme', employerDomain: host, contactEmail: 'hr@acme.example', title: 'Senior Data Engineer', location: 'Bengaluru', applyUrl: `${base}/job`, description: 'Build pipelines.' }).catch((e) => e);
  assert.ok(!(good instanceof Error) || /https|check/i.test(good.message));
  await m.db.pool.query(`ALTER TABLE job_submissions DROP CONSTRAINT IF EXISTS job_submissions_apply_url_check`);
  const id = await m.wf.submitJob(s, { employerName: 'Acme', employerDomain: host, contactEmail: 'hr@acme.example', title: 'Senior Data Engineer', location: 'Bengaluru', applyUrl: `${base}/job`, description: 'Build pipelines.' });
  const v = await m.wf.verifyJob(id, 'B07', T.loopback); assert.equal(v.pass, true);
  const bad = await m.wf.submitJob(s, { employerName: 'Fake', employerDomain: 'legit.example', contactEmail: 'a@b.co', title: 'Senior Data Engineer', location: 'x', applyUrl: `${base}/job`, description: 'Build.' });
  const vb = await m.wf.verifyJob(bad, 'B07', T.loopback); assert.equal(vb.pass, false);
  await assert.rejects(m.db.pool.query(`UPDATE job_submissions SET status='published' WHERE id=$1`, [bad]), /JOB:/);
});

test('membership + products + courses + licensing workflows enforce their gates; no card data; refunds invalidate download tokens', async () => {
  const m = await M(); const s = await setupSite(); await m.svc.ensureActivationRows(s);
  const plan = await m.wf.createPlan(s, { name: 'Pro', priceInr: '499', interval: 'month', entitlements: ['no-ads', 'reports'], cancellationTerms: 'Cancel anytime from your account' });
  await assert.rejects(m.wf.setPlanActive(plan, true, OWNER), { code: 'ACT:method_not_active' });
  await activate('M21', s); await m.wf.setPlanActive(plan, true, OWNER);
  const mem = await m.wf.startMembership(plan, 'fan@example.com', 'sandbox'); assert.ok(await m.wf.hasEntitlement('fan@example.com', s, 'reports'));
  await m.wf.cancelMembership(mem); assert.equal(await m.wf.hasEntitlement('fan@example.com', s, 'reports'), false);
  await assert.rejects(m.db.pool.query(`INSERT INTO members(site_id,plan_id,email,payment_mode) VALUES ($1,$2,'x@y.co','card')`, [s, plan]));
  for (const mid of ['M22', 'M23', 'M24']) await activate(mid, s);
  const rep = await m.wf.createProduct(s, { methodId: 'M22', slug: 'ai-jobs-2026', title: 'AI Jobs Report', description: 'd', priceInr: '999' });
  await assert.rejects(m.wf.setProductStatus(rep, 'published', OWNER), { code: 'PRD:originality_evidence_required' });
  const rep2 = await m.wf.createProduct(s, { methodId: 'M22', slug: 'ai-jobs-2027', title: 'AI Jobs Report 2', description: 'd', priceInr: '999', originality: { original_work_attestation: 'by owner' }, licenseTerms: 'single user', refundTerms: '7 days', previewText: 'x'.repeat(60), fileBytes: Buffer.from('pdf') });
  await m.wf.setProductStatus(rep2, 'published', OWNER);
  const ord = await m.wf.placeOrder(rep2, 'buyer@example.com', 'sandbox');
  await assert.rejects(m.wf.fulfillOrder(ord), /not paid/); await m.wf.markOrderPaid(ord, OWNER, 'sandbox-1');
  const { downloadToken } = await m.wf.fulfillOrder(ord); assert.equal(await m.wf.redeemDownload(downloadToken), rep2);
  await m.wf.refundOrder(ord, OWNER); assert.equal(await m.wf.redeemDownload(downloadToken), undefined);
  const course = await m.wf.createProduct(s, { methodId: 'M24', slug: 'c1', title: 'Course', description: 'd', priceInr: '1999', originality: { original_work_attestation: 'x' }, refundTerms: '7 days' });
  await assert.rejects(m.wf.setProductStatus(course, 'published', OWNER), { code: 'PRD:learning_claims_required' });
  // licensing
  await activate('M25', s);
  const org = await m.wf.addOrg({ name: 'Licensee', kind: 'licensee' });
  const r1 = await m.wf.addRights(s, { rightsHolder: 'Third party', origin: 'licensed_in', proofRef: 'inv-1' });
  const g1 = await m.wf.createGrant(s, { rightsId: r1, licenseeOrgId: org.id, scope: 'web', startsOn: '2026-12-10' });
  await assert.rejects(m.wf.activateGrant(g1, OWNER), { code: 'LIC:cannot_sublicense_licensed_in_work' });
  const r2 = await m.wf.addRights(s, { rightsHolder: 'Example Rights Holder', origin: 'original', proofRef: 'own' });
  const g2 = await m.wf.createGrant(s, { rightsId: r2, licenseeOrgId: org.id, scope: 'web', startsOn: '2026-12-10' });
  await assert.rejects(m.wf.activateGrant(g2, OWNER), { code: 'LIC:signed_license_agreement_required' });
  const ct = await m.wf.createContract(s, { methodId: 'M25', orgId: org.id, title: 'Licence', termsVersion: 'v1', documentRef: 'x' }, OWNER); await m.wf.recordContractSigned(ct, OWNER);
  await m.db.pool.query('UPDATE license_grants SET contract_id=$2 WHERE id=$1', [g2, ct]); await m.wf.activateGrant(g2, OWNER);
});

test('media kit uses measured data only and reports unavailable metrics honestly', async () => {
  const m = await M(); const s = await setupSite(); const kit = await m.wf.mediaKit(s);
  assert.equal(kit.traffic_30d.available, false); assert.equal(kit.audience_demographics.available, false);
});

test('CRM public inquiry: validated, spam flagged, never auto-replied', async () => {
  const m = await M(); const s = await setupSite();
  await assert.rejects(m.wf.submitInquiry(s, { name: 'A', email: 'bad', message: 'short' }));
  const ok = await m.wf.submitInquiry(s, { name: 'Brand', email: 'b@brand.example', message: 'We would like to discuss a sponsorship.' }); assert.equal(ok.status, 'new');
  const sp = await m.wf.submitInquiry(s, { name: 'Bot', email: 'b@bot.example', message: 'cheap casino http://a.example http://b.example http://c.example' }); assert.equal(sp.status, 'spam');
});
