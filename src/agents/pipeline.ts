// Editorial orchestration B01→B02→B03→B04→B05→B06→B07→B08. Every stage is a real DB-backed step with an agent identity,
// bounded retries (3), dead-lettering, zero-cost guard and independent QC. Nothing here can bypass the release gate in SQL.
import { pool, one, all } from '../db.ts';
import { sha256 } from '../lib/crypto.ts';
import { slugify } from '../lib/html.ts';
import { audit } from '../core/audit.ts';
import { killSwitch } from '../core/emergency.ts';
import { CostDenied } from '../core/costguard.ts';
import { createRevision } from '../content.ts';
import { sensitiveClassFor } from '../network/industries.ts';
import { fetchSourceText, discoverFromFeed } from './research.ts';
import { verifyClaims } from './factcheck.ts';
import { makeHeroAsset } from './creative.ts';
import { auditRevision } from '../qc/engine.ts';
import { requestRelease, GateError } from '../publish/release.ts';
import { LlmBlocked, parseDraft, WRITER_SYSTEM, type LlmAdapter } from './llm.ts';
import { wrapUntrusted } from '../lib/inject.ts';
import type { FetchOpts } from '../lib/ssrf.ts';

export interface Deps { llm: LlmAdapter; fetchOpts?: FetchOpts; }
export interface Topic { topic: string; locale: string; category: string; kind?: string; sourceUrls: string[]; demo?: boolean; angle?: string; industryId?: string | null; }
const CATS: [string, RegExp][] = [['ai', /\b(ai|llm|model|machine learning|gpt|claude|gemini|neural)\b/i], ['startups', /\b(startup|funding|seed|series [a-c]|founder|venture)\b/i], ['software', /\b(software|open source|api|developer|framework|release|sdk)\b/i], ['business', /\b(business|market|revenue|profit|earnings|acquisition|merger)\b/i]];
export const classify = (t: string) => CATS.find(([, re]) => re.test(t))?.[0] ?? 'technology';
const jaccard = (a: string, b: string) => { const A = new Set(a.toLowerCase().split(/\W+/).filter(Boolean)), B = new Set(b.toLowerCase().split(/\W+/).filter(Boolean)); const i = [...A].filter((x) => B.has(x)).length; return i / Math.max(1, A.size + B.size - i); };

