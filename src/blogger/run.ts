// Blogger mode: one complete agent run (GitHub Actions calls this every few hours). No server, no dashboard.
//  - Owner settings come from blogger/config.json (committed by the owner) + GitHub secrets (env).
//  - Normal articles: QC >= 95 and the DB release gate -> B08 posts them LIVE on Blogger.
//  - Articles that need the owner: posted to Blogger as DRAFTS. Owner opens Blogger and presses Publish = approval.
//    Deleting the draft = rejection. Expert-review industries are never drafted here (they need a qualified expert).
//  - Verified jobs: DRAFTS on the jobs blog. Owner publishes = listing approved. Closed/stale jobs are reverted to draft.
//  - Everything is reported in one GitHub issue ("TechAI status") + the run summary.
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { pool, all, one } from '../db.ts';
import { processOutbox } from '../core/outbox.ts';
import { releaseHandlers, ownerReview, releaseReviewed, GateError } from '../publish/release.ts';
import { nextRunnable, runEditorialTask, enqueueTopic } from '../agents/pipeline.ts';
import { llmFromConfig } from '../agents/llm.ts';
import { runEngine, planFromOpportunities, seedEngines, setEngine, type EngineId } from '../engines/index.ts';
import { seedIndustries } from '../network/industries.ts';
import { killSwitch, setKillSwitch, setSitePause } from '../core/emergency.ts';
import { putSecret, getSecret } from '../core/vault.ts';
import { registerZeroCostProvider } from '../core/costguard.ts';
import { audit } from '../core/audit.ts';
import { BloggerClient, BloggerCms, getMap, setMap, editUrl } from '../publish/blogger.ts';
import { esc as escapeHtml } from '../lib/html.ts';

const OWNER = 'owner:config';                     // settings committed by the repository owner
const OWNER_BLOGGER = 'owner:blogger';            // decisions the owner made by publishing/deleting in Blogger
const ENGINE_EVERY: Record<EngineId, number> = { viral: 6 * 3600, competitor: 7 * 86400, hybrid: 6 * 3600, jobs: 86400, organic: 86400, linkedin: 3600, repurposing: 3600, distribution: 3600, retention: 7 * 86400, formats: 7 * 86400 };

export interface BloggerConfig {
  publishing_enabled: boolean;
  publisher: { legal_name?: string; contact_email?: string; address?: string; grievance_officer?: string; grievance_email?: string };
  techai: { blog_id: string; weekly_capacity?: number; feeds: { url: string; purpose?: 'trends' | 'competitor'; industry?: string | null }[] };
  jobs: { blog_id: string; feeds: { url: string }[] };
  sources: { domain: string; label?: string; kind?: string; terms_url: string; terms_reviewed_on: string | null; min_interval_sec?: number }[];
  reinstate_agents?: Record<string, string>;
  engines?: Partial<Record<EngineId, boolean>>;
  llm: { provider: string; models: string[]; terms_url: string; reviewed_on: string | null; quota_per_day: number; billing_disabled_evidence: string; commercial_use_ok: boolean };
}
type Need = { kind: string; text: string; link?: string };

