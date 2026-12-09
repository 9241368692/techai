// B04: deterministic support check. A claim is marked verified ONLY if its distinctive terms are found in at least one linked source's text.
// This is a conservative mechanical check; it never verifies from model memory. Anything it cannot support stays unverified (and blocks release).
import { pool, all, one } from '../db.ts';
import { audit } from '../core/audit.ts';

const STOP = new Set('the and for that with this from have been were their which would about there these those into than then also more most such only over under after before while where when what will can may not are was has had its it’s it\'s'.split(' '));
export function keyTerms(claim: string): string[] {
  const nums = claim.match(/\b\d[\d,.]*\b/g) ?? [];
  const words = claim.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter((w) => w.length > 4 && !STOP.has(w));
  return [...new Set([...nums.map((n) => n.replace(/[,.]$/, '')), ...words])];
}
export function supportRatio(claim: string, sourceText: string): number {
  const terms = keyTerms(claim); if (!terms.length) return 0;
  const hay = sourceText.toLowerCase();
  return terms.filter((t) => hay.includes(t.toLowerCase())).length / terms.length;
}
export async function verifyClaims(revisionId: string, agent = 'B04', threshold = 0.75) {
  const claims = await all(pool, `SELECT c.id, c.claim, coalesce(json_agg(s.excerpt) FILTER (WHERE s.excerpt IS NOT NULL),'[]') AS texts, count(cs.source_id)::int AS n_sources
    FROM claims c LEFT JOIN claim_sources cs ON cs.claim_id=c.id LEFT JOIN sources s ON s.id=cs.source_id WHERE c.revision_id=$1 GROUP BY c.id`, [revisionId]);
  const res = { verified: 0, unsupported: [] as { claim: string; best: number }[] };
  for (const c of claims) {
    const best = Math.max(0, ...(c.texts as string[]).map((t) => supportRatio(c.claim, t)));
    if (c.n_sources > 0 && best >= threshold) { await pool.query('UPDATE claims SET verified=true, verified_by=$2 WHERE id=$1', [c.id, agent]); res.verified++; }
    else res.unsupported.push({ claim: c.claim, best: Number(best.toFixed(2)) });
  }
  const rev = await one(pool, 'SELECT a.site_id FROM revisions r JOIN articles a ON a.id=r.article_id WHERE r.id=$1', [revisionId]);
  await audit(pool, agent, 'factcheck.run', { revision_id: revisionId, verified: res.verified, unsupported: res.unsupported.length }, rev.site_id);
  return res;
}
