// V5 dashboard screens: network overview, sites (factory), industries, engines, distribution, expert reviews, alerts,
// free-resource usage and owner setup. Every control is a CSRF-protected POST by the authenticated owner and is audited.
import { pool, one, all } from '../db.ts';
import type { Principal } from '../core/auth.ts';
import { page, csrfIn, tbl, statusCls, fmt, esc } from './ui.ts';
import { killSwitch } from '../core/emergency.ts';
import { budgetSnapshot, registerZeroCostProvider } from '../core/costguard.ts';
import * as mon from '../monetization/service.ts';
import * as rel from '../publish/release.ts';
import { putSecret, hasSecret } from '../core/vault.ts';
import { registerSource, revokeSource } from '../agents/fetcher.ts';
import { setSmtpConfig, smtpConfig } from '../core/mailer.ts';
import { setOffsite, offsiteConfig } from '../core/offsite.ts';
import { ackAlert } from '../core/alerts.ts';
import { createSite, checkActivation, activateSite, rotatePreview, setFactoryBaseHost, factoryBaseHost } from '../network/factory.ts';
import { provisionHub, setIndustryState, addSynonym, measuredRpm } from '../network/industries.ts';
import { engineStatus, setEngine, runEngine, type EngineId } from '../engines/index.ts';
import { withdrawDistribution } from '../engines/distribution.ts';
import { audit } from '../core/audit.ts';