async function due(key: string, every: number) {
  const r = await one(pool, `SELECT value FROM app_state WHERE key=$1`, [key]); const last = r?.value?.at ? Date.parse(r.value.at) : 0;
  if (Date.now() - last < every * 1000) return false;
  await pool.query(`INSERT INTO app_state(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [key, JSON.stringify({ at: new Date().toISOString() })]); return true;
}
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5);

/** Applies blogger/config.json. Evidence dates come from the file (never "now"), so expiry rules keep working. */
export async function syncConfig(cfg: BloggerConfig, env: NodeJS.ProcessEnv, needs: Need[]) {
  const site = async (slug: string, name: string, kind: 'blog' | 'jobs', blogId: string, cap?: number) => {
    const s = await one(pool, `INSERT INTO sites(slug,name,site_kind,domain) VALUES ($1,$2,$3,NULL) ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, site_kind=EXCLUDED.site_kind RETURNING id, paused`, [slug, name, kind]);
    await pool.query(`UPDATE sites SET publisher_identity = publisher_identity || $2::jsonb${cap ? ', weekly_capacity=$3' : ''} WHERE id=$1`, cap ? [s.id, JSON.stringify(cfg.publisher ?? {}), Math.min(50, Math.max(0, cap))] : [s.id, JSON.stringify(cfg.publisher ?? {})]);
    const want = !!(cfg.publishing_enabled && /^\d{5,25}$/.test(blogId ?? ''));
    if (s.paused === want) await setSitePause(s.id, !want, want ? OWNER : 'system', want ? 'enabled in blogger/config.json' : 'disabled or blog_id missing in blogger/config.json');
    return s.id as string;
  };
  const techai = await site('techai', 'TechAI', 'blog', cfg.techai?.blog_id, cfg.techai?.weekly_capacity);
  const jobs = await site('workfromhomejobai', 'WorkFromHomeJobAI', 'jobs', cfg.jobs?.blog_id);
  if (!/^\d{5,25}$/.test(cfg.techai?.blog_id ?? '')) needs.push({ kind: 'setup', text: 'TechAI blog_id missing in blogger/config.json' });
  if (!/^\d{5,25}$/.test(cfg.jobs?.blog_id ?? '')) needs.push({ kind: 'setup', text: 'Jobs blog_id missing in blogger/config.json (jobs stay off)' });

  // sources: only those with a dated terms review are authorised; the date is the owner's, not today's
  for (const s of cfg.sources ?? []) {
    const domain = String(s.domain ?? '').toLowerCase().replace(/^www\./, '');
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) continue;
    if (!isDate(s.terms_reviewed_on) || !/^https:\/\//.test(s.terms_url ?? '')) { needs.push({ kind: 'setup', text: `Source ${domain}: read its terms page, then set terms_url + terms_reviewed_on in config` }); continue; }
    await pool.query(`INSERT INTO source_registry(domain,label,kind,terms_url,terms_checked_at,allowed,min_interval_sec,approved_by,notes) VALUES ($1,$2,$3,$4,$5,true,$6,$7,'blogger/config.json')
      ON CONFLICT (domain) DO UPDATE SET label=$2, kind=$3, terms_url=$4, terms_checked_at=$5, allowed=true, min_interval_sec=$6, approved_by=$7`,
      [domain, s.label ?? domain, s.kind ?? 'publisher_feed', s.terms_url, s.terms_reviewed_on, Math.max(1, s.min_interval_sec ?? 10), OWNER]);
  }
  const listed = (cfg.sources ?? []).map((s) => String(s.domain).toLowerCase().replace(/^www\./, ''));
  await pool.query(`UPDATE source_registry SET allowed=false WHERE approved_by=$1 AND NOT (domain = ANY($2))`, [OWNER, listed]);

  const feed = async (siteId: string, url: string, purpose: string, industry: string | null) => {
    if (!/^https:\/\//.test(url)) return;
    const ind = industry ? (await one(pool, 'SELECT id FROM industry_registry WHERE id=$1', [industry]))?.id ?? null : null;
    await pool.query(`INSERT INTO site_feeds(site_id,url,purpose,industry_hint,added_by,enabled) VALUES ($1,$2,$3,$4,$5,true) ON CONFLICT (site_id,url,purpose) DO UPDATE SET enabled=true, industry_hint=EXCLUDED.industry_hint`, [siteId, url, purpose, ind, OWNER]);
  };
  for (const f of cfg.techai?.feeds ?? []) await feed(techai, f.url, f.purpose ?? 'trends', f.industry ?? null);
  for (const f of cfg.jobs?.feeds ?? []) await feed(jobs, f.url, 'jobs', null);
  const keep = [...(cfg.techai?.feeds ?? []).map((f) => f.url), ...(cfg.jobs?.feeds ?? []).map((f) => f.url)];
  await pool.query(`UPDATE site_feeds SET enabled=false WHERE added_by=$1 AND NOT (url = ANY($2))`, [OWNER, keep]);
  if (!(cfg.techai?.feeds ?? []).length) needs.push({ kind: 'setup', text: 'Add at least one trends feed (RSS) under techai.feeds in config' });

  // web fetcher: reading public pages of authorised sources has no per-call charge
  if (!(await one(pool, `SELECT 1 x FROM zero_cost_providers WHERE provider='web_fetch' AND evidence_expires_at > now()`)))
    await registerZeroCostProvider(pool, { provider: 'web_fetch', kind: 'other', evidenceUrl: 'internal:public-pages', evidenceNote: 'Public pages of owner-authorised sources; runs on GitHub Actions free minutes.', expiresAt: new Date(Date.now() + 365 * 864e5), approvedBy: OWNER, quotaLimit: 300, quotaPeriod: 'day', perSiteShare: 0.7 });

  // model provider: key from GitHub secret; free-tier evidence from config
  const l = cfg.llm; const key = env.GEMINI_API_KEY ?? '';
  if (!key) needs.push({ kind: 'setup', text: 'GitHub secret GEMINI_API_KEY missing: the writer (B05) cannot draft' });
  else if (!l || !isDate(l.reviewed_on) || !/^https:\/\//.test(l.terms_url ?? '') || !l.billing_disabled_evidence || !l.models?.length) needs.push({ kind: 'setup', text: 'llm section incomplete in config (terms_url, reviewed_on, billing_disabled_evidence, models)' });
  else {
    const name = `llm:${l.provider}`;
    if ((await getSecret(name)) !== key) await putSecret(pool, name, key, OWNER);
    await registerZeroCostProvider(pool, { provider: name, kind: 'model', evidenceUrl: l.terms_url, evidenceNote: `free tier, reviewed ${l.reviewed_on}`, expiresAt: addDays(l.reviewed_on, 90), approvedBy: OWNER, quotaLimit: Math.max(1, l.quota_per_day || 50), quotaPeriod: 'day', perSiteShare: 0.9, billingDisabledEvidence: l.billing_disabled_evidence, commercialUseOk: !!l.commercial_use_ok });
    await pool.query(`INSERT INTO app_state(key,value,updated_by) VALUES ('llm_providers',$1,$2) ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=now(), updated_by=$2`,
      [JSON.stringify([{ providerKey: l.provider, kind: l.provider === 'gemini' ? 'gemini' : 'openai_compatible', secretName: name, model: l.models[0], freeModels: l.models }]), OWNER]);
    if (addDays(l.reviewed_on, 90) < new Date()) needs.push({ kind: 'setup', text: 'Free-tier evidence for the model is older than 90 days: re-check the pricing page and update llm.reviewed_on' });
  }

  // growth engines: registered on every run (idempotent), switched on/off from config
  await seedIndustries(); await seedEngines();
  const wantEng: Partial<Record<EngineId, boolean>> = { viral: true, hybrid: true, organic: true, jobs: true, formats: true, retention: false, competitor: false, linkedin: false, repurposing: false, distribution: false, ...(cfg.engines ?? {}) };
  for (const e of await all(pool, 'SELECT id, enabled FROM engines')) { const w = wantEng[e.id as EngineId]; if (typeof w === 'boolean' && w !== e.enabled) await setEngine(e.id as EngineId, { enabled: w }, OWNER); }

  // one-time reinstatement of a suspended agent: the owner writes {"B05": "2026-12-10"}; each new date reinstates once
  for (const [agent, on] of Object.entries(cfg.reinstate_agents ?? {})) {
    if (!/^B(0[1-9]|1[0-2])$/.test(agent) || !isDate(on)) continue;
    const k = `reinstated:${agent}`; if ((await getMap(k))?.on === on) continue;
    const r = await pool.query(`UPDATE agents SET suspended=false, consecutive_qc_failures=0 WHERE agent_id=$1 AND suspended`, [agent]);
    await setMap(k, { on }); if (r.rowCount) await audit(pool, OWNER, 'agent.reinstated', { agent, on });
  }

  // kill switch follows the config flag
  const ks = await killSwitch();
  if (cfg.publishing_enabled && ks.active) await setKillSwitch(false, OWNER, 'publishing_enabled=true in blogger/config.json');
  if (!cfg.publishing_enabled && !ks.active) await setKillSwitch(true, OWNER, 'publishing_enabled=false in blogger/config.json');
  if (!cfg.publishing_enabled) needs.push({ kind: 'setup', text: 'publishing_enabled is false in blogger/config.json — nothing is published' });
  return { techai, jobs };
}

/** Owner-review drafts: create, then read back the owner's decision (published = approve, deleted = reject). */
export async function reviewDrafts(client: BloggerClient, blogId: string, siteId: string, needs: Need[], log: string[]) {
  const waiting = await all(pool, `SELECT a.id article_id, a.current_revision_id rev, r.title, r.body, r.sensitive, i.risk, i.name industry
    FROM articles a JOIN revisions r ON r.id=a.current_revision_id LEFT JOIN industry_registry i ON i.id=a.industry_id
    WHERE a.site_id=$1 AND a.state='review'`, [siteId]);
  for (const w of waiting) {
    const key = `blogger:review:${w.rev}`; const m = await getMap(key);
    if (w.risk === 'expert_review') { needs.push({ kind: 'blocked', text: `"${w.title}" (${w.industry}) needs a qualified expert's sign-off — not published in Blogger mode` }); continue; }
    if (m?.decided) continue;
    if (!m) {
      const p = await client.insert(blogId, { title: w.title, content: w.body, labels: ['review'] }, true);
      await setMap(key, { blogId, postId: p.id, created: new Date().toISOString() });
      needs.push({ kind: 'review', text: `Review draft: "${w.title}" — read it, then Publish (approve) or Delete (reject)`, link: editUrl(blogId, p.id) });
      log.push(`review draft created: ${w.title}`); continue;
    }
    const post = await client.get(blogId, m.postId);
    if (!post) {                                                                  // owner deleted the draft = reject
      await ownerReview(w.rev, OWNER_BLOGGER, 'reject', 'Review draft deleted in Blogger');
      await pool.query(`UPDATE articles SET state='blocked' WHERE id=$1`, [w.article_id]);
      await setMap(key, { ...m, decided: 'reject' }); log.push(`rejected by owner: ${w.title}`); continue;
    }
    if (post.status === 'LIVE') {                                                 // owner published = approve
      await ownerReview(w.rev, OWNER_BLOGGER, 'approve', 'Published by the owner in Blogger');
      try { await releaseReviewed(w.rev, OWNER_BLOGGER); await setMap(key, { ...m, decided: 'approve' }); log.push(`approved by owner: ${w.title}`); }
      catch (e) {
        await client.revert(blogId, m.postId).catch(() => {});                   // the gate refused: take it down again
        await setMap(key, { ...m, decided: 'refused' });
        needs.push({ kind: 'blocked', text: `"${w.title}" was published in Blogger but the release gate refused it (${e instanceof GateError ? e.code : (e as Error).message}); reverted to draft`, link: editUrl(blogId, m.postId) });
      }
      continue;
    }
    needs.push({ kind: 'review', text: `Review draft waiting: "${w.title}" — Publish (approve) or Delete (reject)`, link: editUrl(blogId, m.postId) });
  }
}

