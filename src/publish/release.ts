import { pool, one, tx, gateCode } from '../db.ts';
import { audit } from '../core/audit.ts';
import { killSwitch } from '../core/emergency.ts';
import { config } from '../config.ts';
import type { CmsAdapter } from './cms.ts';
import type { Handler } from '../core/outbox.ts';

export class GateError extends Error { code: string; constructor(code: string) { super(code); this.code = code; } }

/** Ask the database gate for a release. All rules live in release_revision() so no caller can bypass them. */
export async function requestRelease(revisionId: string, reviewId: string, actor: string, ownerReviewId: string | null = null) {
  const rev = await one(pool, 'SELECT content_hash FROM revisions WHERE id=$1', [revisionId]);
  if (!rev) throw new GateError('GATE:revision_not_found');
  const idem = `rel:${revisionId}:${rev.content_hash}`;
  try {
    const r = await one(pool, 'SELECT release_revision($1,$2,$3,$4) AS id', [revisionId, reviewId, idem, ownerReviewId]);
    await audit(pool, actor, 'release.approved', { revision_id: revisionId, review_id: reviewId, release_id: r.id });
    return r.id as string;
  } catch (e) {
    const code = gateCode(e);
    await audit(pool, actor, 'release.refused', { revision_id: revisionId, code: code ?? 'unknown' });
    if (code) throw new GateError(code);
    throw e;
  }
}
export async function ownerReview(revisionId: string, ownerId: string, decision: 'approve' | 'reject', note: string) {
  if (!ownerId.startsWith('owner:')) throw new Error('owner identity required');
  const rev = await one(pool, 'SELECT r.content_hash, a.site_id FROM revisions r JOIN articles a ON a.id=r.article_id WHERE r.id=$1', [revisionId]);
  const site = await one(pool, 'SELECT policy_version FROM sites WHERE id=$1', [rev.site_id]);
  const r = await one(pool, `INSERT INTO reviews(revision_id, reviewer, kind, decision, score, hard_block, policy_version, content_hash, evidence) VALUES ($1,$2,'owner',$3,100,false,$4,$5,$6) RETURNING id`,
    [revisionId, ownerId, decision, site.policy_version, rev.content_hash, JSON.stringify({ note, checks_run: ['owner_manual_review'] })]);
  await audit(pool, ownerId, 'owner_review.recorded', { revision_id: revisionId, decision }, rev.site_id);
  return r.id as string;
}

/** B08: publish an approved release through the CMS adapter. Idempotent; ambiguous CMS responses are reconciled before retry. */
export async function publishRelease(releaseId: string, cms: CmsAdapter): Promise<{ status: string; canonicalUrl?: string }> {
  const ctx = await one(pool, `SELECT rel.*, r.title, r.body, r.content_hash, r.article_id, a.slug, a.locale, a.site_id, a.current_revision_id, a.published_revision_id, s.paused, s.domain
    FROM releases rel JOIN revisions r ON r.id=rel.revision_id JOIN articles a ON a.id=r.article_id JOIN sites s ON s.id=a.site_id WHERE rel.id=$1`, [releaseId]);
  if (!ctx) throw new Error('release not found');
  if (ctx.status === 'published') return { status: 'published', canonicalUrl: ctx.canonical_url };       // duplicate queue message
  if ((await killSwitch()).active) throw new GateError('GATE:kill_switch_active');
  if (ctx.paused) throw new GateError('GATE:site_paused');
  if (ctx.current_revision_id !== ctx.revision_id) { await pool.query(`UPDATE releases SET status='failed' WHERE id=$1`, [releaseId]); await audit(pool, 'B08', 'publish.stale_revision', { release_id: releaseId }, ctx.site_id); throw new GateError('GATE:stale_revision'); }
  const canonical = `${(ctx.domain ? `https://${ctx.domain}` : config.siteOrigin)}/${ctx.locale}/${ctx.slug}`;
  const post = { idempotencyKey: ctx.idempotency_key as string, slug: ctx.slug, locale: ctx.locale, title: ctx.title, html: ctx.body, canonicalUrl: canonical };
  await pool.query(`UPDATE releases SET status='publishing' WHERE id=$1 AND status IN ('approved','ambiguous','publishing')`, [releaseId]);
  await pool.query(`UPDATE articles SET state='publishing' WHERE id=$1`, [ctx.article_id]);
  let out: { cmsId: string; canonicalUrl: string };
  try {
    // reconcile first if a previous attempt was ambiguous
    const prior = ctx.status === 'ambiguous' || ctx.status === 'publishing' ? await cms.find(post) : null;
    out = prior ?? await cms.publish(post);
  } catch (e) {
    // ambiguous: the CMS may have created the post. Mark and reconcile; never blindly retry.
    await pool.query(`UPDATE releases SET status='ambiguous' WHERE id=$1`, [releaseId]);
    let found = null;
    try { found = await cms.find(post); } catch { /* still unknown */ }
    if (!found) { await audit(pool, 'B08', 'publish.ambiguous', { release_id: releaseId, error: String((e as Error).message).slice(0, 200) }, ctx.site_id); throw e; }
    out = found;
  }
  await tx(async (c) => {
    const prevRev = ctx.published_revision_id as string | null;
    await c.query(`UPDATE releases SET status='published', cms_id=$2, canonical_url=$3, published_at=now(), receipt=$4 WHERE id=$1`, [releaseId, out.cmsId, out.canonicalUrl, JSON.stringify({ adapter: cms.name, revision_hash: ctx.content_hash, at: new Date().toISOString() })]);
    await c.query(`UPDATE articles SET state='published', published_revision_id=$2 WHERE id=$1`, [ctx.article_id, ctx.revision_id]);
    if (prevRev && prevRev !== ctx.revision_id) {
      await c.query(`UPDATE releases SET status='withdrawn' WHERE revision_id=$1 AND status='published'`, [prevRev]);
      await c.query(`INSERT INTO corrections(article_id, from_revision_id, to_revision_id, note, kind, created_by) VALUES ($1,$2,$3,'Article updated; previous version retained in revision history.','update','B08')`, [ctx.article_id, prevRev, ctx.revision_id]);
    }
    await audit(c, 'B08', 'publish.ok', { release_id: releaseId, cms: cms.name, cms_id: out.cmsId, hash: ctx.content_hash }, ctx.site_id);
  });
  return { status: 'published', canonicalUrl: out.canonicalUrl };
}
export const releaseHandlers = (cms: CmsAdapter): Record<string, Handler> => ({ 'release.publish': async (p) => { await publishRelease(p.release_id, cms); } });