type R = { flash: string; err?: boolean; redirect?: string } | null;
const isUuid = (x: string | null) => !!x && /^[0-9a-f-]{36}$/.test(x);
const v = (x: unknown) => (x === null || x === undefined || x === '' ? '<span class="m">unavailable</span>' : esc(String(x)));
async function appState(key: string) { return (await one(pool, `SELECT value FROM app_state WHERE key=$1`, [key]))?.value ?? null; }
async function setState(key: string, val: unknown, actor: string) { await pool.query(`INSERT INTO app_state(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [key, JSON.stringify(val)]); await audit(pool, actor, 'setup.updated', { key }); }

export async function v5Post(a: string, f: URLSearchParams, p: Principal, site: any): Promise<R> {
  const g = (k: string) => (f.get(k) ?? '').trim();
  switch (a) {
    case '/sites:create': { const r = await createSite({ slug: g('slug'), name: g('name'), template: (g('template') || 'industry') as any, tagline: g('tagline'), industries: g('industries').split(',').map((x) => x.trim()).filter(Boolean) }, p.id);
      return { flash: r.created ? `Private site created at ${r.domain ?? '(no hostname yet)'}. Preview token (shown once, copy it now): ${r.previewToken}` : 'A site with that slug already exists.' }; }
    case '/sites:check': { const c = await checkActivation(g('id')); return { flash: c.passed ? 'All activation checks pass.' : `Not ready: ${c.items.filter((i) => !i.ok).map((i) => `${i.id} (${i.detail})`).join('; ')}`, err: !c.passed }; }
    case '/sites:activate': await activateSite(g('id'), p.id); return { flash: 'Site activated (public).' };
    case '/sites:preview': return { flash: `New preview token (shown once): ${await rotatePreview(g('id'), p.id)}` };
    case '/sites:identity': { const pi = { legal_name: g('legal_name'), address: g('address'), contact_email: g('contact_email'), grievance_officer: g('grievance_officer'), grievance_email: g('grievance_email') };
      for (const k of Object.keys(pi) as (keyof typeof pi)[]) if (!pi[k]) delete pi[k];
      await pool.query(`UPDATE sites SET publisher_identity = publisher_identity || $2::jsonb WHERE id=$1`, [g('id') || site.id, JSON.stringify(pi)]); await audit(pool, p.id, 'site.identity', { fields: Object.keys(pi) }, g('id') || site.id); return { flash: 'Publisher identity saved.' }; }
    case '/sites:capacity': await pool.query('UPDATE sites SET weekly_capacity=$2 WHERE id=$1', [g('id'), Math.max(0, Math.min(50, Number(g('capacity')) || 0))]); return { flash: 'Weekly capacity updated.' };
    case '/industries:state': await setIndustryState(g('id'), g('state'), p.id); return { flash: `${g('id')} → ${g('state')}` };
    case '/industries:hub': await provisionHub(pool, site.id, g('id'), g('locale') || 'en', p.id); return { flash: `Hub provisioned on ${site.name} (noindex until it has enough real articles).` };
    case '/industries:synonym': await addSynonym(g('term'), g('id'), p.id); return { flash: 'Synonym saved.' };
    case '/industries:hubstate': await pool.query(`UPDATE industry_hubs SET state=$4 WHERE site_id=$1 AND industry_id=$2 AND locale=$3`, [site.id, g('id'), g('locale') || 'en', g('state') === 'paused' ? 'paused' : 'noindex']); await audit(pool, p.id, 'hub.state', { id: g('id'), state: g('state') }, site.id); return { flash: 'Hub updated.' };
    case '/engines:toggle': await setEngine(g('id') as EngineId, { enabled: g('enabled') ? g('enabled') === '1' : undefined, paused: g('paused') ? g('paused') === '1' : undefined }, p.id); return { flash: `Engine ${g('id')} updated.` };
    case '/engines:run': { const r = await runEngine(g('id') as EngineId, { siteId: site.id }); return { flash: `${g('id')}: ${r.status} — ${JSON.stringify(r.output).slice(0, 300)}`, err: r.status === 'failed' }; }
    case '/distribution:account': { await pool.query(`UPDATE distribution_accounts SET enabled=$2, approved_by=$3 WHERE id=$1 AND site_id=$4`, [g('id'), g('enabled') === '1', p.id, site.id]); await audit(pool, p.id, 'distribution.account', { id: g('id'), enabled: g('enabled') }, site.id); return { flash: 'Account updated.' }; }
    case '/distribution:addaccount': {
      const ch = g('channel'); if (!['email', 'telegram', 'linkedin', 'facebook', 'instagram', 'pinterest', 'whatsapp_channel', 'reddit', 'x'].includes(ch)) return { flash: 'Unknown channel', err: true };
      const api = ch === 'email' || (ch === 'telegram' && !!g('token'));
      if (ch === 'telegram' && g('token')) await putSecret(pool, `telegram:${site.slug}`, g('token'), p.id);
      await pool.query(`INSERT INTO distribution_accounts(site_id,channel,external_account,enabled,capability,vault_ref,approved_by) VALUES ($1,$2,$3,false,$4,$5,$6) ON CONFLICT (site_id,channel,external_account) DO UPDATE SET capability=$4, vault_ref=$5`,
        [site.id, ch, g('account') || 'manual-export', JSON.stringify({ api_send: api, verified_terms_url: g('terms') || null, verified_at: new Date().toISOString(), notes: api ? 'supported API endpoint' : 'draft export only' }), ch === 'telegram' ? `telegram:${site.slug}` : null, p.id]);
      return { flash: `${ch} account added (disabled until you enable it).` }; }
    case '/distribution:done': await pool.query(`UPDATE distribution_deliveries SET state='sent', external_id=coalesce($2, 'manual'), updated_at=now() WHERE id=$1 AND state='manual_required'`, [g('id'), g('ref') || null]); await audit(pool, p.id, 'distribution.manual_sent', { id: g('id') }, site.id); return { flash: 'Marked as posted manually.' };
    case '/distribution:withdraw': { const r = await withdrawDistribution(g('article'), p.id); return { flash: `Stopped ${r.stopped} pending deliveries; ${r.manualFollowUp.length} already-sent post(s) need manual removal.` }; }
    case '/reviews:expert': { await rel.recordExpertReview(g('revision'), p.id, { reviewer: g('reviewer'), qualification: g('qualification'), jurisdiction: g('jurisdiction'), approved: g('approved') === '1', notes: g('notes') }); return { flash: 'Expert review recorded against this exact revision.' }; }
    case '/reviews:release': { const id = await rel.releaseReviewed(g('revision'), p.id); return { flash: `Released (${id}). B08 publishes from the outbox.` }; }
    case '/alerts:ack': await ackAlert(g('id'), p.id); return { flash: 'Alert acknowledged.' };
    case '/setup:llm': {
      const key = g('provider').toLowerCase().replace(/[^a-z0-9-]/g, ''); if (!key) return { flash: 'provider key required', err: true };
      const kind = g('kind') === 'gemini' ? 'gemini' : 'openai_compatible'; const models = g('models').split(',').map((x) => x.trim()).filter(Boolean);
      if (!models.length || !/^https:\/\//.test(g('terms'))) return { flash: 'free model ids and the provider terms/pricing URL are required', err: true };
      if (g('apikey')) await putSecret(pool, `llm:${key}`, g('apikey'), p.id);
      await registerZeroCostProvider(pool, { provider: `llm:${key}`, kind: 'model', evidenceUrl: g('terms'), evidenceNote: g('note') || 'free tier', expiresAt: new Date(Date.now() + 90 * 864e5), approvedBy: p.id, quotaLimit: Math.max(1, Number(g('quota')) || 50), quotaPeriod: (['minute', 'day', 'month'].includes(g('period')) ? g('period') : 'day') as any, perSiteShare: 0.5, billingDisabledEvidence: g('billing') || undefined, commercialUseOk: g('commercial') === '1' });
      const list = ((await appState('llm_providers')) ?? []).filter((x: any) => x.providerKey !== key);
      list.push({ providerKey: key, kind, baseUrl: kind === 'gemini' ? undefined : g('baseurl'), secretName: `llm:${key}`, model: models[0], freeModels: models }); await setState('llm_providers', list, p.id);
      return { flash: `Model provider ${key} saved. It is used only while its billing-disabled evidence and commercial-use terms are recorded.` }; }
    case '/setup:fetcher': await registerZeroCostProvider(pool, { provider: 'web_fetch', kind: 'other', evidenceUrl: 'internal:public-pages', evidenceNote: 'Reading public pages of owner-authorised sources has no per-call charge; bandwidth is part of existing hosting.', expiresAt: new Date(Date.now() + 365 * 864e5), approvedBy: p.id, quotaLimit: Math.max(10, Number(g('quota')) || 500), quotaPeriod: 'day', perSiteShare: 0.5 }); return { flash: 'Web fetcher authorised (only for domains in the source registry).' };
    case '/setup:source': await registerSource(pool, { domain: g('domain'), label: g('label') || g('domain'), kind: g('kind') || 'official', termsUrl: g('terms'), approvedBy: p.id, minIntervalSec: Number(g('interval')) || 10, notes: g('notes') }); return { flash: `Source ${g('domain')} authorised.` };
    case '/setup:revoke': await revokeSource(pool, g('domain'), p.id); return { flash: `Source ${g('domain')} revoked.` };
    case '/setup:feed': { const u = g('url'); if (!/^https?:\/\//.test(u)) return { flash: 'URL required', err: true }; await pool.query(`INSERT INTO site_feeds(site_id,url,purpose,industry_hint,added_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [site.id, u, g('purpose') || 'trends', g('industry') || null, p.id]); return { flash: 'Feed added (its domain must also be in the source registry).' }; }
    case '/setup:smtp': { await setSmtpConfig({ host: g('host'), port: Number(g('port')) || 587, secure: g('secure') === '1', user: g('user'), from: g('from'), bulkAllowed: g('bulk') === '1', replyTo: g('replyto') || undefined }, p.id); if (g('password')) await putSecret(pool, 'smtp_password', g('password'), p.id);
      await registerZeroCostProvider(pool, { provider: 'smtp', kind: 'email', evidenceUrl: 'internal:existing-mailbox', evidenceNote: 'Owner\'s existing mailbox; sending within its contractual limit', expiresAt: new Date(Date.now() + 365 * 864e5), approvedBy: p.id, quotaLimit: Math.max(1, Number(g('limit')) || 100), quotaPeriod: 'day', billingDisabledEvidence: g('billing') || undefined, commercialUseOk: g('billing') ? true : false });
      return { flash: 'Email settings saved (password stored encrypted).' }; }
    case '/setup:owner': await setState('owner_contact', { email: g('email') }, p.id); return { flash: 'Owner alert email saved.' };
    case '/setup:offsite': await setOffsite(g('path'), p.id); return { flash: 'Off-site backup destination saved; the next nightly backup is copied there and restore-tested.' };
    case '/setup:basehost': await setFactoryBaseHost(g('host'), p.id); return { flash: 'Factory base hostname saved.' };
    case '/setup:hidedemo': await setState('public_hide_demo', { hide: g('hide') === '1' }, p.id); return { flash: `Demo content ${g('hide') === '1' ? 'hidden from' : 'shown on'} public pages.` };
  }
  return null;
}