const jobHtml = (j: any) => `<p><b>Company:</b> ${escapeHtml(j.employer_name)}<br><b>Location:</b> ${escapeHtml(j.location ?? (j.remote ? 'Remote' : '—'))}<br><b>Type:</b> ${escapeHtml(String(j.employment_type ?? '').replace('_', ' ').toLowerCase())}${j.salary_text ? `<br><b>Salary (as stated by the employer):</b> ${escapeHtml(j.salary_text)}` : ''}${j.valid_through ? `<br><b>Apply by:</b> ${escapeHtml(String(j.valid_through).slice(0, 10))}` : ''}</p>
<div>${escapeHtml(String(j.description ?? '')).slice(0, 4000).replace(/\n/g, '<br>')}</div>
<p><a href="${escapeHtml(j.apply_url)}" rel="nofollow noopener" target="_blank">Apply on ${escapeHtml(j.employer_domain)} (official site)</a></p>
<p><small>Checked on the employer's own website. This site never charges applicants — never pay anyone to get a job.</small></p>`;

/** Verified jobs -> drafts; owner Publish = approve; closed/stale -> back to draft. */
export async function jobDrafts(client: BloggerClient, blogId: string, siteId: string, needs: Need[], log: string[]) {
  for (const j of await all(pool, `SELECT * FROM job_submissions WHERE site_id=$1 AND status='verified' ORDER BY created_at LIMIT 30`, [siteId])) {
    const key = `blogger:job:${j.id}`; const m = await getMap(key);
    if (!m) {
      const p = await client.insert(blogId, { title: `${j.title} — ${j.employer_name}`.slice(0, 150), content: jobHtml(j), labels: ['jobs', j.remote ? 'remote' : 'onsite'] }, true);
      await setMap(key, { blogId, postId: p.id }); needs.push({ kind: 'job', text: `Job draft: ${j.title} — ${j.employer_name}`, link: editUrl(blogId, p.id) }); continue;
    }
    const post = await client.get(blogId, m.postId);
    if (!post) { await pool.query(`UPDATE job_submissions SET status='rejected' WHERE id=$1 AND status='verified'`, [j.id]).catch(() => {}); await setMap(key, { ...m, decided: 'reject' }); continue; }
    if (post.status === 'LIVE') {
      await pool.query(`UPDATE job_submissions SET status='published', published_by=$2, published_at=now() WHERE id=$1`, [j.id, OWNER_BLOGGER]);
      await audit(pool, OWNER_BLOGGER, 'job.published', { id: j.id, blogger_post: m.postId }, siteId); log.push(`job published by owner: ${j.title}`);
    } else needs.push({ kind: 'job', text: `Job draft waiting: ${j.title} — ${j.employer_name}`, link: editUrl(blogId, m.postId) });
  }
  for (const j of await all(pool, `SELECT id, title FROM job_submissions WHERE site_id=$1 AND status='published' AND valid_through < current_date`, [siteId])) {
    const m = await getMap(`blogger:job:${j.id}`); if (!m?.postId || m.expired) continue;
    await client.revert(blogId, m.postId).catch(() => {}); await setMap(`blogger:job:${j.id}`, { ...m, expired: true }); log.push(`job closed, reverted to draft: ${j.title}`);
  }
}

