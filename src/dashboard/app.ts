// Private founder dashboard: owner-only, password + TOTP, HttpOnly SameSite=Strict session, CSRF on every POST.
// A small bearer-token JSON API serves agents (short-lived HMAC service tokens, permission-scoped).
import http from 'node:http';
import { pool, one, all } from '../db.ts';
import { config } from '../config.ts';
import { esc } from '../lib/html.ts';
import { login, logout, sessionPrincipal, servicePrincipal, can, type Principal } from '../core/auth.ts';
import { audit, verifyAuditChain, recentAudit } from '../core/audit.ts';
import { killSwitch, setKillSwitch, setSitePause, setFeatureFlag } from '../core/emergency.ts';
import { budgetSnapshot } from '../core/costguard.ts';
import { backup, restoreTest, listBackups } from '../core/backup.ts';
import * as mon from '../monetization/service.ts';
import * as rel from '../publish/release.ts';
import { InternalCms } from '../publish/cms.ts';
import { enqueueTopic } from '../agents/pipeline.ts';
import { verifyJob } from '../monetization/workflows.ts';

import { CSS, NAV, page, csrfIn, tbl, statusCls, fmt } from './ui.ts';
import { v5Get, v5Post } from './v5.ts';
const cookieOf = (req: http.IncomingMessage, n: string) => (req.headers.cookie ?? '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === n)?.[1];
const readBody = (req: http.IncomingMessage, max = 2_000_000) => new Promise<Buffer>((res, rej) => { let n = 0; const c: Buffer[] = []; req.on('data', (d) => { n += d.length; if (n > max) { rej(new Error('too large')); req.destroy(); } else c.push(d); }); req.on('end', () => res(Buffer.concat(c))); req.on('error', rej); });
async function sitesAll() { return all(pool, 'SELECT id, slug, name, visibility, paused, site_kind FROM sites ORDER BY created_at'); }
async function selectedSite(req: http.IncomingMessage, url: URL) { const q = url.searchParams.get('site') ?? cookieOf(req, 'pubos_site'); const s = q && /^[0-9a-f-]{36}$/.test(q) ? await one(pool, 'SELECT * FROM sites WHERE id=$1', [q]) : null; return s ?? one(pool, 'SELECT * FROM sites ORDER BY created_at LIMIT 1'); }
void CSS; void NAV;

const loginTries = new Map<string, { n: number; t: number }>();   // per-IP throttle in front of the per-account lockout
export function createDashboardServer() {
  return http.createServer(async (req, res) => {
    let selectorHtml = '', extraCookie: string[] = [];
    const send = (code: number, html: string, h: Record<string, string | string[]> = {}) => { html = html.replace('</header>', selectorHtml + '</header>'); if (extraCookie.length) h = { ...h, 'set-cookie': extraCookie }; res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", ...h }); res.end(html); };
    const json = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
    try {
      const url = new URL(req.url ?? '/', 'http://x'); const path = url.pathname.replace(/\/+$/, '') || '/';
      if (path === '/healthz') { await pool.query('SELECT 1'); return json(200, { ok: true }); }
      // ------------------------------------------------------------------ service API (agents)
      if (path.startsWith('/api/')) {
        const sp = await servicePrincipal((req.headers.authorization ?? '').replace(/^Bearer /i, '')) ?? await sessionPrincipal(cookieOf(req, 'pubos_session'));
        if (!sp) return json(401, { error: 'unauthorized' });
        if (sp.kind === 'owner' && req.method !== 'GET' && req.headers['x-csrf'] !== sp.csrf) return json(403, { error: 'csrf' });
        const site = await selectedSite(req, url); const m = path.split('/').filter(Boolean);
        let body: any = {}; if (req.method === 'POST') { try { body = JSON.parse((await readBody(req, 200_000)).toString() || '{}'); } catch { return json(400, { error: 'invalid JSON' }); } }
        try {
          if (m[1] === 'budget' && req.method === 'GET') { if (!can(sp, 'budget.read')) return json(403, { error: 'forbidden' }); return json(200, await budgetSnapshot()); }
          if (m[1] === 'metrics' && req.method === 'GET') { if (!can(sp, 'metrics.read')) return json(403, { error: 'forbidden' }); return json(200, { revenue: await mon.revenueSummary(site.id, { demo: false }), readiness: await mon.readiness(site.id) }); }
          if (m[1] === 'tasks' && !m[2] && req.method === 'POST') { if (!can(sp, 'tasks.create')) return json(403, { error: 'forbidden' }); const t = await enqueueTopic(site.id, { topic: String(body.topic ?? ''), locale: body.locale ?? 'en', category: body.category ?? 'technology', sourceUrls: Array.isArray(body.sourceUrls) ? body.sourceUrls : [] }, sp.id); return json(t ? 201 : 200, { task_id: t ?? null, duplicate: !t }); }
          if (m[1] === 'tasks' && m[2] && req.method === 'GET') { if (!can(sp, 'tasks.read')) return json(403, { error: 'forbidden' }); const t = await one(pool, 'SELECT id, kind, status, attempts, last_error, dead_letter, scope FROM tasks WHERE id=$1', [m[2]]); return t ? json(200, t) : json(404, { error: 'not found' }); }
          if (m[1] === 'revisions' && m[3] === 'review' && req.method === 'POST') {
            if (!can(sp, 'reviews.write')) return json(403, { error: 'forbidden' });
            const { auditRevision } = await import('../qc/engine.ts'); const q = await auditRevision(m[2]); return json(200, q);
          }
          if (m[1] === 'revisions' && m[3] === 'publish' && req.method === 'POST') {
            if (sp.kind !== 'agent' || !can(sp, 'release.publish')) return json(403, { error: 'service token with release.publish required' });
            try { const id = await rel.requestRelease(m[2], String(body.review_id), sp.id, body.owner_review_id ?? null); return json(202, { release_id: id }); } catch (e: any) { return json(409, { error: e.code ?? 'gate_failed' }); }
          }
          if (m[1] === 'site' && m[2] === 'pause' && req.method === 'POST') { if (sp.kind !== 'owner') return json(403, { error: 'owner only' }); await setSitePause(site.id, body.paused !== false, sp.id, String(body.reason ?? 'api')); return json(200, { paused: body.paused !== false }); }
        } catch (e: any) { return json(400, { error: e.code ?? e.message }); }
        return json(404, { error: 'not found' });
      }
      // ------------------------------------------------------------------ login
      if (path === '/login') {
        if (req.method === 'GET') return send(200, page(null, 'Sign in', `<form method="post" action="/login" class="card"><p><label>Email<br><input name="email" type="email" required autocomplete="username"></label></p><p><label>Password<br><input name="password" type="password" required autocomplete="current-password"></label></p><p><label>Authenticator code<br><input name="code" inputmode="numeric" pattern="[0-9]{6}" required autocomplete="one-time-code"></label></p><button>Sign in</button></form>`));
        const ipk = req.socket.remoteAddress ?? '?'; const now = Date.now(); const lt = loginTries.get(ipk);
        if (lt && now - lt.t < 15 * 60e3 && lt.n >= 20) return send(429, page(null, 'Sign in', '<p>Too many attempts from this network. Try again later.</p>', 'too many attempts', true));
        loginTries.set(ipk, lt && now - lt.t < 15 * 60e3 ? { n: lt.n + 1, t: lt.t } : { n: 1, t: now });
        const f = new URLSearchParams((await readBody(req, 5000)).toString());
        const r = await login(f.get('email') ?? '', f.get('password') ?? '', f.get('code') ?? '');
        if ('error' in r) return send(401, page(null, 'Sign in', `<p><a href="/login">Try again</a></p>`, r.error, true));
        res.writeHead(303, { location: '/', 'set-cookie': `pubos_session=${r.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${config.sessionHours * 3600}${config.appEnv === 'production' ? '; Secure' : ''}` }); return res.end();
      }
      const p = await sessionPrincipal(cookieOf(req, 'pubos_session'));
      if (!p) { res.writeHead(303, { location: '/login' }); return res.end(); }
      let flash = '', err = false, f = new URLSearchParams();
      if (req.method === 'POST') {
        f = new URLSearchParams((await readBody(req)).toString());
        if (f.get('_csrf') !== p.csrf) return send(403, page(p, 'Forbidden', '<p>Invalid or missing CSRF token.</p>'));
        if (path === '/logout') { await logout(cookieOf(req, 'pubos_session')!); res.writeHead(303, { location: '/login', 'set-cookie': 'pubos_session=; Max-Age=0; Path=/' }); return res.end(); }
        const site = await selectedSite(req, url);
        try {
          const a = path + ':' + (f.get('do') ?? '');
          const v5 = await v5Post(a, f, p, site);
          if (v5 !== null) { flash = v5.flash; err = !!v5.err; if (v5.redirect) { res.writeHead(303, { location: v5.redirect }); return res.end(); } }
          else
          if (a === '/safety:kill') { await setKillSwitch(f.get('active') === '1', p.id, f.get('reason') || 'dashboard'); flash = f.get('active') === '1' ? 'Global kill switch ENGAGED. All publishing and active monetization paused.' : 'Kill switch released. Publishing still requires per-site un-pause.'; }
          else if (a === '/safety:pause') { await setSitePause(site.id, f.get('paused') === '1', p.id, f.get('reason') || 'dashboard'); flash = 'Site pause updated.'; }
          else if (a === '/safety:flag') { await setFeatureFlag(f.get('enabled') === '1', p.id); flash = 'Auto-publish flag updated.'; }
          else if (a === '/safety:backup') { const file = await backup(); const rt: any = await restoreTest(file); flash = `Encrypted backup written; restore test ${rt?.ok === false ? 'FAILED' : 'passed'}.`; err = rt?.ok === false; }
          else if (a === '/monetization:transition') {
            const ev: Record<string, unknown> = {}; if (f.get('eligibility')) ev.eligibility = f.get('eligibility');
            await mon.transition(site.id, f.get('method')!, f.get('to')!, p.id, { termsUrl: f.get('terms_url') || undefined, termsVersion: f.get('terms_version') || undefined, termsDate: f.get('terms_date') || undefined, evidence: Object.keys(ev).length ? ev : undefined, feeDisclosure: f.get('fee') || undefined, feeAcknowledgedBy: f.get('fee_ack') === '1' ? p.id : undefined, credentialsRef: f.get('cred') || undefined }, f.get('note') ?? '');
            flash = `${f.get('method')} → ${f.get('to')}`;
          }
          else if (a === '/articles:owner_review') { await rel.ownerReview(f.get('revision')!, p.id, f.get('decision') === 'approve' ? 'approve' : 'reject', f.get('note') || 'dashboard'); flash = 'Owner review recorded against the exact revision hash.'; }
          else if (a === '/articles:takedown') { await rel.takedown(f.get('article')!, p.id, f.get('reason') || 'owner takedown', new InternalCms()); flash = 'Article taken down.'; }
          else if (a === '/articles:rollback') { await rel.rollbackTo(f.get('article')!, f.get('revision')!, p.id); flash = 'Rolled back to the selected previously-approved revision.'; }
          else if (a === '/locales:approve') { await pool.query('INSERT INTO locale_approvals(site_id, locale, native_reviewer, review_note, approved_by) VALUES ($1,$2,$3,$4,$5)', [site.id, f.get('locale'), f.get('reviewer'), f.get('note'), p.id]); await pool.query('UPDATE sites SET enabled_locales = (SELECT array_agg(DISTINCT x) FROM unnest(enabled_locales || $2::text) x) WHERE id=$1', [site.id, f.get('locale')]); await audit(pool, p.id, 'locale.approved', { locale: f.get('locale') }, site.id); flash = 'Locale approved and enabled.'; }
          else if (a === '/revenue:import') { const rows = mon.parseCsv(f.get('csv') ?? ''); const r = await mon.importRevenue(site.id, f.get('method')!, f.get('provider')!, rows as any, p.id, false); flash = `Imported: ${JSON.stringify(r)}`; }
          else if (a === '/queue:enqueue') { const t = await enqueueTopic(site.id, { topic: f.get('topic') ?? '', locale: f.get('locale') || 'en', category: f.get('category') || 'technology', sourceUrls: (f.get('sources') ?? '').split(/\s+/).filter(Boolean) }, p.id); flash = t ? 'Task queued.' : 'Duplicate topic: already queued.'; }
          else if (a === '/jobs:verify') { const r = await verifyJob(f.get('id')!, p.id); flash = r.pass ? 'Verified: apply link on employer domain, listing found at source, no applicant fee.' : `Verification failed: ${JSON.stringify(r.verification)}`; err = !r.pass; }
          else if (a === '/jobs:publish') { await pool.query(`UPDATE job_submissions SET status='published', published_by=$2, valid_through=coalesce($3::date, valid_through) WHERE id=$1`, [f.get('id'), p.id, f.get('valid_through') || null]); await audit(pool, p.id, 'job.published', { id: f.get('id') }); flash = 'Listing published.'; }
          else if (a === '/jobs:reject') { await pool.query(`UPDATE job_submissions SET status='rejected' WHERE id=$1`, [f.get('id')]); await audit(pool, p.id, 'job.rejected', { id: f.get('id') }); flash = 'Listing rejected.'; }
          else if (a === '/crm:status') { await pool.query('UPDATE crm_inquiries SET status=$2 WHERE id=$1', [f.get('id'), f.get('status')]); flash = 'Updated.'; }
          else if (a === '/audit:verify') { const v = await verifyAuditChain(pool); flash = v.ok ? `Audit chain intact (${v.checked} events).` : `AUDIT CHAIN BROKEN at #${v.brokenAt}`; err = !v.ok; }
          else return send(404, page(p, 'Not found', ''));
        } catch (e: any) { flash = `Refused: ${e.code ?? e.message}`; err = true; }
      }
      const site = await selectedSite(req, url);
      if (!site) return send(200, page(p, 'No site', '<p>No site configured. Create one under Sites or run the seed script.</p>'));
      if (url.searchParams.get('site') === site.id) extraCookie.push(`pubos_site=${site.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
      const allSites = await sitesAll();
      selectorHtml = `<form method="get" class="inline" action="${esc(path)}"><label class="m" for="sitesel">Site</label><select id="sitesel" name="site">${allSites.map((x: any) => `<option value="${x.id}"${x.id === site.id ? ' selected' : ''}>${esc(x.name)}${x.visibility === 'private' ? ' (private)' : ''}${x.paused ? ' (paused)' : ''}</option>`).join('')}</select><button>Switch</button></form>`;
      const v5html = await v5Get(path, url, p, site, allSites, flash, err);
      if (v5html !== null) return send(200, v5html);
      const demo = url.searchParams.get('demo') === '1';
      const demoToggle = `<p class="m">Showing <strong>${demo ? 'DEMO' : 'LIVE'}</strong> data only. <a href="?demo=${demo ? '0' : '1'}">Switch to ${demo ? 'live' : 'demo'}</a></p>`;
      // ------------------------------------------------------------------ pages
      if (path === '/') {
        const ks = await killSwitch(); const b = await budgetSnapshot(); const rv = await mon.revenueSummary(site.id, { demo });
        const counts = await all(pool, `SELECT status, count(*)::int n FROM tasks GROUP BY 1 ORDER BY 1`); const pub = await one(pool, `SELECT count(*) FILTER (WHERE NOT demo)::int live, count(*) FILTER (WHERE demo)::int demo FROM public_articles WHERE site_id=$1`, [site.id]);
        const pv = await one(pool, `SELECT count(*)::int n FROM site_hits WHERE site_id=$1 AND ts > now() - interval '7 days'`, [site.id]);
        const ag = await one(pool, `SELECT count(*) FILTER (WHERE enabled AND NOT suspended)::int ok, count(*) FILTER (WHERE suspended)::int susp FROM agents`);
        const mm = await all(pool, `SELECT state, count(*)::int n FROM monetization_activation WHERE site_id=$1 GROUP BY 1`, [site.id]);
        return send(200, page(p, 'Overview', `${demoToggle}<div class="grid"><div class="card"><div class="m">Kill switch</div><div class="k ${ks.active ? 'bad' : 'ok'}">${ks.active ? 'ENGAGED' : 'released'}</div><div class="m">${esc(ks.reason ?? '')}</div></div><div class="card"><div class="m">Site</div><div class="k ${site.paused ? 'bad' : 'ok'}">${site.paused ? 'paused' : 'running'}</div><div class="m">${esc(site.name)}</div></div><div class="card"><div class="m">Extra spend this month (cap ₹${esc(b.cap_inr)})</div><div class="k">₹${fmt(b.spent)}</div><div class="m">${b.denied_last_30d} paid calls denied (30d)</div></div><div class="card"><div class="m">Published articles</div><div class="k">${pub.live}</div><div class="m">${pub.demo} demo articles hidden from live totals</div></div><div class="card"><div class="m">Pageviews 7d (first-party, cookieless)</div><div class="k">${pv.n}</div></div><div class="card"><div class="m">Agents enabled</div><div class="k">${ag.ok}/12</div><div class="m">${ag.susp} suspended</div></div></div>
<h2>Revenue (${demo ? 'demo' : 'live'}, INR)</h2><div class="grid"><div class="card"><div class="m">Net</div><div class="k">₹${fmt(rv.net)}</div></div><div class="card"><div class="m">Ad RPM</div><div class="k">${rv.ad_rpm.value ? '₹' + rv.ad_rpm.value : 'n/a'}</div><div class="m">${esc(rv.ad_rpm.basis)}</div></div></div><p class="m">No revenue is shown unless it was imported from a real provider report; there are no estimates or placeholders.</p>
<h2>Tasks</h2>${tbl(['Status', 'Count'], counts.map((c: any) => [esc(c.status), String(c.n)]))}<h2>Monetization methods by state</h2>${tbl(['State', 'Methods'], mm.map((c: any) => [esc(c.state), String(c.n)]))}`, flash, err));
      }
      if (path === '/queue') {
        const t = await all(pool, `SELECT id, agent_id, status, attempts, dead_letter, last_error, scope->>'topic' topic, created_at FROM tasks ORDER BY created_at DESC LIMIT 100`);
        return send(200, page(p, 'Editorial queue', `<form method="post" action="/queue" class="card">${csrfIn(p, `<input type="hidden" name="do" value="enqueue"><p><label>Topic <input name="topic" required size="50"></label> <select name="category">${['ai', 'technology', 'software', 'business', 'startups', 'jobs'].map((c) => `<option>${c}</option>`).join('')}</select></p><p><label>Source URLs (one per line, official sources preferred)<br><textarea name="sources" rows="3" cols="60"></textarea></label></p><button>Queue topic</button>`)}</form>${tbl(['Topic', 'Agent', 'Status', 'Tries', 'Error', 'Created'], t.map((r: any) => [esc(r.topic ?? ''), r.agent_id, `<span class="${statusCls(r.status)}">${esc(r.status)}${r.dead_letter ? ' (dead letter)' : ''}</span>`, String(r.attempts), esc((r.last_error ?? '').slice(0, 120)), new Date(r.created_at).toISOString().slice(0, 16)]))}`, flash, err));
      }
      if (path === '/articles') {
        const a = await all(pool, `SELECT a.id, a.slug, a.locale, a.state, a.demo, a.published_revision_id, a.current_revision_id, r.title, r.id rev, r.created_at, (SELECT score FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' ORDER BY v.created_at DESC LIMIT 1) score, (SELECT decision FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' ORDER BY v.created_at DESC LIMIT 1) decision, (SELECT hard_block FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' ORDER BY v.created_at DESC LIMIT 1) hb FROM articles a JOIN revisions r ON r.id=a.current_revision_id WHERE a.site_id=$1 ORDER BY r.created_at DESC LIMIT 100`, [site.id]);
        return send(200, page(p, 'Articles, revisions and QC', tbl(['Title', 'State', 'QC score', 'Decision', 'Actions'], a.map((r: any) => [`${esc(r.title)} ${r.demo ? '<span class="demo">DEMO</span>' : ''}<div class="m">${esc(r.locale)}/${esc(r.slug)}</div>`, `<span class="${statusCls(r.state)}">${esc(r.state)}</span>`, r.score ?? '—', r.decision ? `${esc(r.decision)}${r.hb ? ' (hard block)' : ''}` : '—',
          `<form method="post" action="/articles" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="owner_review"><input type="hidden" name="revision" value="${r.rev}"><input name="note" placeholder="note" size="14"><button name="decision" value="approve">Owner approve</button><button name="decision" value="reject" class="danger">Reject</button>`)}</form>${r.published_revision_id ? `<form method="post" action="/articles" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="takedown"><input type="hidden" name="article" value="${r.id}"><input name="reason" placeholder="reason" size="12" required><button class="danger">Take down</button>`)}</form>` : ''}`])), flash, err));
      }
      if (path === '/agents') {
        const a = await all(pool, `SELECT agent_id, name, enabled, suspended, consecutive_qc_failures, monetization_methods FROM agents ORDER BY agent_id`);
        return send(200, page(p, 'Agents', tbl(['ID', 'Name', 'Owns methods', 'Status'], a.map((r: any) => [r.agent_id, esc(r.name), esc((r.monetization_methods ?? []).join(', ')), r.suspended ? `<span class="bad">suspended after ${r.consecutive_qc_failures} consecutive QC failures (RCA in audit log)</span>` : r.enabled ? '<span class="ok">enabled</span>' : '<span class="warn">disabled</span>'])), flash, err));
      }
      if (path === '/budget') {
        const b = await budgetSnapshot(); const ledger = await all(pool, `SELECT provider, state, units, coalesce(actual_inr, reserved_inr) AS estimated_inr, deny_reason AS deny_code, created_at FROM cost_ledger ORDER BY created_at DESC LIMIT 40`);
        return send(200, page(p, 'Budget and free-tier quota', `<div class="card"><p class="k">Additional monthly spending limit: ₹${esc(b.cap_inr)}</p><p>Spent this month: ₹${fmt(b.spent)} · reserved: ₹${fmt(b.reserved)} · paid calls denied (30d): ${b.denied_last_30d}</p><p class="m">Existing infrastructure costs are tracked separately and never counted as additional spend.</p></div><h2>Approved zero-cost providers</h2>${tbl(['Provider', 'Kind', 'Quota used/limit', 'Evidence expires', 'Circuit'], b.providers.map((r: any) => [esc(r.provider), esc(r.kind), `${r.quota_used}/${r.quota_limit} per ${esc(r.quota_period)}`, new Date(r.evidence_expires_at).toISOString().slice(0, 10), r.circuit_open ? '<span class="bad">open</span>' : 'closed']))}<h2>Existing costs (separate)</h2>${tbl(['Item', '₹/month', 'Allocated %'], b.existing_costs_separate.map((r: any) => [esc(r.item), fmt(r.monthly_inr), esc(r.allocated_pct)]))}<h2>Recent ledger</h2>${tbl(['Provider', 'State', 'Units', 'Est ₹', 'Deny code', 'When'], ledger.map((r: any) => [esc(r.provider), esc(r.state), String(r.units), esc(r.estimated_inr), esc(r.deny_code ?? ''), new Date(r.created_at).toISOString().slice(0, 16)]))}`, flash, err));
      }
      if (path === '/monetization') {
        const ms = await mon.listMethods(site.id), rd = await mon.readiness(site.id);
        const states = ['evaluating', 'eligible', 'approved', 'active', 'paused', 'rejected', 'disabled'];
        return send(200, page(p, 'Monetization — 25 methods', `<div class="card"><strong>Readiness (facts, not promises)</strong><pre class="m" style="white-space:pre-wrap">${esc(JSON.stringify(rd, null, 1))}</pre></div><p class="m">A method becomes active only after: terms recorded, eligibility evidence, your approval, fee disclosure acknowledged, credentials reference (external accounts) and signed contract where required. Nothing is activated automatically.</p>${tbl(['ID', 'Method', 'Owner', 'State', 'Requirements', 'Change state'], ms.map((r: any) => [r.id, esc(r.name), r.owner_agent, `<span class="${statusCls(r.state)}">${esc(r.state)}</span>`, esc(r.requirements ?? ''), `<form method="post" action="/monetization" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="transition"><input type="hidden" name="method" value="${r.id}"><select name="to">${states.map((s) => `<option>${s}</option>`).join('')}</select><input name="terms_url" placeholder="terms URL" size="12"><input name="terms_version" placeholder="ver" size="4"><input name="terms_date" type="date"><input name="eligibility" placeholder="eligibility evidence" size="14"><input name="fee" placeholder="fee disclosure" size="12"><label><input type="checkbox" name="fee_ack" value="1"> ack</label><input name="cred" placeholder="vault ref" size="8"><button>Apply</button>`)}</form>`]))}`, flash, err));
      }
      if (path === '/revenue') {
        const rv = await mon.revenueSummary(site.id, { demo, from: url.searchParams.get('from') || undefined, to: url.searchParams.get('to') || undefined, methodId: url.searchParams.get('method') || undefined });
        if (url.searchParams.get('export') === '1') { res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="revenue.csv"' }); return res.end(await mon.exportCsv(site.id, { demo })); }
        const pays = await all(pool, `SELECT provider, period_start::text ps, period_end::text pe, currency, expected_net, received, difference, reference FROM payouts WHERE site_id=$1 ORDER BY paid_on DESC LIMIT 20`, [site.id]).catch(() => []);
        return send(200, page(p, 'Revenue and payouts', `${demoToggle}<form class="inline card" method="get"><input type="hidden" name="demo" value="${demo ? 1 : 0}"><label>From <input type="date" name="from"></label><label>To <input type="date" name="to"></label><label>Method <input name="method" size="4" placeholder="M01"></label><button>Filter</button> <a href="?export=1&demo=${demo ? 1 : 0}">Export CSV</a></form><div class="grid"><div class="card"><div class="m">Gross</div><div class="k">₹${fmt(rv.gross)}</div></div><div class="card"><div class="m">Net (after fees/refunds/withholding)</div><div class="k">₹${fmt(rv.net)}</div></div><div class="card"><div class="m">Incremental cost</div><div class="k">₹${fmt(rv.incremental_cost_inr)}</div></div><div class="card"><div class="m">Net after allocated existing costs</div><div class="k">₹${fmt(rv.net_before_tax_fully_allocated)}</div></div></div><h2>By status</h2>${tbl(['Status', 'Net ₹', 'Rows'], rv.by_status.map((r: any) => [esc(r.status), fmt(r.net_inr), String(r.n)]))}<h2>By method</h2>${tbl(['Method', 'Gross ₹', 'Net ₹', 'Rows'], rv.by_method.map((r: any) => [esc(r.method_id), fmt(r.gross_inr), fmt(r.net_inr), String(r.n)]))}<h2>Payouts</h2>${tbl(['Provider', 'Period', 'Expected', 'Received', 'Variance', 'Ref'], pays.map((r: any) => [esc(r.provider), `${r.ps}–${r.pe}`, esc(r.expected_net ?? ''), esc(r.received), esc(r.difference ?? ''), esc(r.reference)]))}<h2>Import provider report (CSV)</h2><p class="m">Paste an official report. Columns: external_key, earned_on, currency, gross, fees, refunds, withholding, fx_inr, fx_source, status. Re-importing is idempotent. Blocked integrations (AdSense, GA4, Search Console) are fed this way until credentials exist.</p><form method="post" action="/revenue" class="card">${csrfIn(p, `<input type="hidden" name="do" value="import"><p><input name="method" placeholder="M01" size="5" required> <input name="provider" placeholder="provider, e.g. adsense_manual" required></p><p><textarea name="csv" rows="6" cols="80" required></textarea></p><button>Import</button>`)}</form>`, flash, err));
      }
      if (path === '/traffic') {
        const days = await all(pool, `SELECT date_trunc('day', ts)::date::text d, count(*)::int n FROM site_hits WHERE site_id=$1 AND ts > now() - interval '30 days' GROUP BY 1 ORDER BY 1 DESC`, [site.id]);
        const top = await all(pool, `SELECT path, count(*)::int n FROM site_hits WHERE site_id=$1 AND ts > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 15`, [site.id]);
        const ch = await all(pool, `SELECT channel, count(*)::int n FROM site_hits WHERE site_id=$1 AND ts > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC`, [site.id]);
        const ext = await all(pool, `SELECT source, max(day)::text latest, count(*)::int n FROM daily_metrics WHERE site_id=$1 AND source<>'first_party' GROUP BY 1`, [site.id]);
        return send(200, page(p, 'Traffic', `<p class="m">First-party, cookieless, bot-filtered. Google Search Console, GA4, Discover and AdSense reports appear here only after you import them or connect credentials; until then they show as unavailable, never as zero.</p><h2>Per day</h2>${tbl(['Day', 'Pageviews'], days.map((r: any) => [r.d, String(r.n)]))}<h2>Top pages</h2>${tbl(['Path', 'Views'], top.map((r: any) => [esc(r.path), String(r.n)]))}<h2>Channels</h2>${tbl(['Channel', 'Views'], ch.map((r: any) => [esc(r.channel), String(r.n)]))}<h2>Imported analytics</h2>${tbl(['Source', 'Latest day', 'Rows'], ext.map((r: any) => [esc(r.source), r.latest, String(r.n)]))}`, flash, err));
      }
      if (path === '/locales') {
        const la = await all(pool, `SELECT locale, native_reviewer, review_note, approved_by, approved_at FROM locale_approvals WHERE site_id=$1`, [site.id]);
        return send(200, page(p, 'Locales', `<p>Enabled: <strong>${esc(site.enabled_locales.join(', '))}</strong></p><p class="m">A non-default language goes live only after a named native-quality reviewer signs off and you approve.</p>${tbl(['Locale', 'Native reviewer', 'Note', 'Approved by', 'When'], la.map((r: any) => [r.locale, esc(r.native_reviewer), esc(r.review_note), esc(r.approved_by), new Date(r.approved_at).toISOString().slice(0, 10)]))}<form method="post" action="/locales" class="card">${csrfIn(p, `<input type="hidden" name="do" value="approve"><p><input name="locale" placeholder="hi" size="3" required> <input name="reviewer" placeholder="native reviewer name" required> <input name="note" placeholder="review note" size="40" required></p><button>Approve and enable</button>`)}</form>`, flash, err));
      }
      if (path === '/jobs') {
        const js = await all(pool, `SELECT j.id, j.title, j.employer_name, j.employer_domain, j.apply_url, j.status, j.remote, j.is_demo, j.verification, j.valid_through::text vt, s.name site FROM job_submissions j JOIN sites s ON s.id=j.site_id ORDER BY j.created_at DESC LIMIT 100`);
        return send(200, page(p, 'Job listings', `<p class="m">A listing goes public only after: (1) Verify — real check that the apply link is on the employer's domain, the job is listed there and no applicant fee is mentioned; (2) your Publish. Listings expire automatically (default 30 days). Enforced by the database.</p>${tbl(['Job', 'Site', 'Status', 'Checks', 'Actions'], js.map((r: any) => [`${esc(r.title)} ${r.is_demo ? '<span class="demo">DEMO</span>' : ''}<div class="m">${esc(r.employer_name)} · ${esc(r.employer_domain)} · ${r.remote ? 'remote' : 'on site'}</div><div class="m">${esc(r.apply_url)}</div>`, esc(r.site), `<span class="${statusCls(r.status)}">${esc(r.status)}</span>${r.vt ? `<div class="m">until ${r.vt}</div>` : ''}`, esc(JSON.stringify(r.verification ?? {}).slice(0, 200)), `<form method="post" action="/jobs" class="inline">${csrfIn(p, `<input type="hidden" name="id" value="${r.id}"><button name="do" value="verify">Verify</button><input type="date" name="valid_through"><button name="do" value="publish">Publish</button><button name="do" value="reject" class="danger">Reject</button>`)}</form>`]))}`, flash, err));
      }
      if (path === '/crm') {
        const q = await all(pool, `SELECT id, name, email, company, interest, message, status, created_at FROM crm_inquiries WHERE site_id=$1 ORDER BY created_at DESC LIMIT 50`, [site.id]);
        const leads = await all(pool, `SELECT name, email, company, status, consent_at FROM b2b_leads WHERE site_id=$1 ORDER BY consent_at DESC LIMIT 30`, [site.id]);
        const jobs = await all(pool, `SELECT employer_name, title, status, created_at FROM job_submissions WHERE site_id=$1 ORDER BY created_at DESC LIMIT 30`, [site.id]);
        const mq = await one(pool, `SELECT count(*) FILTER (WHERE status='queued')::int n FROM mail_queue WHERE site_id=$1`, [site.id]);
        return send(200, page(p, 'CRM, leads and outbound mail', `<p class="m">${mq.n} queued emails wait for manual sending: no SMTP is configured on the free stack and nothing is sent automatically.</p><h2>Inquiries</h2>${tbl(['Who', 'Interest', 'Message', 'Status', ''], q.map((r: any) => [`${esc(r.name)}<div class="m">${esc(r.email)}</div>`, esc(r.interest), esc(String(r.message).slice(0, 200)), esc(r.status), `<form method="post" action="/crm" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="status"><input type="hidden" name="id" value="${r.id}"><select name="status">${['new', 'contacted', 'quoted', 'won', 'lost', 'spam'].map((s) => `<option>${s}</option>`).join('')}</select><button>Set</button>`)}</form>`]))}<h2>Partner leads (consented)</h2>${tbl(['Name', 'Email', 'Company', 'Status'], leads.map((r: any) => [esc(r.name), esc(r.email), esc(r.company ?? ''), esc(r.status)]))}<h2>Job submissions awaiting verification</h2>${tbl(['Employer', 'Title', 'Status'], jobs.map((r: any) => [esc(r.employer_name), esc(r.title), esc(r.status)]))}`, flash, err));
      }
      if (path === '/safety') {
        const ks = await killSwitch(); const flag = await one(pool, `SELECT value FROM app_state WHERE key='feature_flag'`); const bk = listBackups();
        return send(200, page(p, 'Emergency controls, backups', `<div class="card"><p>Global kill switch: <strong class="${ks.active ? 'bad' : 'ok'}">${ks.active ? 'ENGAGED' : 'released'}</strong>. Engaging it blocks all releases, outbound publishing, paid-provider calls and pauses every active monetization method.</p><form method="post" action="/safety" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="kill"><input name="reason" placeholder="reason" required><button class="danger" name="active" value="1">Engage</button><button name="active" value="0">Release</button>`)}</form></div><div class="card"><p>Site "${esc(site.name)}": <strong>${site.paused ? 'paused' : 'running'}</strong></p><form method="post" action="/safety" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="pause"><input name="reason" placeholder="reason" required><button class="danger" name="paused" value="1">Pause site</button><button name="paused" value="0">Resume</button>`)}</form></div><div class="card"><p>Auto-publish feature flag: <strong>${esc(JSON.stringify(flag?.value ?? {}))}</strong></p><form method="post" action="/safety" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="flag"><button name="enabled" value="1">Enable</button><button name="enabled" value="0">Disable</button>`)}</form></div><div class="card"><form method="post" action="/safety" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="backup"><button>Run encrypted backup + restore test</button>`)}</form><p class="m">Backups: ${bk.length ? esc(bk.slice(-5).join(', ')) : 'none yet'}</p></div>`, flash, err));
      }
      if (path === '/audit') {
        const ev = await recentAudit(pool, 60);
        return send(200, page(p, 'Audit log (hash-chained)', `<form method="post" action="/audit" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="verify"><button>Verify chain integrity</button>`)}</form>${tbl(['#', 'Actor', 'Action', 'Details', 'When'], ev.map((r: any) => [String(r.seq), esc(r.actor), esc(r.action), esc(JSON.stringify(r.details).slice(0, 160)), new Date(r.created_at).toISOString().slice(0, 19)]))}`, flash, err));
      }
      send(404, page(p, 'Not found', '<p><a href="/">Overview</a></p>'));
    } catch (e) { console.error('dashboard error', (e as Error).message); try { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Internal error'); } catch { /* gone */ } }
  });
}