export async function v5Get(path: string, url: URL, p: Principal, site: any, sites: any[], flash: string, err: boolean): Promise<string | null> {
  if (path === '/') {
    const ks = await killSwitch(); const b = await budgetSnapshot();
    const rows = await all(pool, `SELECT s.id, s.name, s.visibility, s.paused, s.site_kind, s.domain,
      (SELECT count(*)::int FROM articles a WHERE a.site_id=s.id AND a.published_revision_id IS NOT NULL AND NOT a.demo) live_articles,
      (SELECT count(*)::int FROM site_hits h WHERE h.site_id=s.id AND h.ts > now() - interval '7 days') pv7,
      (SELECT coalesce(sum(net_inr),0) FROM revenue_entries r WHERE r.site_id=s.id AND NOT r.is_demo AND r.status <> 'void' AND r.earned_on > current_date - 30) net30,
      (SELECT count(*)::int FROM revenue_entries r WHERE r.site_id=s.id AND NOT r.is_demo) rev_rows,
      (SELECT count(*)::int FROM alerts al WHERE al.site_id=s.id AND al.acknowledged_at IS NULL) alerts FROM sites s ORDER BY s.created_at`);
    const ap = await one(pool, `SELECT (SELECT count(*)::int FROM articles WHERE state='review') owner_reviews, (SELECT count(*)::int FROM job_submissions WHERE status='verified') jobs_to_publish,
      (SELECT count(*)::int FROM distribution_deliveries WHERE state='manual_required') manual_posts, (SELECT count(*)::int FROM sites WHERE visibility='private') private_sites,
      (SELECT count(*)::int FROM alerts WHERE acknowledged_at IS NULL AND severity='critical') critical, (SELECT count(*)::int FROM tasks WHERE dead_letter OR status='failed') failed_tasks,
      (SELECT count(*)::int FROM industry_registry) industries, (SELECT count(*)::int FROM industry_registry WHERE origin='discovered') discovered`);
    const eng = await engineStatus();
    return page(p, 'Overview — all properties', `<div class="grid"><div class="card"><div class="m">Global kill switch</div><div class="k ${ks.active ? 'bad' : 'ok'}">${ks.active ? 'ENGAGED' : 'released'}</div></div>
<div class="card"><div class="m">Additional spend this month (cap ₹${esc(b.cap_inr)})</div><div class="k">₹${fmt(b.spent)}</div><div class="m">${b.denied_last_30d} paid/over-quota calls denied (30d)</div></div>
<div class="card"><div class="m">Needs you</div><div class="m">${ap.owner_reviews} reviews · ${ap.jobs_to_publish} jobs to publish · ${ap.manual_posts} manual posts · ${ap.private_sites} private sites · ${ap.critical} critical alerts · ${ap.failed_tasks} failed tasks</div></div>
<div class="card"><div class="m">Industries</div><div class="k">${ap.industries}</div><div class="m">${ap.discovered} discovered automatically</div></div></div>
<h2>Properties</h2>${tbl(['Site', 'Visibility', 'Live articles', 'Pageviews 7d (first-party)', 'Net revenue 30d (INR, imported)', 'Open alerts'], rows.map((r: any) => [`<a href="/?site=${r.id}">${esc(r.name)}</a><div class="m">${esc(r.domain ?? 'no hostname')} · ${esc(r.site_kind)}</div>`, `<span class="${r.visibility === 'active' && !r.paused ? 'ok' : 'warn'}">${r.paused ? 'paused' : esc(r.visibility)}</span>`, String(r.live_articles), String(r.pv7), r.rev_rows ? `₹${fmt(r.net30)}` : '<span class="m">unavailable (no provider report imported)</span>', String(r.alerts)]))}
<h2>Growth engines</h2>${tbl(['Engine', 'Owner', 'State', 'Last run', 'Runs/failed 7d'], eng.map((e: any) => [esc(e.id), e.owner_agent, e.enabled ? (e.paused ? '<span class="warn">paused</span>' : '<span class="ok">enabled</span>') : '<span class="m">disabled</span>', e.last_run_at ? `${new Date(e.last_run_at).toISOString().slice(0, 16)} ${esc(e.last_status)}` : '—', `${e.runs_7d}/${e.failed_7d}`]))}
<p class="m">Revenue appears only from imported provider reports; traffic is first-party and cookieless. Anything not measured is shown as unavailable, never as zero.</p>`, flash, err);
  }
  if (path === '/sites') {
    const list = await all(pool, `SELECT s.*, (SELECT count(*)::int FROM industry_hubs h WHERE h.site_id=s.id) hubs, (SELECT count(*)::int FROM articles a WHERE a.site_id=s.id AND a.published_revision_id IS NOT NULL AND NOT a.demo) live FROM sites s ORDER BY created_at`);
    const base = await factoryBaseHost();
    return page(p, 'Sites (website factory)', `<p class="m">New sites start <strong>private</strong> (preview token only, noindex). They go public only after readiness checks pass and you activate them. Hostname: a sub-host of your authorised base hostname <strong>${v(base)}</strong>; no domain is bought.</p>
${tbl(['Site', 'Template', 'Visibility', 'Live / hubs', 'Weekly capacity', 'Checks', 'Actions'], list.map((s: any) => [`${esc(s.name)}<div class="m">${v(s.domain)}</div>`, esc(s.template), `<span class="${s.visibility === 'active' ? 'ok' : 'warn'}">${esc(s.visibility)}</span>`, `${s.live} / ${s.hubs}`,
  `<form method="post" action="/sites" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="capacity"><input type="hidden" name="id" value="${s.id}"><input name="capacity" size="2" value="${s.weekly_capacity}"><button>Set</button>`)}</form>`,
  s.activation_checks?.items ? s.activation_checks.items.map((i: any) => `<div class="${i.ok ? 'ok' : 'bad'}">${i.ok ? '✓' : '✗'} ${esc(i.id)}</div>`).join('') : '<span class="m">not checked</span>',
  `<form method="post" action="/sites" class="inline">${csrfIn(p, `<input type="hidden" name="id" value="${s.id}"><button name="do" value="check">Check</button>${s.visibility === 'private' ? '<button name="do" value="activate">Activate</button><button name="do" value="preview">New preview token</button>' : ''}`)}</form>`]))}
