import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, type Ctx, goodBody, SRC_A } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';

let ctx: Ctx; let siteId: string;
const M = async () => ({ db: await import('../src/db.ts'), qc: await import('../src/qc/engine.ts'), rel: await import('../src/publish/release.ts'), fc: await import('../src/agents/factcheck.ts'), cms: await import('../src/publish/cms.ts'), em: await import('../src/core/emergency.ts') });
before(async () => { ctx = await bootstrap(); siteId = await setupSite(); });
after(async () => { await ctx.cleanup(); });

async function passing(over: Record<string, any> = {}) {
  const m = await M(); const d = await draft(siteId, over);
  await m.fc.verifyClaims(d.revisionId);
  const q = await m.qc.auditRevision(d.revisionId);
  return { ...d, q, m };
}

test('a well-formed, verified, independently audited revision scores >= 95 and releases', async () => {
  const { revisionId, q, m } = await passing();
  assert.equal(q.hardBlocks.length, 0, JSON.stringify(q.hardBlocks) + JSON.stringify(q.warnings));
  assert.ok(q.score >= 95, `score ${q.score} ${JSON.stringify(q.subscores)} ${q.warnings}`);
  assert.equal(q.decision, 'approve');
  const id = await m.rel.requestRelease(revisionId, q.reviewId, 'B01');
  assert.ok(id);
  const again = await m.rel.requestRelease(revisionId, q.reviewId, 'B01');
  assert.equal(again, id, 'idempotent');
});

test('unverified claim -> hard block, rejected by QC and refused by the DB gate', async () => {
  const m = await M(); const d = await draft(siteId, { title: 'Unverified Claims Should Never Reach Readers Online' });
  const q = await m.qc.auditRevision(d.revisionId);       // no fact-check run
  assert.equal(q.decision, 'reject');
  assert.ok(q.hardBlocks.some((h) => h.code === 'unsupported_material_claim'));
  await assert.rejects(m.rel.requestRelease(d.revisionId, q.reviewId, 'B01'), { code: 'GATE:review_rejected' });
});

test('score 94 is rejected, 95 accepted (boundary) at the database gate', async () => {
  const m = await M(); const d = await draft(siteId, { title: 'Boundary Scores Decide Release Readiness Fairly' });
  await m.fc.verifyClaims(d.revisionId);
  const rev = await m.db.one(m.db.pool, 'SELECT content_hash FROM revisions WHERE id=$1', [d.revisionId]);
  const mk = async (score: number, hard = false) => (await m.db.one(m.db.pool, `INSERT INTO reviews(revision_id,reviewer,kind,decision,score,hard_block,policy_version,content_hash,evidence) VALUES ($1,'B07','qc','approve',$2,$3,'pol-2026-12-v1',$4,'{"checks_run":["x"]}') RETURNING id`, [d.revisionId, score, hard, rev.content_hash])).id;
  await assert.rejects(m.rel.requestRelease(d.revisionId, await mk(94), 'B01'), { code: 'GATE:score_below_threshold' });
  await assert.rejects(m.rel.requestRelease(d.revisionId, await mk(100, true), 'B01'), { code: 'GATE:hard_block' });
  assert.ok(await m.rel.requestRelease(d.revisionId, await mk(95), 'B01'));
});

test('stale hash, self-review, non-auditor reviewer, missing evidence, wrong policy are all refused', async () => {
  const m = await M(); const d = await draft(siteId, { title: 'Review Identity And Freshness Rules Are Enforced' });
  await m.fc.verifyClaims(d.revisionId);
  const ins = (reviewer: string, hash: string, policy = 'pol-2026-12-v1', ev = '{"checks_run":["x"]}') => m.db.one(m.db.pool, `INSERT INTO reviews(revision_id,reviewer,kind,decision,score,hard_block,policy_version,content_hash,evidence) VALUES ($1,$2,'qc','approve',99,false,$3,$4,$5) RETURNING id`, [d.revisionId, reviewer, policy, hash, ev]);
  const good = (await m.db.one(m.db.pool, 'SELECT content_hash h FROM revisions WHERE id=$1', [d.revisionId])).h;
  await assert.rejects(m.rel.requestRelease(d.revisionId, (await ins('B07', 'deadbeef')).id, 'x'), { code: 'GATE:stale_hash' });
  await assert.rejects(m.rel.requestRelease(d.revisionId, (await ins('B05', good)).id, 'x'), { code: 'GATE:self_review' });
  await assert.rejects(m.rel.requestRelease(d.revisionId, (await ins('B04', good)).id, 'x'), { code: 'GATE:reviewer_not_independent_auditor' });
  await assert.rejects(m.rel.requestRelease(d.revisionId, (await ins('B07', good, 'pol-old')).id, 'x'), { code: 'GATE:policy_version_mismatch' });
  await assert.rejects(m.rel.requestRelease(d.revisionId, (await ins('B07', good, 'pol-2026-12-v1', '{}')).id, 'x'), { code: 'GATE:missing_review_evidence' });
});