async function report(needs: Need[], log: string[], out: Record<string, unknown>, env: NodeJS.ProcessEnv) {
  const ks = await killSwitch();
  const pub = await all(pool, `SELECT r.title, rel.canonical_url, rel.published_at FROM releases rel JOIN revisions r ON r.id=rel.revision_id WHERE rel.status='published' ORDER BY rel.published_at DESC LIMIT 10`);
  const counts = await one(pool, `SELECT (SELECT count(*)::int FROM articles WHERE state='published') published, (SELECT count(*)::int FROM tasks WHERE status IN ('queued','researching','drafting')) queued,
    (SELECT count(*)::int FROM articles WHERE state='review') in_review, (SELECT count(*)::int FROM job_submissions WHERE status='published' AND valid_through >= current_date) jobs_live`);
  const blocked = await all(pool, `SELECT DISTINCT ON (engine_id) engine_id, status, output->>'reason' reason FROM engine_runs ORDER BY engine_id, started_at DESC`).catch(() => []);
  const fail = await all(pool, `SELECT t.id, t.status, t.last_error err FROM tasks t WHERE t.status IN ('failed','blocked') AND t.updated_at > now() - interval '2 days' ORDER BY t.updated_at DESC LIMIT 8`).catch(() => []);
  const now = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const md = [`# TechAI status`, `Last run: **${now}** · Publishing: **${ks.active ? 'OFF (kill switch)' : 'ON'}**`, '',
    `Published articles: **${counts.published}** · In owner review: **${counts.in_review}** · Writing queue: **${counts.queued}** · Live jobs: **${counts.jobs_live}**`, '',
    `## Needs you (${needs.length})`, ...(needs.length ? needs.map((n) => `- [ ] ${n.text}${n.link ? ` — [open in Blogger](${n.link})` : ''}`) : ['- Nothing right now.']), '',
    `## This run`, ...(log.length ? log.map((x) => `- ${x}`) : ['- No content changes.']), '',
    `## Latest published`, ...(pub.length ? pub.map((p: any) => `- [${p.title}](${p.canonical_url})`) : ['- None yet.']), '',
    `## Engines (latest result)`, ...blocked.map((b: any) => `- ${b.engine_id}: ${b.status}${b.reason ? ` — ${b.reason}` : ''}`), '',
    ...(fail.length ? ['## Recent task problems', ...fail.map((f: any) => `- ${f.status}: ${String(f.err ?? '').slice(0, 160)}`), ''] : []),
    `<details><summary>Raw run output</summary>\n\n\`\`\`json\n${JSON.stringify(out, null, 1).slice(0, 6000)}\n\`\`\`\n</details>`].join('\n');
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, md);
  if (env.STATUS_FILE) writeFileSync(env.STATUS_FILE, md);
  if (env.GITHUB_TOKEN && env.GITHUB_REPOSITORY) {
    const gh = (path: string, init: RequestInit = {}) => fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`, { ...init, headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' } });
    try {
      const list: any = await (await gh('/issues?labels=techai-status&state=open&per_page=1')).json();
      if (Array.isArray(list) && list[0]) await gh(`/issues/${list[0].number}`, { method: 'PATCH', body: JSON.stringify({ body: md }) });
      else await gh('/issues', { method: 'POST', body: JSON.stringify({ title: 'TechAI status (updated every run)', body: md, labels: ['techai-status'] }) });
    } catch (e) { console.error('status issue update failed:', (e as Error).message); }
  }
  console.log(md);
}

export async function runOnce(env: NodeJS.ProcessEnv = process.env) {
  const needs: Need[] = []; const log: string[] = []; const out: Record<string, unknown> = {};
  const cfg: BloggerConfig = JSON.parse(readFileSync(env.BLOGGER_CONFIG ?? new URL('../../blogger/config.json', import.meta.url).pathname, 'utf8'));
  const ids = await syncConfig(cfg, env, needs);
  let client: BloggerClient | null = null;
  try { client = new BloggerClient({ clientId: env.GOOGLE_CLIENT_ID ?? '', clientSecret: env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: env.BLOGGER_REFRESH_TOKEN ?? '' }); }
  catch (e) { needs.push({ kind: 'setup', text: (e as Error).message }); }
  if (client && /^\d{5,25}$/.test(cfg.techai?.blog_id ?? '')) {
    try { const b = await client.blog(cfg.techai.blog_id); out.techai_blog = b?.url; } catch (e) { needs.push({ kind: 'setup', text: `Cannot reach the TechAI blog: ${(e as Error).message}` }); client = null; }
  }

  const sites = await all(pool, `SELECT id, site_kind FROM sites WHERE NOT paused`);
  for (const s of sites) for (const [id, every] of Object.entries(ENGINE_EVERY) as [EngineId, number][]) {
    if (id === 'jobs' && s.site_kind !== 'jobs') continue;
    if (s.site_kind === 'jobs' && id !== 'jobs') continue;
    if (await due(`engine:${id}:${s.id}`, every)) out[`engine:${id}`] = (await runEngine(id, { siteId: s.id }).catch((e) => ({ status: `error: ${(e as Error).message.slice(0, 120)}` }))).status;
  }
  if (sites.some((s: any) => s.id === ids.techai) && await due(`plan:${ids.techai}`, 86400)) out.plan = await planFromOpportunities(ids.techai, (t) => enqueueTopic(ids.techai, t));

  const llm = await llmFromConfig();
  const deadline = Date.now() + 25 * 60_000;                                       // stay well inside the Actions job limit
  for (const { id } of await nextRunnable()) { if (Date.now() > deadline) break; out[`task:${id.slice(0, 8)}`] = (await runEditorialTask(id, { llm }).catch((e) => ({ status: `error: ${(e as Error).message.slice(0, 160)}` }))).status; }

  if (client) {
    const cms = new BloggerCms(client, cfg.techai.blog_id, () => ['TechAI']);
    const before = (await one(pool, `SELECT count(*)::int n FROM releases WHERE status='published'`)).n;
    out.outbox = await processOutbox(releaseHandlers(cms));
    const after = (await one(pool, `SELECT count(*)::int n FROM releases WHERE status='published'`)).n;
    if (after > before) log.push(`${after - before} article(s) published on Blogger`);
    await reviewDrafts(client, cfg.techai.blog_id, ids.techai, needs, log).catch((e) => needs.push({ kind: 'error', text: `review drafts: ${(e as Error).message}` }));
    if (/^\d{5,25}$/.test(cfg.jobs?.blog_id ?? '') && !(await killSwitch()).active) await jobDrafts(client, cfg.jobs.blog_id, ids.jobs, needs, log).catch((e) => needs.push({ kind: 'error', text: `jobs: ${(e as Error).message}` }));
  }
  const dead = (await one(pool, `SELECT count(*)::int n FROM outbox WHERE processed_at IS NULL AND attempts >= 3`)).n;
  if (dead) needs.push({ kind: 'error', text: `${dead} publish job(s) failed 3 times — see "Raw run output"` });
  const susp = await all(pool, `SELECT agent_id FROM agents WHERE suspended`);
  for (const a of susp) needs.push({ kind: 'blocked', text: `Agent ${a.agent_id} is suspended after repeated QC failures. Check "Recent task problems"; to reinstate set reinstate_agents {"${a.agent_id}": "YYYY-MM-DD"} (today) in config` });
  await report(needs, log, out, env);
  return { needs, log, out };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  try { await runOnce(); } catch (e) { console.error('run failed:', (e as Error).stack ?? e); process.exitCode = 1; }
  finally { await pool.end().catch(() => {}); }
}