<h2>Create a private site</h2><form method="post" action="/sites" class="card">${csrfIn(p, `<input type="hidden" name="do" value="create"><p><input name="slug" placeholder="slug e.g. cloud" required> <input name="name" placeholder="Site name" required> <select name="template"><option>industry</option><option>magazine</option><option>jobs</option></select></p><p><input name="tagline" placeholder="tagline" size="40"> <input name="industries" placeholder="industry ids, comma separated" size="40"></p><button>Create (private)</button>`)}</form>
<h2>Publisher identity for ${esc(site.name)}</h2><form method="post" action="/sites" class="card">${csrfIn(p, `<input type="hidden" name="do" value="identity"><input type="hidden" name="id" value="${site.id}"><p><input name="legal_name" placeholder="Legal name" value="${esc(site.publisher_identity?.legal_name ?? '')}"> <input name="address" placeholder="Postal address" size="40" value="${esc(site.publisher_identity?.address ?? '')}"> <input name="contact_email" placeholder="Contact email" value="${esc(site.publisher_identity?.contact_email ?? '')}"></p><p><input name="grievance_officer" placeholder="Grievance officer (jobs sites)" value="${esc(site.publisher_identity?.grievance_officer ?? '')}"> <input name="grievance_email" placeholder="Grievance email" value="${esc(site.publisher_identity?.grievance_email ?? '')}"></p><button>Save</button>`)}</form>`, flash, err);
  }
  if (path === '/industries') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const list = await all(pool, `SELECT i.*, jsonb_array_length(i.evidence) ev, (SELECT state FROM industry_hubs h WHERE h.industry_id=i.id AND h.site_id=$1 LIMIT 1) hub,
      (SELECT count(*)::int FROM articles a WHERE a.industry_id=i.id AND a.published_revision_id IS NOT NULL AND NOT a.demo) live, (SELECT count(*)::int FROM industry_opportunities o WHERE o.industry_id=i.id AND o.state='open') opps FROM industry_registry i ORDER BY i.origin DESC, i.name`, [site.id]);
    const rows = [];
    for (const i of list.filter((x: any) => !q || x.name.toLowerCase().includes(q) || x.id.includes(q))) {
      const rpm = await measuredRpm(i.id);
      rows.push([`${esc(i.name)}<div class="m">${esc(i.id)} · ${esc(i.origin)}</div>`, `<span class="${i.risk === 'standard' ? 'ok' : i.risk === 'restricted' ? 'bad' : 'warn'}">${esc(i.risk)}</span>`, `<span class="${statusCls(i.state)}">${esc(i.state)}</span>`, String(i.ev), i.hub ?? '—', `${i.live} / ${i.opps}`, rpm.rpm === null ? `<span class="m">unavailable (${rpm.pageviews} pv)</span>` : `₹${rpm.rpm}`,
        `<form method="post" action="/industries" class="inline">${csrfIn(p, `<input type="hidden" name="id" value="${esc(i.id)}"><select name="state">${['candidate', 'exploring', 'active', 'paused', 'rejected'].map((s) => `<option${s === i.state ? ' selected' : ''}>${s}</option>`).join('')}</select><button name="do" value="state">Set</button>${i.risk !== 'restricted' && !i.hub ? '<button name="do" value="hub">Add hub</button>' : ''}${i.hub ? `<button name="do" value="hubstate">${i.hub === 'paused' ? 'Resume' : 'Pause'} hub</button><input type="hidden" name="state" value="${i.hub === 'paused' ? 'noindex' : 'paused'}">` : ''}`)}</form>`]);
    }
    return page(p, `Industries (${list.length})`, `<form method="get" class="inline"><input name="q" placeholder="filter" value="${esc(q)}"><button>Filter</button></form><p class="m">Expert-review industries never publish advice-like content without a qualified expert sign-off; restricted industries cannot get hubs. Measured RPM needs ≥1000 provider-reported pageviews in 28 days.</p>${tbl(['Industry', 'Risk', 'State', 'Evidence', `Hub on ${site.name}`, 'Live / open opportunities', 'Measured RPM', 'Actions'], rows)}