/** Emergency takedown: hide immediately, keep history, record correction note. */
export async function takedown(articleId: string, actor: string, reason: string, cms?: CmsAdapter) {
  const a = await one(pool, `SELECT a.*, rel.cms_id FROM articles a LEFT JOIN releases rel ON rel.revision_id=a.published_revision_id WHERE a.id=$1`, [articleId]);
  await tx(async (c) => {
    await c.query(`UPDATE articles SET state='archived', published_revision_id=NULL WHERE id=$1`, [articleId]);
    await c.query(`UPDATE releases SET status='withdrawn' WHERE revision_id=$1 AND status='published'`, [a.published_revision_id]);
    await c.query(`INSERT INTO corrections(article_id, from_revision_id, note, kind, created_by) VALUES ($1,$2,$3,'takedown',$4)`, [articleId, a.published_revision_id, reason, actor]);
    await audit(c, actor, 'article.takedown', { article_id: articleId, reason }, a.site_id);
  });
  if (cms && a.cms_id) await cms.unpublish(a.cms_id).catch(() => {});
}
/** Roll back to an earlier published revision (history is preserved; previous revision goes live again). */
export async function rollbackTo(articleId: string, revisionId: string, actor: string) {
  await tx(async (c) => {
    const a = await one(c, 'SELECT * FROM articles WHERE id=$1 FOR UPDATE', [articleId]);
    const rel = await one(c, `SELECT id FROM releases WHERE revision_id=$1 AND status IN ('published','withdrawn')`, [revisionId]);
    if (!rel) throw new Error('target revision was never published');
    await c.query(`UPDATE releases SET status='withdrawn' WHERE revision_id=$1 AND status='published'`, [a.published_revision_id]);
    await c.query(`UPDATE releases SET status='published' WHERE id=$1`, [rel.id]);
    await c.query(`UPDATE articles SET published_revision_id=$2, current_revision_id=$2, state='published' WHERE id=$1`, [articleId, revisionId]);
    await c.query(`INSERT INTO corrections(article_id, from_revision_id, to_revision_id, note, kind, created_by) VALUES ($1,$2,$3,'Rolled back to an earlier revision.','correction',$4)`, [articleId, a.published_revision_id, revisionId, actor]);
    await audit(c, actor, 'article.rollback', { article_id: articleId, to: revisionId }, a.site_id);
  });
}

/** A qualified expert's sign-off, recorded by the owner (the expert has no account here). Bound to the exact revision hash. */
export async function recordExpertReview(revisionId: string, ownerId: string, e: { reviewer: string; qualification: string; jurisdiction: string; approved: boolean; notes?: string }) {
  if (!ownerId.startsWith('owner:')) throw new Error('owner identity required');
  if (!e.reviewer.trim() || e.qualification.trim().length < 10 || !e.jurisdiction.trim()) throw new Error('reviewer, qualification evidence and jurisdiction are required');
  const rev = await one(pool, 'SELECT r.content_hash, a.site_id FROM revisions r JOIN articles a ON a.id=r.article_id WHERE r.id=$1', [revisionId]);
  const r = await one(pool, `INSERT INTO expert_reviews(revision_id,reviewer_id,qualification_evidence,jurisdiction,approved,content_hash,notes,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [revisionId, e.reviewer.trim(), e.qualification.trim(), e.jurisdiction.trim(), e.approved, rev.content_hash, e.notes ?? '', ownerId]);
  await audit(pool, ownerId, 'expert_review.recorded', { revision_id: revisionId, approved: e.approved, jurisdiction: e.jurisdiction }, rev.site_id);
  return r.id as string;
}
/** Owner releases a reviewed sensitive revision: latest independent QC review + owner approval (+ expert sign-off enforced by the DB gate). */
export async function releaseReviewed(revisionId: string, ownerId: string) {
  const qc = await one(pool, `SELECT id FROM reviews WHERE revision_id=$1 AND kind='qc' ORDER BY created_at DESC LIMIT 1`, [revisionId]);
  const ow = await one(pool, `SELECT id FROM reviews WHERE revision_id=$1 AND kind='owner' AND decision='approve' ORDER BY created_at DESC LIMIT 1`, [revisionId]);
  if (!qc || !ow) throw new GateError('GATE:reviews_missing');
  return requestRelease(revisionId, qc.id, ownerId, ow.id);
}