test('editing creates a new revision: old approval can no longer release (any edit invalidates approval)', async () => {
  const m = await M(); const first = await draft(siteId, { title: 'Editing Invalidates Approval By Design And Test' });
  await m.fc.verifyClaims(first.revisionId); const q1 = await m.qc.auditRevision(first.revisionId);
  const { createRevision } = await import('../src/content.ts');
  const second = await createRevision({ siteId, articleId: first.articleId, locale: 'en', category: 'software', authorAgent: 'B05', title: 'Editing Invalidates Approval By Design And Test', summary: 'A practical, evidence based approach for small teams to pilot, assess and adopt open source software without nasty surprises.', bodyHtml: (await import('./helpers.ts')).goodBody() + '<p>An extra sentence changes the hash.</p>', claims: [] });
  assert.notEqual(second.hash, first.hash);
  await assert.rejects(m.rel.requestRelease(first.revisionId, q1.reviewId, 'x'), { code: 'GATE:stale_revision' });
  await assert.rejects(m.db.pool.query(`UPDATE revisions SET body='tampered' WHERE id=$1`, [first.revisionId]), /immutable/);
});

test('kill switch and site pause stop releases; owner can resume', async () => {
  const m = await M(); const { revisionId, q } = await passing({ title: 'Emergency Controls Must Stop Every Release Path' });
  await m.em.setKillSwitch(true, 'owner:test', 'drill');
  await assert.rejects(m.rel.requestRelease(revisionId, q.reviewId, 'B01'), { code: 'GATE:kill_switch_active' });
  await assert.rejects(m.em.setKillSwitch(false, 'B01', 'no'), /only the owner/);
  await m.em.setKillSwitch(false, 'owner:test', 'resume');
  await m.em.setSitePause(siteId, true, 'owner:test', 'drill');
  await assert.rejects(m.rel.requestRelease(revisionId, q.reviewId, 'B01'), { code: 'GATE:site_paused' });
  await m.em.setSitePause(siteId, false, 'owner:test', 'resume');
  assert.ok(await m.rel.requestRelease(revisionId, q.reviewId, 'B01'));
});

test('sensitive topics need an owner review; direct release inserts are impossible', async () => {
  const m = await M(); const { revisionId, q } = await passing({ title: 'Understanding Mutual Fund Fees In Plain Language', sensitive: 'financial' });
  await assert.rejects(m.rel.requestRelease(revisionId, q.reviewId, 'B01'), { code: 'GATE:sensitive_requires_owner_review' });
  const ow = await m.rel.ownerReview(revisionId, 'owner:abc', 'approve', 'reviewed');
  assert.ok(await m.rel.requestRelease(revisionId, q.reviewId, 'B01', ow));
  await assert.rejects(m.db.pool.query(`INSERT INTO releases(revision_id,review_id,status,idempotency_key) VALUES ($1,$2,'approved','forge')`, [revisionId, q.reviewId]), /release_revision/);
});

test('publish: duplicate queue messages and CMS ambiguity never create duplicate posts', async () => {
  const m = await M(); const { revisionId, q } = await passing({ title: 'Publishing Must Be Idempotent Under Retries And Timeouts' });
  const relId = await m.rel.requestRelease(revisionId, q.reviewId, 'B01');
  let creates = 0; let posts = new Map<string, any>();
  const flaky = { name: 'flaky', async publish(p: any) { creates++; posts.set(p.idempotencyKey, { cmsId: 'p1', canonicalUrl: p.canonicalUrl }); throw new Error('timeout after create'); }, async find(p: any) { return posts.get(p.idempotencyKey) ?? null; }, async unpublish() {} };
  const out = await m.rel.publishRelease(relId, flaky as any);       // ambiguous -> reconciled via find()
  assert.equal(out.status, 'published'); assert.equal(creates, 1);
  const again = await m.rel.publishRelease(relId, flaky as any);     // duplicate message
  assert.equal(again.status, 'published'); assert.equal(creates, 1);
  const pub = await m.db.one(m.db.pool, `SELECT count(*)::int n FROM public_articles WHERE revision_id=$1`, [revisionId]);
  assert.equal(pub.n, 1);
});

test('padding: an article that repeats its own sentences cannot reach 95 (QC self-repetition check)', async () => {
  const m = await M(); const s = 'Small teams should run a short pilot with a clear success measure before adopting any tool.';
  const body = `<h2>One</h2><p>${Array(30).fill(s).join(' ')}</p><h2>Two</h2><p>${Array(30).fill(s).join(' ')}</p><h2>Three</h2><p>${Array(30).fill(s).join(' ')}</p>`;
  const d = await draft(siteId, { title: 'Padded Articles Must Not Pass Editorial Review', bodyHtml: body });
  await m.fc.verifyClaims(d.revisionId); const q = await m.qc.auditRevision(d.revisionId);
  assert.ok(q.score < 95, `score ${q.score}`); assert.ok(q.warnings.some((w: string) => /repeated sentences/.test(w)));
});