<h2>Add synonym</h2><form method="post" action="/industries" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="synonym"><input name="term" placeholder="term"><input name="id" placeholder="industry id"><button>Save</button>`)}</form>`, flash, err);
  }
  if (path === '/engines') {
    const eng = await engineStatus();
    return page(p, 'Growth engines', tbl(['Engine', 'Owner', 'Procedure', 'State', 'Last result', 'Controls'], eng.map((e: any) => [esc(e.id), e.owner_agent, `<span class="m">${esc(e.procedure)}</span>`, e.enabled ? (e.paused ? '<span class="warn">paused</span>' : '<span class="ok">enabled</span>') : '<span class="m">disabled</span>',
      `${esc(e.last_status ?? '—')}<pre class="m" style="white-space:pre-wrap;max-width:28rem">${esc(JSON.stringify(e.last_output ?? {}, null, 1).slice(0, 600))}</pre>`,
      `<form method="post" action="/engines" class="inline">${csrfIn(p, `<input type="hidden" name="id" value="${e.id}">${e.enabled ? '<button name="enabled" value="0">Disable</button>' : '<button name="enabled" value="1">Enable</button>'}${e.paused ? '<button name="paused" value="0">Resume</button>' : '<button name="paused" value="1">Pause</button>'}<input type="hidden" name="do" value="toggle">`)}</form><form method="post" action="/engines" class="inline">${csrfIn(p, `<input type="hidden" name="id" value="${e.id}"><button name="do" value="run">Run now on ${esc(site.name)}</button>`)}</form>`])), flash, err);
  }
  if (path === '/distribution') {
    const acc = await all(pool, `SELECT * FROM distribution_accounts WHERE site_id=$1 ORDER BY channel`, [site.id]);
    const dl = await all(pool, `SELECT d.id, d.state, d.attempts, d.last_error, d.external_id, a.channel, v.body, r.title FROM distribution_deliveries d JOIN distribution_variants v ON v.id=d.variant_id JOIN distribution_accounts a ON a.id=v.account_id JOIN revisions r ON r.id=v.revision_id WHERE a.site_id=$1 ORDER BY d.updated_at DESC LIMIT 60`, [site.id]);
    return page(p, `Distribution — ${site.name}`, `<p class="m">Only owner-authorised accounts on channels with a supported API send automatically (email to confirmed subscribers, Telegram Bot API). Everything else — LinkedIn articles/newsletters, WhatsApp Channel, Instagram, Reddit — is a ready-to-post draft. No engagement bait, no unsolicited messages.</p>
${tbl(['Channel', 'Account', 'API send', 'Enabled', ''], acc.map((x: any) => [esc(x.channel), esc(x.external_account), x.capability?.api_send ? 'yes' : 'draft only', x.enabled ? '<span class="ok">yes</span>' : 'no', `<form method="post" action="/distribution" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="account"><input type="hidden" name="id" value="${x.id}"><button name="enabled" value="${x.enabled ? '0' : '1'}">${x.enabled ? 'Disable' : 'Enable'}</button>`)}</form>`]))}
<form method="post" action="/distribution" class="card">${csrfIn(p, `<input type="hidden" name="do" value="addaccount"><select name="channel">${['email', 'telegram', 'linkedin', 'facebook', 'instagram', 'pinterest', 'whatsapp_channel', 'reddit', 'x'].map((c) => `<option>${c}</option>`).join('')}</select> <input name="account" placeholder="@channel / page / list"> <input name="token" type="password" placeholder="bot token (telegram only)" autocomplete="off"> <input name="terms" placeholder="API terms URL"><button>Add account</button>`)}</form>
<h2>Deliveries and drafts</h2>${tbl(['Article', 'Channel', 'State', 'Draft / error', ''], dl.map((d: any) => [esc(d.title), esc(d.channel), `<span class="${statusCls(d.state)}">${esc(d.state)}</span>`, `<pre class="m" style="white-space:pre-wrap;max-width:32rem">${esc((d.body?.text ?? d.body?.headline ?? '').slice(0, 700))}</pre>${d.last_error ? `<div class="bad m">${esc(d.last_error)}</div>` : ''}`,
  d.state === 'manual_required' ? `<form method="post" action="/distribution" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="done"><input type="hidden" name="id" value="${d.id}"><input name="ref" placeholder="post URL"><button>Mark posted</button>`)}</form>` : '']))}`, flash, err);
  }
  if (path === '/reviews') {
    const pend = await all(pool, `SELECT a.id article_id, r.id revision_id, r.title, r.sensitive, i.name industry, i.risk, (SELECT score FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' ORDER BY created_at DESC LIMIT 1) qc,
      (SELECT count(*)::int FROM reviews v WHERE v.revision_id=r.id AND v.kind='owner' AND v.decision='approve') owner_ok, (SELECT count(*)::int FROM expert_reviews e WHERE e.revision_id=r.id AND e.approved AND e.content_hash=r.content_hash) expert_ok
      FROM articles a JOIN revisions r ON r.id=a.current_revision_id LEFT JOIN industry_registry i ON i.id=a.industry_id WHERE a.state='review' AND a.site_id=$1 ORDER BY r.created_at DESC`, [site.id]);
    return page(p, 'Reviews needing a human', `<p class="m">High-stakes content (finance, health, law, tax, immigration…) needs your approval <strong>and</strong> a qualified expert's sign-off recorded here, bound to the exact revision. A disclaimer is not a substitute.</p>${tbl(['Article', 'Industry / risk', 'QC', 'Owner', 'Expert', 'Record expert review', 'Release'], pend.map((x: any) => [esc(x.title), `${v(x.industry)} <span class="m">${esc(x.risk ?? '')} ${esc(x.sensitive ?? '')}</span>`, String(x.qc ?? '—'), x.owner_ok ? '<span class="ok">✓</span>' : '<a href="/articles">approve in Articles</a>', x.expert_ok ? '<span class="ok">✓</span>' : (x.risk === 'expert_review' ? '<span class="bad">needed</span>' : 'n/a'),
      `<form method="post" action="/reviews" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="expert"><input type="hidden" name="revision" value="${x.revision_id}"><input name="reviewer" placeholder="expert name" size="12"><input name="qualification" placeholder="qualification / registration" size="18"><input name="jurisdiction" placeholder="jurisdiction" size="6"><select name="approved"><option value="1">approve</option><option value="0">reject</option></select><button>Record</button>`)}</form>`,
      `<form method="post" action="/reviews" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="release"><input type="hidden" name="revision" value="${x.revision_id}"><button>Release</button>`)}</form>`]))}`, flash, err);
  }
  if (path === '/alerts') {
    const al = await all(pool, `SELECT a.*, s.name site FROM alerts a LEFT JOIN sites s ON s.id=a.site_id ORDER BY (a.acknowledged_at IS NULL) DESC, a.created_at DESC LIMIT 100`);
    return page(p, 'Alerts', tbl(['When', 'Severity', 'Kind', 'Site', 'Message', ''], al.map((a: any) => [new Date(a.created_at).toISOString().slice(0, 16), `<span class="${a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : ''}">${esc(a.severity)}</span>`, esc(a.kind), v(a.site), esc(a.message), a.acknowledged_at ? `<span class="m">ack ${esc(a.acknowledged_by ?? '')}</span>` : `<form method="post" action="/alerts" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="ack"><input type="hidden" name="id" value="${a.id}"><button>Acknowledge</button>`)}</form>`])), flash, err);
  }
  if (path === '/resources') {
    const b = await budgetSnapshot(); const rs = await all(pool, `SELECT * FROM resource_samples ORDER BY at DESC LIMIT 12`);
    const perSite = await all(pool, `SELECT s.name, c.provider, count(*) FILTER (WHERE c.state IN ('reserved','settled'))::int used, count(*) FILTER (WHERE c.state='denied')::int denied FROM cost_ledger c LEFT JOIN sites s ON s.id=c.site_id WHERE c.created_at > now() - interval '24 hours' GROUP BY 1,2 ORDER BY 1,2`);
    const disk = await one(pool, `SELECT pg_database_size(current_database())::bigint db`);
    return page(p, 'Free-resource usage', `<div class="card"><p class="k">Additional monthly spend: ₹${fmt(b.spent)} of ₹${esc(b.cap_inr)} cap</p><p class="m">Existing infrastructure (server, mailbox, labour) is tracked separately and is not zero; see Budget.</p></div>
${tbl(['Provider', 'Kind', 'Quota used', 'Evidence expires', 'Circuit'], b.providers.map((x: any) => [esc(x.provider), esc(x.kind), `${x.quota_used}/${x.quota_limit} per ${esc(x.quota_period)}`, new Date(x.evidence_expires_at).toISOString().slice(0, 10), x.circuit_open ? '<span class="bad">open</span>' : 'closed']))}
<h2>Per-site use (24 h)</h2>${tbl(['Site', 'Provider', 'Calls', 'Denied'], perSite.map((x: any) => [v(x.name), esc(x.provider), String(x.used), String(x.denied)]))}
<h2>Server headroom</h2>${tbl(['At', 'Load (1m)', 'RAM free MB', 'Disk free MB', 'Pressure'], rs.map((r: any) => [new Date(r.at).toISOString().slice(0, 16), esc(r.load1), String(r.mem_free_mb), String(r.disk_free_mb), r.pressure ? '<span class="bad">yes</span>' : 'no']))}<p class="m">Database size: ${Math.round(Number(disk.db) / 1048576)} MB.</p>`, flash, err);
  }
  if (path === '/setup') {
    const llm = (await appState('llm_providers')) ?? []; const smtp = await smtpConfig(); const off = await offsiteConfig(); const owner = await appState('owner_contact'); const hide = await appState('public_hide_demo');
    const llmRows = await Promise.all(llm.map(async (x: any) => [esc(x.providerKey), esc(x.kind), esc(x.freeModels.join(', ')), (await hasSecret(x.secretName)) ? '<span class="ok">key stored</span>' : '<span class="bad">no key</span>']));
    const srcs = await all(pool, `SELECT * FROM source_registry ORDER BY domain`); const feeds = await all(pool, `SELECT * FROM site_feeds WHERE site_id=$1`, [site.id]);
    const fetchOk = await one(pool, `SELECT 1 x FROM zero_cost_providers WHERE provider='web_fetch'`);
    return page(p, 'Setup (owner-only credentials and approvals)', `<p class="m">Secrets are stored encrypted and never shown again. Nothing here buys, subscribes or enrols anything.</p>
<h2>Free model providers ${llm.length ? '' : '<span class="bad">— none: drafting is blocked</span>'}</h2>${tbl(['Provider', 'API', 'Free models', 'Key'], llmRows)}
<form method="post" action="/setup" class="card">${csrfIn(p, `<input type="hidden" name="do" value="llm"><p><input name="provider" placeholder="gemini / groq / openrouter" required> <select name="kind"><option value="gemini">Gemini API</option><option value="openai_compatible">OpenAI-compatible</option></select> <input name="baseurl" placeholder="https://api.groq.com/openai/v1 (OpenAI-compatible only)" size="34"></p><p><input name="models" placeholder="free model ids, comma separated" size="40" required> <input name="apikey" type="password" placeholder="API key" autocomplete="off"></p><p><input name="terms" placeholder="https:// pricing/terms page you checked" size="40" required> <input name="quota" placeholder="free quota" size="6"> <select name="period"><option>day</option><option>minute</option><option>month</option></select></p><p><input name="billing" placeholder="billing-disabled evidence, e.g. 'no card on project, checked 2026-12-09'" size="50"> <label><input type="checkbox" name="commercial" value="1"> terms allow commercial use</label></p><button>Save provider</button>`)}</form>
<h2>Web fetcher and sources ${fetchOk ? '<span class="ok">authorised</span>' : '<span class="bad">— not authorised: research and job checks are blocked</span>'}</h2><form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="fetcher"><input name="quota" placeholder="daily fetch quota" size="8"><button>Authorise web fetcher</button>`)}</form>
${tbl(['Domain', 'Kind', 'Terms', 'Checked', 'Allowed', ''], srcs.map((s: any) => [esc(s.domain), esc(s.kind), `<a href="${esc(s.terms_url)}">terms</a>`, new Date(s.terms_checked_at).toISOString().slice(0, 10), s.allowed ? 'yes' : 'no', `<form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="revoke"><input type="hidden" name="domain" value="${esc(s.domain)}"><button class="danger">Revoke</button>`)}</form>`]))}
<form method="post" action="/setup" class="card">${csrfIn(p, `<input type="hidden" name="do" value="source"><input name="domain" placeholder="domain e.g. rbi.org.in" required> <input name="label" placeholder="label"> <select name="kind"><option>official</option><option>regulator</option><option>employer</option><option>publisher_feed</option><option>dataset</option><option>other</option></select> <input name="terms" placeholder="terms/robots URL you reviewed" required size="30"> <input name="interval" placeholder="min seconds between fetches" size="6"><button>Authorise source</button>`)}</form>
<h2>Feeds for ${esc(site.name)}</h2>${tbl(['URL', 'Purpose', 'Industry'], feeds.map((x: any) => [esc(x.url), esc(x.purpose), v(x.industry_hint)]))}<form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="feed"><input name="url" placeholder="https://… RSS / careers page" size="40"><select name="purpose"><option>trends</option><option>competitor</option><option>jobs</option></select><input name="industry" placeholder="industry id (optional)"><button>Add feed</button>`)}</form>
<h2>Email (your existing mailbox) ${smtp ? `<span class="ok">${esc(smtp.host)}</span>` : '<span class="bad">— not configured: emails only queue</span>'}</h2><form method="post" action="/setup" class="card">${csrfIn(p, `<input type="hidden" name="do" value="smtp"><p><input name="host" placeholder="smtp host" required> <input name="port" placeholder="587" size="4"> <label><input type="checkbox" name="secure" value="1"> TLS (465)</label> <input name="user" placeholder="username"> <input name="password" type="password" placeholder="password" autocomplete="off"></p><p><input name="from" placeholder="Site Name &lt;desk@yourdomain&gt;" size="30" required> <input name="limit" placeholder="daily send limit" size="6"> <label><input type="checkbox" name="bulk" value="1"> this mailbox may send newsletters (not an OTP/transactional-only box)</label></p><p><input name="billing" placeholder="evidence the plan has no per-message/overage billing" size="50"></p><button>Save email</button>`)}</form>
<h2>Owner alerts</h2><form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="owner"><input name="email" type="email" placeholder="alert email" value="${esc(owner?.email ?? '')}"><button>Save</button>`)}</form>
<h2>Off-site backups ${off ? `<span class="ok">${esc(off.path)}</span>` : '<span class="bad">— not configured: production readiness blocked</span>'}</h2><p class="m">A directory on another machine or medium (rclone/sshfs/NFS mount or external disk). Every copy is read back and restore-tested. Keep an offline copy of the master key: <code>node scripts/key-escrow.ts export /media/usb/pubos-master.key</code>.</p><form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="offsite"><input name="path" placeholder="/mnt/offsite/pubos" size="30"><button>Save</button>`)}</form>
<h2>Factory hostname</h2><form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="basehost"><input name="host" placeholder="techaihub.duckdns.org"><button>Save</button>`)}</form>
<h2>Demo content</h2><form method="post" action="/setup" class="inline">${csrfIn(p, `<input type="hidden" name="do" value="hidedemo"><button name="hide" value="1">Hide demo from public</button><button name="hide" value="0">Show demo (staging)</button> <span class="m">currently ${hide?.hide ? 'hidden' : 'shown'}</span>`)}</form>`, flash, err);
  }
  void isUuid; void mon;
  return null;
}
