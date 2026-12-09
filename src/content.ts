import { type Q, one, all, tx } from './db.ts';
import { sha256 } from './lib/crypto.ts';
import { sanitizeHtml } from './lib/sanitize.ts';
import { slugify } from './lib/html.ts';
import { audit } from './core/audit.ts';

export interface ClaimIn { text: string; material?: boolean; sourceUrls: string[]; uncertainty?: string }
export interface AssetIn { uri: string; width?: number; height?: number; rightsNote: string; altText: string; isHero?: boolean }
export interface DraftIn {
  siteId: string; locale: string; category: string; kind?: string; slug?: string; translationGroup?: string; demo?: boolean;
  title: string; summary: string; bodyHtml: string; authorAgent: string; sensitive?: string | null; disclosure?: string;
  hasAffiliate?: boolean; isSponsored?: boolean; testEvidence?: unknown; valueEvidence?: ValueEvidence | null; industryId?: string | null; claims: ClaimIn[]; assets?: AssetIn[]; articleId?: string;
}
/** What makes the article worth reading beyond its sources. Checked by QC and by the DB gate; never invented (first_hand needs owner test evidence). */
export type ValueEvidence =
  | { type: 'comparison'; items: { name: string; source_urls: string[] }[]; criteria: string[] }
  | { type: 'analysis'; dataset_url: string; method: string; result: string }
  | { type: 'synthesis'; source_urls: string[]; question: string }
  | { type: 'first_hand'; evidence_ref: string };
export function contentHash(d: { title: string; summary: string; body: string; disclosure: string; sensitive: string | null; hasAffiliate: boolean; isSponsored: boolean; testEvidence: unknown; locale: string; valueEvidence?: unknown }) {
  return sha256(JSON.stringify([d.locale, d.title, d.summary, d.body, d.disclosure, d.sensitive, d.hasAffiliate, d.isSponsored, d.testEvidence ?? null, d.valueEvidence ?? null]));
}
/** Source rows are created by B02/B04 (fetched). Draft claims reference sources by URL; unknown URLs create unfetched stubs. */
export async function upsertSource(q: Q, s: { url: string; title?: string; publishedAt?: Date | null; excerpt?: string; rightsNote?: string; flags?: string[] }) {
  const r = await one(q, `INSERT INTO sources(url,title,retrieved_at,published_at,excerpt,content_sha256,rights_note,injection_flags)
    VALUES ($1,$2,now(),$3,$4,$5,$6,$7) ON CONFLICT (url, retrieved_at) DO UPDATE SET title=EXCLUDED.title RETURNING id`,
    [s.url, s.title ?? null, s.publishedAt ?? null, s.excerpt ?? null, s.excerpt ? sha256(s.excerpt) : null, s.rightsNote ?? null, JSON.stringify(s.flags ?? [])]);
  return r.id as string;
}
/** Create a new immutable revision (also the ONLY way to edit: any change invalidates earlier approval via new hash). */
export async function createRevision(d: DraftIn) {
  return tx(async (c) => {
    let articleId = d.articleId;
    const body = sanitizeHtml(d.bodyHtml);
    if (!articleId) {
      const slug = d.slug ?? slugify(d.title);
      const a = await one(c, `INSERT INTO articles(site_id, locale, slug, category, kind, translation_group, demo, state, industry_id) VALUES ($1,$2,$3,$4,$5,$6,$7,'drafting',$8)
        ON CONFLICT (site_id, locale, slug) DO UPDATE SET slug=EXCLUDED.slug RETURNING id`, [d.siteId, d.locale, slug, d.category, d.kind ?? 'article', d.translationGroup ?? null, d.demo ?? false, d.industryId ?? null]);
      articleId = a.id;
    }
    const art = await one(c, 'SELECT * FROM articles WHERE id=$1', [articleId]);
    const next = (await one(c, 'SELECT coalesce(max(revision_no),0)+1 AS n FROM revisions WHERE article_id=$1', [articleId])).n;
    const disclosure = d.disclosure ?? '', sensitive = d.sensitive ?? null;
    const hash = contentHash({ title: d.title, summary: d.summary, body, disclosure, sensitive, hasAffiliate: !!d.hasAffiliate, isSponsored: !!d.isSponsored, testEvidence: d.testEvidence, locale: art.locale, valueEvidence: d.valueEvidence ?? null });
    const rev = await one(c, `INSERT INTO revisions(article_id, revision_no, title, summary, body, author_agent, sensitive, disclosure, has_affiliate, is_sponsored, test_evidence, content_hash, value_evidence)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, content_hash, revision_no`,
      [articleId, next, d.title, d.summary, body, d.authorAgent, sensitive, disclosure, !!d.hasAffiliate, !!d.isSponsored, d.testEvidence ? JSON.stringify(d.testEvidence) : null, hash, d.valueEvidence ? JSON.stringify(d.valueEvidence) : null]);
    for (const cl of d.claims) {
      const cid = (await one(c, 'INSERT INTO claims(revision_id, claim, material, uncertainty) VALUES ($1,$2,$3,$4) RETURNING id', [rev.id, cl.text, cl.material ?? true, cl.uncertainty ?? null])).id;
      for (const u of cl.sourceUrls) {
        const s = (await one(c, 'SELECT id FROM sources WHERE url=$1 ORDER BY retrieved_at DESC LIMIT 1', [u])) ?? { id: await upsertSource(c, { url: u }) };
        await c.query('INSERT INTO claim_sources(claim_id, source_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [cid, s.id]);
      }
    }
    for (const a of d.assets ?? []) await c.query('INSERT INTO assets(revision_id, uri, width, height, rights_note, alt_text, is_hero) VALUES ($1,$2,$3,$4,$5,$6,$7)', [rev.id, a.uri, a.width ?? null, a.height ?? null, a.rightsNote, a.altText, !!a.isHero]);
    // Any new revision supersedes the previous approval: current revision moves, state returns to review.
    await c.query(`UPDATE articles SET current_revision_id=$2, state='review' WHERE id=$1`, [articleId, rev.id]);
    await audit(c, d.authorAgent, 'revision.created', { article_id: articleId, revision_id: rev.id, revision_no: rev.revision_no, hash: rev.content_hash }, d.siteId);
    return { articleId: articleId!, revisionId: rev.id as string, hash: rev.content_hash as string, revisionNo: rev.revision_no as number };
  });
}
export async function loadBundle(q: Q, revisionId: string) {
  const rev = await one(q, 'SELECT r.*, a.site_id, a.locale, a.slug, a.category, a.kind, a.current_revision_id FROM revisions r JOIN articles a ON a.id=r.article_id WHERE r.id=$1', [revisionId]);
  if (!rev) throw new Error('revision not found');
  const claims = await all(q, `SELECT c.*, coalesce(json_agg(json_build_object('url',s.url,'title',s.title,'published_at',s.published_at,'excerpt',s.excerpt,'flags',s.injection_flags)) FILTER (WHERE s.id IS NOT NULL),'[]') AS sources
    FROM claims c LEFT JOIN claim_sources cs ON cs.claim_id=c.id LEFT JOIN sources s ON s.id=cs.source_id WHERE c.revision_id=$1 GROUP BY c.id ORDER BY c.id`, [revisionId]);
  const assets = await all(q, 'SELECT * FROM assets WHERE revision_id=$1', [revisionId]);
  return { rev, claims, assets };
}