/** B01: prioritise and reserve. Idempotent per (site, locale, topic). */
export async function enqueueTopic(siteId: string, t: Topic, actor = 'B01') {
  const key = `edit:${siteId}:${t.locale}:${sha256(t.topic.toLowerCase()).slice(0, 24)}`;
  const r = await one(pool, `INSERT INTO tasks(site_id,agent_id,kind,scope,idempotency_key) VALUES ($1,'B05','editorial',$2,$3) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [siteId, JSON.stringify(t), key]);
  if (r) await audit(pool, actor, 'task.enqueued', { task: r.id, topic: t.topic, locale: t.locale }, siteId);
  return r?.id as string | undefined;
}
async function result(taskId: string, agent: string, status: 'completed' | 'blocked' | 'retry', o: { artifacts?: unknown; evidence?: unknown; warnings?: string[]; next?: string; model?: string } = {}) {
  const site = await one(pool, `SELECT s.policy_version FROM tasks t JOIN sites s ON s.id=t.site_id WHERE t.id=$1`, [taskId]);
  await pool.query('INSERT INTO task_results(task_id,agent_id,status,artifacts,evidence,warnings,next_action,model,policy_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [taskId, agent, status, JSON.stringify(o.artifacts ?? {}), JSON.stringify(o.evidence ?? []), JSON.stringify(o.warnings ?? []), o.next ?? null, o.model ?? null, site.policy_version]);
}
const setTask = (id: string, status: string, extra: Record<string, unknown> = {}) => pool.query(`UPDATE tasks SET status=$2, updated_at=now(), last_error=coalesce($3,last_error), run_after=coalesce($4,run_after), dead_letter=coalesce($5,dead_letter) WHERE id=$1`, [id, status, (extra.error as string) ?? null, (extra.runAfter as Date) ?? null, (extra.dead as boolean) ?? null]);
const prompt = (t: Topic, sources: { url: string; title: string | null; text: string }[], feedback?: string) =>
  `Topic: ${t.topic}\nLocale: ${t.locale}\nCategory: ${t.category}\nAngle: ${t.angle ?? 'practical analysis for working professionals'}\nAllowed source URLs: ${sources.map((s) => s.url).join(', ')}\n\n${sources.map((s) => wrapUntrusted(s.text.slice(0, 6000), s.url)).join('\n\n')}${feedback ? `\n\nPrevious draft failed independent QC. Fix these without inventing facts:\n${feedback}` : ''}`;
const bodyOf = (d: { sections: { heading: string; html: string }[] }) => d.sections.map((s) => `<h2>${s.heading}</h2>${s.html}`).join('\n');

/** Run (or resume) one editorial task through to an approved release. Never throws for expected deferrals. */
export async function runEditorialTask(taskId: string, deps: Deps): Promise<{ status: string; revisionId?: string; releaseId?: string; reason?: string }> {
  const task = await one(pool, 'SELECT t.*, s.paused FROM tasks t JOIN sites s ON s.id=t.site_id WHERE t.id=$1', [taskId]);
  if (!task || ['approved', 'published', 'archived'].includes(task.status)) return { status: task?.status ?? 'missing' };
  const defer = async (reason: string, mins = 30) => { await setTask(taskId, 'queued', { runAfter: new Date(Date.now() + mins * 60e3), error: reason }); return { status: 'deferred', reason }; };
  if ((await killSwitch()).active) return defer('kill_switch_active');
  if (task.paused) return defer('site_paused');
  if (task.dead_letter) return { status: 'dead_letter' };
  const ag = await one(pool, `SELECT suspended FROM agents WHERE agent_id='B05'`); if (ag.suspended) return { status: 'blocked', reason: 'author agent suspended pending owner review' };
  if (task.attempts >= 3) { await setTask(taskId, 'failed', { dead: true, error: 'max attempts' }); await audit(pool, 'B01', 'task.dead_letter', { task: taskId }, task.site_id); return { status: 'dead_letter' }; }
  await pool.query('UPDATE tasks SET attempts=attempts+1 WHERE id=$1', [taskId]);
  const t: Topic = task.scope;
  try {
    // ---- B03 brief: cannibalisation + canonical target (no invented search volume)
    const existing = await all(pool, `SELECT r.title FROM articles a JOIN revisions r ON r.id=a.current_revision_id WHERE a.site_id=$1 AND a.locale=$2`, [task.site_id, t.locale]);
    const clash = existing.find((e: any) => jaccard(e.title, t.topic) >= 0.8);
    if (clash) { await setTask(taskId, 'blocked', { error: 'cannibalization' }); await result(taskId, 'B03', 'blocked', { warnings: [`topic overlaps "${clash.title}"`], next: 'update the existing article instead' }); return { status: 'blocked', reason: 'cannibalization' }; }
    await result(taskId, 'B03', 'completed', { artifacts: { canonical_slug: slugify(t.topic), intent: /\b(vs|versus|compare|best)\b/i.test(t.topic) ? 'comparison' : /\b(how|guide|setup)\b/i.test(t.topic) ? 'how-to' : 'informational', search_volume: null, note: 'search volume is never invented' } });
    // ---- B04 research: fetch + store sources (untrusted)
    await setTask(taskId, 'researching');
    const sources: { url: string; title: string | null; text: string }[] = [];
    for (const u of t.sourceUrls) { const s = await fetchSourceText(pool, u, taskId, deps.fetchOpts, task.site_id); sources.push({ url: u, title: null, text: s.text }); }
    await result(taskId, 'B04', 'completed', { evidence: sources.map((s) => ({ url: s.url, chars: s.text.length })) });
    // ---- B06 asset, B05 draft (+ bounded revision loop driven by independent QC feedback)
    await setTask(taskId, 'drafting');
    let feedback: string | undefined, articleId: string | undefined, last: Awaited<ReturnType<typeof auditRevision>> | undefined, revisionId = '';
    for (let round = 1; round <= 3; round++) {
      const out = await deps.llm.generate({ system: WRITER_SYSTEM, user: prompt(t, sources, feedback), taskId, json: true });
      const d = parseDraft(out.text, t.sourceUrls);
      const hero = makeHeroAsset(d.title, t.industryId ?? t.category);
      const ind = t.industryId ? await one(pool, 'SELECT name, risk FROM industry_registry WHERE id=$1', [t.industryId]) : null;
      const sensitive = ind?.risk === 'expert_review' ? (sensitiveClassFor(t.industryId!, ind.name) ?? 'financial') : null;   // high-stakes verticals: every revision waits for a qualified expert
      const rev = await createRevision({ siteId: task.site_id, articleId, locale: t.locale, category: t.category, kind: t.kind ?? 'article', demo: t.demo, title: d.title, summary: d.summary, bodyHtml: bodyOf(d), authorAgent: 'B05', disclosure: d.disclosure ?? '',
        claims: d.claims.map((c) => ({ text: c.text, sourceUrls: c.source_urls })), assets: [hero], industryId: t.industryId ?? null, sensitive,
        valueEvidence: (d.value as any) ?? (() => { const urls = [...new Set(d.claims.flatMap((c) => c.source_urls))]; return urls.length >= 2 ? { type: 'synthesis' as const, source_urls: urls, question: t.angle ?? t.topic } : null; })() });
      articleId = rev.articleId; revisionId = rev.revisionId;
      await pool.query('UPDATE tasks SET article_id=$2 WHERE id=$1', [taskId, articleId]);
      await result(taskId, 'B05', 'completed', { artifacts: { revision_id: rev.revisionId, hash: rev.hash, round }, model: `${out.provider}/${out.model}`, evidence: d.claims.length });
      await verifyClaims(rev.revisionId);                                        // B04 re-checks final claims before B07
      await setTask(taskId, 'review');
      last = await auditRevision(rev.revisionId, 'B07');                          // independent reviewer
      await result(taskId, 'B07', last.decision === 'approve' ? 'completed' : 'retry', { artifacts: { score: last.score, subscores: last.subscores, hard_blocks: last.hardBlocks }, warnings: last.warnings });
      if (last.decision === 'approve') break;
      feedback = JSON.stringify({ hard_blocks: last.hardBlocks, warnings: last.warnings, subscores: last.subscores });
    }
    if (!last || last.decision !== 'approve') { await setTask(taskId, 'blocked', { error: 'qc_failed_3_rounds' }); await audit(pool, 'B07', 'rca', { task: taskId, hard_blocks: last?.hardBlocks, subscores: last?.subscores }, task.site_id); return { status: 'blocked', reason: 'qc_failed', revisionId }; }
    if (last.needsOwnerReview) { await setTask(taskId, 'blocked', { error: 'owner_review_required' }); await pool.query(`UPDATE articles SET state='review' WHERE id=$1`, [articleId]); return { status: 'awaiting_owner', revisionId }; }
    // ---- B01 requests release from the DB gate; B08 publishes from the outbox
    const releaseId = await requestRelease(revisionId, last.reviewId, 'B01');
    await setTask(taskId, 'approved');
    await result(taskId, 'B01', 'completed', { artifacts: { release_id: releaseId } , next: 'B08 publishes from outbox' });
    return { status: 'approved', revisionId, releaseId };
  } catch (e) {
    if (e instanceof CostDenied || e instanceof LlmBlocked) await pool.query('UPDATE tasks SET attempts=greatest(0,attempts-1) WHERE id=$1', [taskId]);   // deferral is not a failure
    if (e instanceof CostDenied) return defer(`${e.code}: queued, never falling back to a paid service`, e.queue ? 60 : 240);
    if (e instanceof LlmBlocked) return defer(e.message, 240);
    if (e instanceof GateError) { await setTask(taskId, 'blocked', { error: e.code }); return { status: 'blocked', reason: e.code }; }
    const msg = String((e as Error).message).slice(0, 300);
    await setTask(taskId, 'queued', { error: msg, runAfter: new Date(Date.now() + 15 * 60e3) });
    await result(taskId, 'B05', 'retry', { warnings: [msg] });
    return { status: 'retry', reason: msg };
  }
}

/** B02: scan owner-approved feeds; flagged (injection-like) items are quarantined, not queued. */
export async function trendScan(siteId: string, feeds: string[], deps: Pick<Deps, 'fetchOpts'> = {}) {
  const out = { candidates: 0, quarantined: 0, errors: [] as string[] };
  for (const f of feeds) {
    try {
      for (const it of await discoverFromFeed(f, null, deps.fetchOpts)) {
        if (it.flagged.length) { out.quarantined++; continue; }
        const key = `cand:${siteId}:${sha256(it.url).slice(0, 24)}`;
        const r = await one(pool, `INSERT INTO tasks(site_id,agent_id,kind,scope,idempotency_key,status) VALUES ($1,'B02','topic_candidate',$2,$3,'queued') ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [siteId, JSON.stringify({ title: it.title, url: it.url, feed: f }), key]);
        if (r) out.candidates++;
      }
    } catch (e) { out.errors.push(`${f}: ${(e as Error).message}`); }
  }
  await audit(pool, 'B02', 'trend.scan', { feeds: feeds.length, ...out, errors: out.errors.length }, siteId);
  return out;
}
/** B01 daily plan: promote at most N candidates into editorial tasks (quality over quota). */
export async function dailyPlan(siteId: string, max = 2) {
  const cands = await all(pool, `SELECT id, scope FROM tasks WHERE site_id=$1 AND kind='topic_candidate' AND status='queued' ORDER BY created_at LIMIT $2`, [siteId, max]);
  let n = 0;
  for (const c of cands) { const id = await enqueueTopic(siteId, { topic: c.scope.title, locale: 'en', category: classify(c.scope.title), sourceUrls: [c.scope.url] }); await pool.query(`UPDATE tasks SET status='archived' WHERE id=$1`, [c.id]); if (id) n++; }
  return { promoted: n };
}
export const nextRunnable = (limit = 5) => all(pool, `SELECT id FROM tasks WHERE kind='editorial' AND status IN ('queued') AND run_after <= now() AND NOT dead_letter ORDER BY created_at LIMIT $1`, [limit]);
