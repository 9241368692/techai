// Independent editorial QC (B07). Deterministic, evidence-producing, fail-closed. Score 100 = 30 facts + 25 originality + 20 sources/rights + 15 language/a11y + 10 SEO.
import { pool, one, all, type Q } from '../db.ts';
import { loadBundle } from '../content.ts';
import { textOf } from '../lib/sanitize.ts';
import { scanInjection } from '../lib/inject.ts';
import { audit } from '../core/audit.ts';
import { killSwitch } from '../core/emergency.ts';

export interface QcResult { score: number; subscores: Record<string, number>; hardBlocks: { code: string; detail: string }[]; warnings: string[]; checksRun: string[]; needsOwnerReview: boolean; }
const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
const shingles = (w: string[], n = 8) => { const s = new Set<string>(); for (let i = 0; i + n <= w.length; i++) s.add(w.slice(i, i + n).join(' ')); return s; };
const luhn = (d: string) => { let s = 0, alt = false; for (let i = d.length - 1; i >= 0; i--) { let n = +d[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } s += n; alt = !alt; } return s % 10 === 0; };
const CLICKBAIT = /(you won'?t believe|shocking|this one (trick|weird)|doctors hate|mind-?blowing|gone wrong|what happens next|will blow your mind|secret they don'?t)/i;
const ADVICE: [RegExp, string][] = [
  [/\bguaranteed (returns?|profits?|income)\b/i, 'financial'], [/\byou should (buy|sell|invest in|short)\b/i, 'financial'], [/\b(risk-?free|can'?t lose)\b/i, 'financial'],
  [/\b(take|dose of|dosage)\b.{0,25}\b\d+\s?(mg|ml|mcg)\b/i, 'medical'], [/\b(cures?|treats?) (cancer|diabetes|covid)/i, 'medical'],
  [/\b(this is legal advice|you (can|should) sue|file a (lawsuit|case) against)\b/i, 'legal'], [/\b(is|was) (a )?(fraud|scammer|criminal|corrupt)\b/i, 'allegation'],
];

export async function runQc(q: Q, revisionId: string): Promise<QcResult> {
  const { rev, claims, assets } = await loadBundle(q, revisionId);
  const site = await one(q, 'SELECT * FROM sites WHERE id=$1', [rev.site_id]);
  const html: string = rev.body, text = textOf(html), w = words(text);
  const sub = { facts: 30, originality: 25, sources: 20, language: 15, seo: 10 };
  const hb: { code: string; detail: string }[] = [], warn: string[] = [], ran: string[] = [];
  const hard = (code: string, detail: string) => { if (!hb.some((h) => h.code === code)) hb.push({ code, detail }); };
  const isPage = rev.kind === 'page';

  // ---- facts (30)
  ran.push('claims_verified_with_sources');
  const material = claims.filter((c: any) => c.material);
  if (!isPage && claims.length === 0) { sub.facts = 0; hard('no_claims_recorded', 'no claim ledger for this revision'); }
  const unverified = material.filter((c: any) => !c.verified);
  if (unverified.length) { sub.facts -= Math.round(30 * unverified.length / Math.max(1, material.length)); hard('unsupported_material_claim', `${unverified.length} material claim(s) unverified`); }
  if (claims.some((c: any) => c.verified && c.sources.length === 0)) hard('claim_without_source', 'verified claim has no source');
  ran.push('source_freshness');
  const stale = claims.flatMap((c: any) => c.sources).filter((s: any) => s.published_at && Date.now() - new Date(s.published_at).getTime() > 730 * 864e5 && rev.kind !== 'research');
  if (stale.length) { sub.facts -= Math.min(6, stale.length * 2); warn.push(`${stale.length} source(s) older than 2 years`); }
  ran.push('source_injection_flags');
  const flagged = claims.flatMap((c: any) => c.sources).filter((s: any) => (s.flags ?? []).length);
  if (flagged.length) { sub.facts -= 4; warn.push('a cited source contained instruction-like text (treated as data)'); }
  if (scanInjection(text).suspicious && flagged.length) hard('prompt_injection_in_content', 'article text repeats instruction-like payload from untrusted source');

  // ---- V5 anti-slop: every statistic must be sourced; the article must carry concrete original value (A10)
  if (!isPage) {
    ran.push('unsourced_statistics');
    const claimText = claims.filter((c: any) => c.verified).map((c: any) => String(c.claim ?? '')).join(' | ').toLowerCase();
    const stats = [...text.matchAll(/(?:₹|rs\.?\s?|\$|€|£)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|bn|million|billion|crore|lakh))?|\b\d[\d,]*(?:\.\d+)?\s?(?:%|percent|per cent|x\b|times\b|million|billion|crore|lakh)/gi)].map((m) => m[0]);
    const num = (x: string) => (x.match(/\d[\d,]*(?:\.\d+)?/) ?? [''])[0].replace(/,/g, '');
    const unsourced = [...new Set(stats)].filter((st) => { const n = num(st); return n && !claimText.replace(/,/g, '').includes(n); });
    if (unsourced.length) hard('unsourced_statistic', `figures not backed by a verified claim: ${unsourced.slice(0, 5).join(', ')}`);
    if (['article', 'comparison', 'research'].includes(rev.kind)) {
      ran.push('original_value_evidence');
      const ve: any = rev.value_evidence, claimUrls = new Set(claims.filter((c: any) => c.verified).flatMap((c: any) => c.sources.map((x: any) => x.url)));
      const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
      let why = '';
      if (!ve || !ve.type) why = 'no value evidence recorded';
      else if (ve.type === 'synthesis') { const urls: string[] = ve.source_urls ?? []; if (new Set(urls.map(host)).size < 2) why = 'synthesis needs at least two independent source domains'; else if (urls.some((u) => !claimUrls.has(u))) why = 'synthesis cites a source that supports no verified claim'; else if (String(ve.question ?? '').length < 10) why = 'synthesis must state the reader question it answers'; }
      else if (ve.type === 'comparison') { const items: any[] = ve.items ?? []; if (items.length < 3) why = 'comparison needs at least three items'; else if (items.some((i) => !(i.source_urls ?? []).length || i.source_urls.some((u: string) => !claimUrls.has(u)))) why = 'every compared item needs a verified source'; else if ((ve.criteria ?? []).length < 2) why = 'comparison needs at least two criteria'; else if (!/<table[ >]/.test(html)) why = 'comparison must present a table'; }
      else if (ve.type === 'analysis') { if (!claimUrls.has(ve.dataset_url)) why = 'analysis dataset must be a verified source'; else if (!ve.method || !ve.result) why = 'analysis must state method and result'; }
      else if (ve.type === 'first_hand') { if (!rev.test_evidence) why = 'first-hand claim without owner-recorded test evidence'; }
      else why = `unknown value type ${ve.type}`;
      if (why) { sub.originality -= 10; hard('no_original_value', why); }
    }
    ran.push('filler_and_diversity');
    const FILLER = /(in today'?s (fast-paced|digital|ever-changing) (world|landscape|age)|it is (important|worth|crucial) to note|in conclusion,|game[- ]changer|unlock the (power|potential)|\bdelve\b|navigat(e|ing) the (complex|ever)|plays? a (vital|crucial|pivotal) role|a testament to|in the realm of|look no further|without further ado|revolutioniz(e|ing) the way)/gi;
    const fill = (text.match(FILLER) ?? []).length, per1k = fill / Math.max(1, w.length / 1000);
    if (per1k > 3) { sub.originality -= per1k > 8 ? 12 : 6; warn.push(`boilerplate phrasing: ${fill} filler phrase(s)`); }
    const sample = w.slice(0, 600); if (sample.length >= 300) { const ttr = new Set(sample).size / sample.length; if (ttr < 0.3) { sub.originality -= 8; warn.push(`low vocabulary diversity (${ttr.toFixed(2)})`); } }
  }

  // ---- originality / usefulness (25)
  ran.push('length_and_structure');
  if (!isPage) {
    const minW = rev.kind === 'job' ? 120 : 600;
    if (w.length < minW) sub.originality -= w.length < minW / 2 ? 12 : 6;
    const h2 = (html.match(/<h2[ >]/g) ?? []).length;
    if (h2 < (rev.kind === 'job' ? 1 : 3)) sub.originality -= 5;
    // Padding check: an article that repeats its own sentences is filler, whatever its length (scaled low-value content risk).
    ran.push('self_repetition');
    const sents = text.split(/(?<=[.!?।])\s+/).map((x) => words(x).join(' ')).filter((x) => x.split(' ').length >= 6);
    if (sents.length >= 10) { const uniq = new Set(sents).size / sents.length; if (uniq < 0.85) { sub.originality -= uniq < 0.6 ? 20 : 10; warn.push(`repeated sentences: only ${(uniq * 100).toFixed(0)}% unique`); } }
  }
  ran.push('plagiarism_shingle_overlap');
  const srcText = claims.flatMap((c: any) => c.sources).map((s: any) => s.excerpt ?? '').join(' ');
  if (srcText) {
    const bs = shingles(w), ss = shingles(words(srcText));
    let hit = 0; for (const s of bs) if (ss.has(s)) hit++;
    const ratio = bs.size ? hit / bs.size : 0;
    if (ratio > 0.25) hard('plagiarism', `overlap with sources ${(ratio * 100).toFixed(0)}%`);
    else if (ratio > 0.10) { sub.originality -= 8; warn.push(`high source overlap ${(ratio * 100).toFixed(0)}%`); }
  } else if (!isPage) { sub.originality -= 3; warn.push('no fetched source text to run overlap check'); }
  ran.push('duplicate_cannibalization');
  const others = await all(q, `SELECT r.title FROM articles a JOIN revisions r ON r.id=a.current_revision_id WHERE a.site_id=$1 AND a.locale=$2 AND a.id<>$3 AND a.state IN ('published','approved','review')`, [rev.site_id, rev.locale, rev.article_id]);
  const tt = new Set(words(rev.title));
  for (const o of others) { const ot = new Set(words(o.title)); const inter = [...tt].filter((x) => ot.has(x)).length; if (tt.size && inter / (tt.size + ot.size - inter) >= 0.8) { sub.originality -= 8; warn.push(`title nearly duplicates "${o.title}"`); break; } }

  // ---- sources & rights (20)
  ran.push('source_count_quotes_assets');
  const distinct = new Set(claims.flatMap((c: any) => c.sources.map((s: any) => s.url)));
  if (!isPage) { if (distinct.size === 0) hard('no_sources', 'no sources'); else if (distinct.size < 2 && rev.kind !== 'job') sub.sources -= 6; }
  for (const q2 of [...text.matchAll(/["“]([^"”]{40,})["”]/g)]) if (words(q2[1]).length >= 15) { sub.sources -= 4; warn.push('quotation of 15+ words'); }
  if (assets.some((a: any) => /\b(unknown|scraped|google images|screenshot of|copied|no license|unlicensed)\b/i.test(a.rights_note))) hard('unlicensed_asset', 'asset rights note indicates unlicensed material');
  if (!isPage && rev.kind !== 'job' && !assets.some((a: any) => a.is_hero)) { sub.sources -= 4; warn.push('no hero image'); }
  if (rev.kind === 'job') {
    ran.push('verified_job_listing');
    const j = await one(q, `SELECT 1 FROM job_submissions WHERE article_id=$1 AND status IN ('verified','published')`, [rev.article_id]);
    if (!j) hard('unverified_job', 'no verified job_submission linked to this article');
  }

  // ---- language / accessibility (15)
  ran.push('locale_script_match');
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  const deva = letters.filter((ch) => /[ऀ-ॿ]/.test(ch)).length / Math.max(1, letters.length);
  const latin = letters.filter((ch) => /[A-Za-z]/.test(ch)).length / Math.max(1, letters.length);
  if (rev.locale === 'hi' && deva < 0.6) { sub.language -= 10; warn.push(`locale hi but Devanagari share ${(deva * 100).toFixed(0)}%`); }
  if (rev.locale === 'en' && latin < 0.85) { sub.language -= 8; warn.push('locale en but body is mostly non-Latin'); }
  ran.push('a11y_headings_alt_linktext');
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)]; const noAlt = imgs.filter((m) => /alt=""/.test(m[0])).length; sub.language -= Math.min(3, noAlt);
  const generic = (html.match(/<a\b[^>]*>\s*(click here|here|read more|link)\s*<\/a>/gi) ?? []).length; sub.language -= Math.min(3, generic);
  const hs = [...html.matchAll(/<h([2-4])[ >]/g)].map((m) => +m[1]); for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] > 1) { sub.language -= 2; break; }
  const sentences = text.split(/[.!?।]+\s/).filter(Boolean); if (sentences.length && w.length / sentences.length > 30) { sub.language -= 3; warn.push('long average sentence length'); }

  // ---- SEO / technical (10)
  ran.push('seo_meta_links');
  if (rev.title.length < 30 || rev.title.length > 65) sub.seo -= 2;
  if (rev.summary.length < 70 || rev.summary.length > 160) sub.seo -= 2;
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  if (!isPage && hrefs.filter((h) => h.startsWith('/')).length === 0) { sub.seo -= 1; warn.push('no internal link'); }
  if (hrefs.some((h) => !/^(https:\/\/|\/|#)/.test(h))) hard('invalid_link', 'non-https or unsafe link');

  // ---- hard blocks (policy)
  ran.push('deceptive_headline');
  if (CLICKBAIT.test(rev.title) || (/[A-Z]{12,}/.test(rev.title)) || /!{2,}/.test(rev.title)) hard('deceptive_headline', 'clickbait pattern in title');
  const titleNums = rev.title.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  for (const n of titleNums) if (!text.includes(n) && !rev.summary.includes(n)) { hard('deceptive_headline', `number ${n} in title not supported in body`); break; }
  ran.push('fake_review_testing_claims');
  if (/\b(we|i|our team) (personally )?(tested|benchmarked|hands-on|reviewed|used it for)\b/i.test(text) && !rev.test_evidence) hard('fake_review', 'first-person testing claim without test evidence');
  ran.push('personal_data_and_confidential');
  const pii = [/[\w.+-]+@[\w-]+\.[\w.]+/, /(?:\+91[\s-]?)?[6-9]\d{9}\b/, /\b\d{4}\s\d{4}\s\d{4}\b/, /\b[A-Z]{5}\d{4}[A-Z]\b/];
  if (pii.some((re) => re.test(text)) || [...text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)].some((m) => luhn(m[0].replace(/\D/g, '')))) hard('personal_data_leak', 'contact or identity data detected in body');
  if (/(confidential|internal use only|do not distribute|BEGIN [A-Z ]*PRIVATE KEY|sk-[A-Za-z0-9]{16,}|api[_-]?key\s*[:=])/i.test(text)) hard('confidential_info', 'confidential marker or secret pattern');
  ran.push('sensitive_advice_detection');
  let needsOwner = !!rev.sensitive;
  const adv = ADVICE.filter(([re]) => re.test(text));
  if (adv.length && !rev.sensitive) hard('undeclared_sensitive_advice', `advice/allegation language (${[...new Set(adv.map((a) => a[1]))].join(',')}) in non-flagged revision`);
  if (adv.length && rev.sensitive) needsOwner = true;
  ran.push('affiliate_sponsored_disclosure');
  const affHosts = new Set((await all(q, `SELECT url FROM affiliate_links`)).map((r: any) => { try { return new URL(r.url).hostname; } catch { return ''; } }).filter(Boolean));
  const linksAff = hrefs.some((h) => { try { return affHosts.has(new URL(h).hostname); } catch { return false; } });
  if ((linksAff || rev.has_affiliate) && (!rev.has_affiliate || !rev.disclosure.trim())) hard('missing_disclosure', 'affiliate link without proximate disclosure');
  if (rev.is_sponsored && !rev.disclosure.trim()) hard('missing_disclosure', 'sponsored content without paid label');
  ran.push('policy_authorisation');
  if ((await killSwitch(q)).active) warn.push('kill switch active: release will be refused by the gate');
  if (site.paused) warn.push('site paused: release will be refused by the gate');

  for (const k of Object.keys(sub) as (keyof typeof sub)[]) sub[k] = Math.max(0, sub[k]);
  const score = Object.values(sub).reduce((a, b) => a + b, 0);
  return { score, subscores: sub, hardBlocks: hb, warnings: warn, checksRun: ran, needsOwnerReview: needsOwner };
}

/** B07 writes the immutable review record. The DB gate separately re-checks independence, hash, policy and score. */
export async function auditRevision(revisionId: string, reviewer = 'B07') {
  const ag = await one(pool, `SELECT * FROM agents WHERE agent_id=$1`, [reviewer]);
  if (!ag || ag.slug !== 'editorial-auditor' || !ag.enabled || ag.suspended) throw new Error('reviewer is not an enabled editorial auditor');
  const r = await runQc(pool, revisionId);
  const rev = await one(pool, 'SELECT r.content_hash, r.author_agent, a.site_id, a.id AS article_id FROM revisions r JOIN articles a ON a.id=r.article_id WHERE r.id=$1', [revisionId]);
  const site = await one(pool, 'SELECT policy_version FROM sites WHERE id=$1', [rev.site_id]);
  const min = (await one(pool, `SELECT (value->>'min_score')::int AS m FROM app_state WHERE key='policy'`)).m;
  const decision = r.hardBlocks.length === 0 && r.score >= min ? 'approve' : 'reject';
  const row = await one(pool, `INSERT INTO reviews(revision_id, reviewer, kind, decision, score, subscores, hard_block, hard_blocks, policy_version, content_hash, evidence)
    VALUES ($1,$2,'qc',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [revisionId, reviewer, decision, r.score, JSON.stringify(r.subscores), r.hardBlocks.length > 0, JSON.stringify(r.hardBlocks), site.policy_version, rev.content_hash,
      JSON.stringify({ checks_run: r.checksRun, warnings: r.warnings, needs_owner_review: r.needsOwnerReview, reviewer_identity: reviewer, qc_engine: 'deterministic-v1' })]);
  // consecutive-failure tracking on the AUTHOR agent: 3 in a row => RCA + suspension pending owner review
  if (decision === 'reject') {
    const a = await one(pool, 'UPDATE agents SET consecutive_qc_failures = consecutive_qc_failures + 1 WHERE agent_id=$1 RETURNING consecutive_qc_failures', [rev.author_agent]);
    await audit(pool, reviewer, 'qc.rejected', { revision_id: revisionId, score: r.score, hard_blocks: r.hardBlocks, author: rev.author_agent }, rev.site_id);
    if (a && a.consecutive_qc_failures >= 3) {
      await pool.query('UPDATE agents SET suspended=true WHERE agent_id=$1', [rev.author_agent]);
      await audit(pool, reviewer, 'agent.suspended', { agent: rev.author_agent, rca: { failures: 3, last_hard_blocks: r.hardBlocks, last_subscores: r.subscores }, action: 'owner review required' }, rev.site_id);
    }
    await pool.query(`UPDATE articles SET state='blocked' WHERE id=$1 AND state IN ('review','drafting')`, [rev.article_id]);
  } else {
    await pool.query('UPDATE agents SET consecutive_qc_failures = 0 WHERE agent_id=$1', [rev.author_agent]);
    await audit(pool, reviewer, 'qc.approved', { revision_id: revisionId, score: r.score, needs_owner_review: r.needsOwnerReview }, rev.site_id);
  }
  return { reviewId: row.id as string, decision, ...r };
}