test('A10 anti-slop: unsourced statistics, missing original value, and boilerplate are rejected', async () => {
  const m = await M();
  const stat = await draft(siteId, { title: 'Unsourced Numbers Never Reach Readers', bodyHtml: goodBody().replace('</p>', ' Adoption grew 73% last year and saves ₹4,50,000 per team.</p>') });
  await m.fc.verifyClaims(stat.revisionId); const q1 = await m.qc.auditRevision(stat.revisionId);
  assert.ok(q1.hardBlocks.some((h) => h.code === 'unsourced_statistic'), JSON.stringify(q1.hardBlocks));
  const noval = await draft(siteId, { title: 'Articles Without Original Value Are Blocked', valueEvidence: null });
  await m.fc.verifyClaims(noval.revisionId); const q2 = await m.qc.auditRevision(noval.revisionId);
  assert.ok(q2.hardBlocks.some((h) => h.code === 'no_original_value'));
  const single = await draft(siteId, { title: 'Synthesis Needs Independent Sources Always', valueEvidence: { type: 'synthesis', source_urls: [SRC_A], question: 'What does one source say?' } });
  await m.fc.verifyClaims(single.revisionId); const q3 = await m.qc.auditRevision(single.revisionId);
  assert.ok(q3.hardBlocks.some((h) => h.code === 'no_original_value' && /two independent/.test(h.detail)));
  const fake = await draft(siteId, { title: 'First Hand Claims Need Real Evidence', valueEvidence: { type: 'first_hand', evidence_ref: 'we tested it' } });
  await m.fc.verifyClaims(fake.revisionId); const q4 = await m.qc.auditRevision(fake.revisionId);
  assert.ok(q4.hardBlocks.some((h) => h.code === 'no_original_value' && /first-hand/.test(h.detail)));
  const slop = "In today's fast-paced world, it is important to note that this game-changer will unlock the power of teams. ";
  const filler = await draft(siteId, { title: 'Boilerplate Phrasing Loses Points Heavily', bodyHtml: goodBody().replace(/<p>/g, `<p>${slop}`) });
  await m.fc.verifyClaims(filler.revisionId); const q5 = await m.qc.auditRevision(filler.revisionId);
  assert.ok(q5.score < 95 && q5.warnings.some((w: string) => /boilerplate/.test(w)), `${q5.score} ${q5.warnings}`);
});
test('DB gate: no original value evidence can never be released, even with a forged 100 review', async () => {
  const m = await M(); const d = await draft(siteId, { title: 'Forged Reviews Cannot Bypass Value Evidence', valueEvidence: null });
  await m.fc.verifyClaims(d.revisionId);
  const rev = await m.db.one(m.db.pool, 'SELECT content_hash FROM revisions WHERE id=$1', [d.revisionId]);
  const r = await m.db.one(m.db.pool, `INSERT INTO reviews(revision_id,reviewer,kind,decision,score,hard_block,policy_version,content_hash,evidence) VALUES ($1,'B07','qc','approve',100,false,'pol-2026-12-v1',$2,'{"checks_run":["x"]}') RETURNING id`, [d.revisionId, rev.content_hash]);
  await assert.rejects(m.rel.requestRelease(d.revisionId, r.id, 'B01'), { code: 'GATE:no_original_value_evidence' });
});
test('A10 positive case: a statistic that appears in a verified, sourced claim is allowed', async () => {
  const m = await M();
  const body = goodBody().replace('</p>', ' The guide recommends a four week pilot, and the report covered teams with fewer than fifty staff.</p>');
  const d = await draft(siteId, { title: 'Sourced Figures Are Fine When Verified', bodyHtml: body.replace('four week', '4 week').replace('</p>', ' Pilots ran 4 times longer in practice.</p>') });
  await m.fc.verifyClaims(d.revisionId); const q = await m.qc.auditRevision(d.revisionId);
  assert.ok(q.hardBlocks.some((h) => h.code === 'unsourced_statistic'), '"4 times" is not in any claim');
  const { upsertSource } = await import('../src/content.ts'); const SRC_C = 'https://example.com/pilot-outcomes';
  await upsertSource(m.db.pool, { url: SRC_C, title: 'Pilot outcomes', publishedAt: new Date(Date.now() - 10 * 864e5), excerpt: 'About 60% of pilots in the guide were judged successful by the teams that ran them, according to the follow-up survey.' });
  const ok = await draft(siteId, { title: 'Verified Percentages Pass The Statistic Check', bodyHtml: goodBody().replace('</p>', ' Roughly 60% of pilots in the guide were judged successful.</p>'),
    claims: [{ text: 'The guide recommends a four week pilot with a defined success measure before an organisation commits to an open source tool', sourceUrls: [SRC_A] }, { text: 'The report found maintainer responsiveness and documented data export formats were the strongest predictors of successful migrations', sourceUrls: ['https://example.net/small-team-tooling-report'] }, { text: 'About 60% of pilots in the guide were judged successful', sourceUrls: [SRC_C] }] });
  await m.fc.verifyClaims(ok.revisionId); const q2 = await m.qc.auditRevision(ok.revisionId);
  assert.equal(q2.hardBlocks.length, 0, JSON.stringify(q2.hardBlocks));
});
