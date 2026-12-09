// Independent public site. Runs as its own process with its own least-privilege DB role (pubos_site): it can only read public views and
// make narrow, column-restricted inserts. It has no access to users, sessions, drafts, revenue, reviews or secrets.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sitePool } from '../db.ts';
import { config, mediaDir } from '../config.ts';
import { esc } from '../lib/html.ts';
import { sha256, token } from '../lib/crypto.ts';
import { sanitizeHtml, textOf } from '../lib/sanitize.ts';
import { layout, adSlot, CSS, JS } from './templates.ts';
import { t, catName, CATEGORIES, LANG_NAMES } from './i18n.ts';
import { PAGE_TITLES, pageBody } from './pages.ts';
import { jobsHome, jobDetail, jobPostingLd, jobSlug, jobIdPrefix, jobsNav, jobSafetyBody } from './jobs.ts';

const FORM_SECRET = process.env.PUBOS_FORM_SECRET ?? randomBytes(24).toString('hex');
const BOT = /(bot|crawl|spider|slurp|curl|wget|python-requests|headless|lighthouse|monitor|uptime|preview)/i;
const buckets = new Map<string, { n: number; t: number }>();
const limited = (k: string, max = 8, win = 60000) => { const now = Date.now(); if (buckets.size > 50000) for (const [kk, v] of buckets) if (now - v.t > win) buckets.delete(kk); const b = buckets.get(k); if (!b || now - b.t > win) { buckets.set(k, { n: 1, t: now }); return false; } return ++b.n > max; };
const formToken = () => { const ts = Date.now().toString(36); return `${ts}.${createHmac('sha256', FORM_SECRET).update(ts).digest('hex').slice(0, 24)}`; };
const formOk = (tok: string) => { const [ts, sig] = (tok ?? '').split('.'); if (!ts || !sig) return false; const want = createHmac('sha256', FORM_SECRET).update(ts).digest('hex').slice(0, 24); const age = Date.now() - parseInt(ts, 36); return age > 1500 && age < 2 * 3600e3 && sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)); };

interface Site { id: string; slug: string; name: string; domain: string | null; default_locale: string; enabled_locales: string[]; paused: boolean; publisher_identity: any; site_kind: string; visibility: string; template: string; branding: any; preview_token_hash: string | null; }
let siteCache: { at: number; sites: Site[] } = { at: 0, sites: [] };
async function sites(): Promise<Site[]> { if (Date.now() - siteCache.at > 5000) siteCache = { at: Date.now(), sites: (await sitePool.query('SELECT id, slug, name, domain, default_locale, enabled_locales, paused, publisher_identity, site_kind, visibility, template, branding, preview_token_hash FROM sites')).rows }; return siteCache.sites; }
export const resetSiteCache = () => { siteCache.at = 0; };
async function resolveSite(host: string): Promise<Site | null> {
  const all = await sites(), h = host.split(':')[0].toLowerCase();
  return all.find((s) => s.domain && s.domain.toLowerCase() === h) ?? all.find((s) => s.slug === process.env.PUBOS_SITE_SLUG) ?? all[0] ?? null;
}
const body = (req: http.IncomingMessage, max = 20000) => new Promise<URLSearchParams>((res, rej) => { let n = 0; const c: Buffer[] = []; req.on('data', (d) => { n += d.length; if (n > max) { rej(new Error('too large')); req.removeAllListeners('data'); req.resume(); } else c.push(d); }); req.on('end', () => res(new URLSearchParams(Buffer.concat(c).toString('utf8')))); req.on('error', rej); });
const cookieVal = (req: http.IncomingMessage, n: string) => (req.headers.cookie ?? '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === n)?.[1];
const ip = (req: http.IncomingMessage) => (process.env.PUBOS_TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '') || req.socket.remoteAddress || '?';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function createSiteServer() {
  return http.createServer(async (req, res) => {
    const nonce = token(12);
    const send = (status: number, html: string, extra: Record<string, string> = {}, adsHosts = false) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()', 'x-frame-options': 'DENY',
        'content-security-policy': `default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'nonce-${nonce}'${adsHosts ? ' https://pagead2.googlesyndication.com https://*.googlesyndication.com' : ''}; connect-src 'self'${adsHosts ? ' https://*.google.com https://*.googlesyndication.com' : ''}; frame-src ${adsHosts ? 'https://*.googlesyndication.com https://*.doubleclick.net' : "'none'"}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`, ...extra });
      res.end(html);
    };
    const redirect = (to: string, code = 302) => { res.writeHead(code, { location: to }); res.end(); };
    try {
      const url = new URL(req.url ?? '/', 'http://x'); let p: string; try { p = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/'; } catch { res.writeHead(400, { 'content-type': 'text/plain' }); return res.end('Bad request'); }
      if (p.includes('\0') || p.length > 300) { res.writeHead(400, { 'content-type': 'text/plain' }); return res.end('Bad request'); }
      if (p === '/_tls_ask') {     // Caddy on-demand TLS: certificates only for hosts of real, non-paused sites; localhost callers only
        const ra = req.socket.remoteAddress ?? ''; if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ra)) { res.writeHead(403); return res.end(); }
        const d = (url.searchParams.get('domain') ?? '').toLowerCase(); const ok = /^[a-z0-9.-]+$/.test(d) && (await sitePool.query('SELECT 1 FROM sites WHERE domain=$1 AND NOT paused', [d])).rows.length > 0;
        res.writeHead(ok ? 200 : 404); return res.end();
      }
      if (p === '/healthz') { await sitePool.query('SELECT 1'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
      if (p === '/assets/site.css') { res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' }); return res.end(CSS); }
      if (p === '/assets/site.js') { res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' }); return res.end(JS); }
      if (p.startsWith('/media/')) {
        const f = p.slice(7); if (!/^[a-z0-9][a-z0-9._-]{0,100}$/i.test(f) || f.includes('..')) { res.writeHead(404); return res.end(); }
        const fp = join(mediaDir, f); if (!existsSync(fp)) { res.writeHead(404); return res.end(); }
        const ct = ({ '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' } as any)[extname(f).toLowerCase()]; if (!ct) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': ct, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" }); return res.end(readFileSync(fp));
      }
      const site = await resolveSite(req.headers.host ?? '');
      if (!site) return send(503, '<h1>Not configured</h1>');
      const origin = site.domain ? `https://${site.domain}` : config.siteOrigin;
      // Private tenants (new factory sites) are invisible to the public: only an owner preview token opens them, always noindex.
      let previewing = false;
      if (site.visibility === 'private') {
        const tok = url.searchParams.get('preview') ?? cookieVal(req, 'pubos_preview');
        if (!tok || !site.preview_token_hash || sha256(tok) !== site.preview_token_hash) { if (p === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('User-agent: *\nDisallow: /\n'); } res.writeHead(404, { 'content-type': 'text/plain', 'x-robots-tag': 'noindex' }); return res.end('Not found'); }
        previewing = true; if (url.searchParams.get('preview')) res.setHeader('set-cookie', `pubos_preview=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600`);
      }
      const indexable = config.appEnv === 'production' && !!site.domain && !site.paused && !previewing;
      const locales = site.enabled_locales;
      if (p === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(indexable ? `User-agent: *\nAllow: /\nDisallow: /*/search\nSitemap: ${origin}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n'); }
      const adCfg = (await sitePool.query(`SELECT method_id, state, adsense_client, ads_txt_line FROM public_method_config WHERE site_id=$1`, [site.id])).rows;
      const active = (m: string) => adCfg.find((r) => r.method_id === m)?.state === 'active';
      if (p === '/ads.txt') { const a = adCfg.find((r) => r.method_id === 'M01' && r.state === 'active' && r.ads_txt_line); if (!a) { res.writeHead(404); return res.end('ads.txt is published only from an approved ad account'); } res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(a.ads_txt_line + '\n'); }
      const isJobs = site.site_kind === 'jobs';
      const jobsSite = (await sites()).find((s) => s.site_kind === 'jobs' && s.id !== site.id);
      const jobsUrl = jobsSite ? (jobsSite.domain ? `https://${jobsSite.domain}/${jobsSite.default_locale}/` : (process.env.PUBOS_JOBS_ORIGIN ? `${process.env.PUBOS_JOBS_ORIGIN}/${jobsSite.default_locale}/` : null)) : null;
      if (p === '/sitemap.xml' && isJobs) {
        const rows = (await sitePool.query(`SELECT id, title, employer_name, published_at FROM public_jobs WHERE site_id=$1 ORDER BY published_at DESC LIMIT 5000`, [site.id])).rows;
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locales.map((l) => `<url><loc>${esc(`${origin}/${l}/`)}</loc></url>`).join('')}${rows.map((j) => `<url><loc>${esc(`${origin}/${site.default_locale}/job/${jobSlug(j)}`)}</loc><lastmod>${new Date(j.published_at).toISOString()}</lastmod></url>`).join('')}</urlset>`);
      }
      if (p === '/sitemap.xml') {
        const rows = (await sitePool.query(`SELECT a.locale, a.slug, a.translation_group, a.published_at, a.last_corrected_at FROM public_articles a WHERE a.site_id=$1 ORDER BY a.published_at DESC LIMIT 5000`, [site.id])).rows;
        const tr = (await sitePool.query(`SELECT translation_group, locale, slug FROM public_translations WHERE site_id=$1`, [site.id])).rows;
        const urls = rows.map((r) => { const alts = r.translation_group ? tr.filter((x) => x.translation_group === r.translation_group) : []; return `<url><loc>${esc(`${origin}/${r.locale}/${r.slug}`)}</loc><lastmod>${new Date(r.last_corrected_at ?? r.published_at).toISOString()}</lastmod>${alts.length > 1 ? alts.map((x) => `<xhtml:link rel="alternate" hreflang="${esc(x.locale)}" href="${esc(`${origin}/${x.locale}/${x.slug}`)}"/>`).join('') : ''}</url>`; });
        const home = locales.map((l) => `<url><loc>${esc(`${origin}/${l}/`)}</loc></url>`);
        const hubs = (await sitePool.query(`SELECT locale, slug FROM public_hubs WHERE site_id=$1 AND state='indexable'`, [site.id])).rows.map((h) => `<url><loc>${esc(`${origin}/${h.locale}/i/${h.slug}`)}</loc></url>`);
        home.push(...hubs);
        res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${home.join('')}${urls.join('')}</urlset>`);
      }
      if (p === '/') return redirect(`/${site.default_locale}/`);
      if (p === '/switch') {
        const to = url.searchParams.get('to') ?? site.default_locale, from = url.searchParams.get('from') ?? '';
        if (!locales.includes(to)) return redirect(`/${site.default_locale}/`);
        const m = from.match(/^\/([a-z]{2})\/([a-z0-9-]+)$/);
        if (m) { const r = (await sitePool.query(`SELECT b.slug FROM public_translations a JOIN public_translations b ON a.translation_group=b.translation_group AND b.locale=$3 WHERE a.site_id=$1 AND a.locale=$2 AND a.slug=$4 LIMIT 1`, [site.id, m[1], to, m[2]])).rows[0]; if (r) return redirect(`/${to}/${r.slug}`); }
        return redirect(`/${to}/`);
      }
      const seg = p.split('/').filter(Boolean); const L = seg[0];
      if (!/^[a-z]{2}$/.test(L ?? '') || !locales.includes(L)) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end(`<!doctype html><title>Not found</title><h1>404</h1><p><a href="/${site.default_locale}/">Home</a></p>`); }
      const rest = seg.slice(1);
      const hit = (path: string, articleId: string | null = null) => {
        if (req.method !== 'GET' || BOT.test(req.headers['user-agent'] ?? '')) return;
        const ref = req.headers.referer ?? ''; let channel = 'direct'; try { if (ref) { const h = new URL(ref).hostname; channel = /(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex)\./i.test(h) ? 'search' : /(facebook|instagram|t\.co|twitter|x\.com|linkedin|reddit|whatsapp|telegram|youtube)/i.test(h) ? 'social' : h === (req.headers.host ?? '').split(':')[0] ? 'internal' : 'referral'; } } catch { /* ignore */ }
        sitePool.query('INSERT INTO site_hits(site_id, locale, path, article_id, channel, is_bot) VALUES ($1,$2,$3,$4,$5,false)', [site.id, L, path.slice(0, 200), articleId, channel]).catch(() => {});
      };
      const offers = await (async () => {
        const jobs = (await sitePool.query(`SELECT 1 FROM public_articles WHERE site_id=$1 AND kind='job' LIMIT 1`, [site.id])).rows.length > 0;
        const products = (await sitePool.query(`SELECT 1 FROM products WHERE site_id=$1 AND status='published' LIMIT 1`, [site.id])).rows.length > 0 && ['M22', 'M23', 'M24'].some(active);
        const membership = active('M21') && (await sitePool.query(`SELECT 1 FROM membership_plans WHERE site_id=$1 AND active LIMIT 1`, [site.id])).rows.length > 0;
        return { jobs, products, membership, advertise: true };
      })();
      const adsOn = active('M01') && !!adCfg.find((r) => r.method_id === 'M01')?.adsense_client;
      const placements = (await sitePool.query(`SELECT p.slot_key, p.reserved_height_px, p.network, p.format, p.position, p.method_id, c.image_uri, c.click_url, c.alt_text, c.label_text FROM ad_placements p LEFT JOIN ad_creatives c ON c.id=p.creative_id WHERE p.site_id=$1 AND p.enabled`, [site.id])).rows.filter((r) => active(r.method_id));
      const slot = (pos: string) => placements.filter((x) => x.position === pos).map((x) => adSlot(x, L, adCfg.find((r) => r.method_id === 'M01')?.adsense_client ?? null, x.image_uri ? x : null, nonce)).join('');
      const base = (o: Partial<Parameters<typeof layout>[0]> & { title: string; body: string; canonical: string }) => layout({ siteName: site.name, origin, locale: L, locales, nonce, path: p, showConsent: placements.length > 0, offers, nav: isJobs ? jobsNav(L) : undefined, jobsUrl, hideSearch: isJobs, robots: indexable ? undefined : 'noindex,nofollow', ...o });
      const hrefLang = (rows: { locale: string; slug: string }[]) => rows.length > 1 ? [...rows.map((x) => ({ hreflang: x.locale, href: `${origin}/${x.locale}/${x.slug}` })), { hreflang: 'x-default', href: `${origin}/${rows.find((x) => x.locale === site.default_locale)?.locale ?? rows[0].locale}/${(rows.find((x) => x.locale === site.default_locale) ?? rows[0]).slug}` }] : undefined;
      const demoSite = (await sitePool.query(`SELECT bool_or(demo) d FROM public_articles WHERE site_id=$1`, [site.id])).rows[0]?.d === true;
      const card = (a: any, img?: any) => `<article class="card">${img ? `<a href="/${a.locale}/${a.slug}" tabindex="-1" aria-hidden="true"><img src="${esc(img.uri)}" alt="" width="${img.width ?? 1600}" height="${img.height ?? 900}" loading="lazy"></a>` : ''}<div class="pad"><span class="pill">${esc(catName(a.locale, a.category))}</span><h2 class="h3"><a href="/${a.locale}/${a.slug}">${esc(a.title)}</a></h2><p class="meta">${esc(a.summary)}</p><p class="meta">${esc(t(L, 'published'))} ${new Date(a.published_at).toISOString().slice(0, 10)}</p></div></article>`;
      const heroes = async (revIds: string[]) => { if (!revIds.length) return new Map<string, any>(); const r = (await sitePool.query(`SELECT revision_id, uri, width, height, alt_text FROM public_assets WHERE is_hero AND revision_id = ANY($1)`, [revIds])).rows; return new Map(r.map((x) => [x.revision_id, x])); };
      const tagline = String(site.branding?.tagline ?? (isJobs ? 'Verified jobs, free for job seekers.' : 'Independent, sourced explainers on technology, business and work.'));
      const listing = async (where: string, args: unknown[], title: string, canonical: string, intro = '', o: { home?: boolean; robots?: string; feed?: string } = {}) => {
        const rows = (await sitePool.query(`SELECT article_id, revision_id, locale, slug, category, title, summary, published_at FROM public_articles WHERE site_id=$1 AND locale=$2 ${where} ORDER BY published_at DESC LIMIT 30`, [site.id, L, ...args])).rows;
        const h = await heroes(rows.map((r) => r.revision_id));
        const ld = o.home ? [{ '@context': 'https://schema.org', '@type': 'Organization', name: site.name, url: `${origin}/`, ...(site.branding?.logo ? { logo: `${origin}${site.branding.logo}` } : {}) },
          { '@context': 'https://schema.org', '@type': 'WebSite', name: site.name, url: `${origin}/${L}/`, inLanguage: L, potentialAction: { '@type': 'SearchAction', target: `${origin}/${L}/search?q={search_term_string}`, 'query-input': 'required name=search_term_string' } }] : undefined;
        return base({ title: o.home ? `${site.name} — ${tagline}` : `${title} — ${site.name}`, description: o.home ? tagline : `${title}: latest sourced articles from ${site.name}.`, canonical, demo: demoSite, jsonLd: ld, robots: o.robots ?? (indexable ? undefined : 'noindex,nofollow'),
          ogImage: site.branding?.share_image ? `${origin}${site.branding.share_image}` : undefined, feedUrl: o.feed ?? `/${L}/feed.xml`,
          body: `<h1>${esc(o.home ? site.name : title)}</h1>${o.home ? `<p class="meta">${esc(tagline)}</p>` : ''}${intro}${slot('header')}${rows.length ? `<div class="grid">${rows.map((r) => card(r, h.get(r.revision_id))).join('')}</div>` : `<p>${esc(t(L, 'empty'))}</p>`}${slot('footer')}` });
      };
      const sendFeed = async (where: string, args: unknown[], title: string, link: string) => {
        const rows = (await sitePool.query(`SELECT locale, slug, title, summary, published_at FROM public_articles WHERE site_id=$1 AND locale=$2 ${where} ORDER BY published_at DESC LIMIT 30`, [site.id, L, ...args])).rows;
        const x = (v: string) => esc(v);
        res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=900', 'x-content-type-options': 'nosniff', ...(indexable ? {} : { 'x-robots-tag': 'noindex' }) });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${x(title)}</title><link>${x(link)}</link><description>${x(tagline)}</description><language>${x(L)}</language><atom:link href="${x(origin + p)}" rel="self" type="application/rss+xml"/>${rows.map((r) => `<item><title>${x(r.title)}</title><link>${x(`${origin}/${r.locale}/${r.slug}`)}</link><guid isPermaLink="true">${x(`${origin}/${r.locale}/${r.slug}`)}</guid><pubDate>${new Date(r.published_at).toUTCString()}</pubDate><description>${x(r.summary)}</description></item>`).join('')}</channel></rss>`);
      };
      // ---------------------------------------------------------------- POST forms
      if (req.method === 'POST') {
        if (limited(`${ip(req)}:post`)) return send(429, '<h1>Too many requests</h1>');
        let f: URLSearchParams; try { f = await body(req); } catch { res.writeHead(413, { 'content-type': 'text/plain', connection: 'close' }); return res.end('Too large'); }
        if (rest[0] === 'newsletter' && rest[1] === 'unsubscribe' && f.get('List-Unsubscribe') === 'One-Click' && /^[a-f0-9]{64}$/.test(url.searchParams.get('h') ?? '')) {
          await sitePool.query(`UPDATE subscribers SET status='unsubscribed', unsubscribed_at=now() WHERE unsub_token_hash=$1`, [url.searchParams.get('h')]); res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('unsubscribed');
        }
        if (f.get('website')) return send(200, base({ title: 'Thanks', canonical: `${origin}${p}`, body: '<h1>Thanks</h1>' }));    // honeypot: silently accept
        if (!formOk(f.get('_t') ?? '')) return send(400, base({ title: 'Form expired', canonical: `${origin}${p}`, body: '<h1>Form expired</h1><p>Please go back, reload the page and try again.</p>' }));
        const done = (msg: string) => send(200, base({ title: msg, canonical: `${origin}${p}`, body: `<h1>${esc(msg)}</h1><p><a href="/${L}/">${esc(t(L, 'home'))}</a></p>` }));
        const bad = (msg: string) => send(422, base({ title: 'Check your details', canonical: `${origin}${p}`, body: `<h1>${esc(msg)}</h1><p><a href="javascript:history.back()">Back</a></p>` }));
        const email = (f.get('email') ?? '').trim().toLowerCase();
        if (rest[0] === 'contact' || rest[0] === 'advertise' || (rest[0] === 'products' && rest[2] === 'request') || (rest[0] === 'membership' && rest[1] === 'waitlist')) {
          const name = (f.get('name') ?? '').trim().slice(0, 120), msg = (f.get('message') ?? '').trim().slice(0, 4000);
          if (!EMAIL.test(email) || !name || msg.length < 10) return bad('Please complete all fields');
          const interest = rest[0] === 'products' ? `product:${rest[1]}`.slice(0, 40) : rest[0] === 'membership' ? 'membership' : rest[0] === 'advertise' ? 'advertising' : 'general';
          const spam = /(https?:\/\/\S+.*){3,}|viagra|casino|crypto giveaway/i.test(msg);
          if (!spam) await sitePool.query('INSERT INTO crm_inquiries(site_id,name,email,company,message,interest,source) VALUES ($1,$2,$3,$4,$5,$6,$7)', [site.id, name, email, (f.get('company') ?? '').slice(0, 120) || null, msg, interest, 'public_form']);
          return done('Thank you — we have received your message.');
        }
        if (rest[0] === 'newsletter' && !rest[1]) {
          if (!EMAIL.test(email) || f.get('consent') !== 'yes') return bad('Please enter a valid email and tick the consent box');
          const c = token(20), u = token(20);
          const r = await sitePool.query(`INSERT INTO subscribers(site_id,email,locale,confirm_token_hash,unsub_token_hash,consent_text) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (site_id,email) DO NOTHING`, [site.id, email, L, sha256(c), sha256(u), t(L, 'consentNews')]);
          if (r.rowCount) await sitePool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind) VALUES ($1,$2,$3,$4,'newsletter_confirm')`, [site.id, email, `Confirm your subscription to ${site.name}`, `Please confirm: ${origin}/${L}/newsletter/confirm?t=${c}\n\nUnsubscribe any time: ${origin}/${L}/newsletter/unsubscribe?t=${u}\n\nIf you did not request this, ignore this message.`]);
          return done('Check your inbox to confirm your subscription.');      // identical response whether or not the address existed (no enumeration)
        }
        if (rest[0] === 'newsletter' && rest[1] === 'unsubscribe') { const h = /^[a-f0-9]{64}$/.test(f.get('h') ?? '') ? f.get('h')! : sha256(f.get('t') ?? ''); await sitePool.query(`UPDATE subscribers SET status='unsubscribed', unsubscribed_at=now() WHERE unsub_token_hash=$1`, [h]); return done('You have been unsubscribed.'); }
        if (rest[0] === 'partner-enquiry') {
          if (!EMAIL.test(email) || f.get('consent') !== 'yes' || !(f.get('need') ?? '').trim()) return bad('Please complete all fields and give consent');
          await sitePool.query('INSERT INTO b2b_leads(site_id,name,email,company,need,consent_given,consent_text,consent_version) VALUES ($1,$2,$3,$4,$5,true,$6,$7)', [site.id, (f.get('name') ?? '').slice(0, 120), email, (f.get('company') ?? '').slice(0, 120) || null, (f.get('need') ?? '').slice(0, 2000), 'I agree that my details may be shared with the approved partner I am connected to for this enquiry only.', 'consent-v1']);
          return done('Thank you — your enquiry has been recorded.');
        }
        if ((rest[0] === 'jobs' && rest[1] === 'submit') || (isJobs && rest[0] === 'submit' && !rest[1])) {
          const apply = (f.get('apply_url') ?? '').trim();
          if (!EMAIL.test(email) || !/^https:\/\//.test(apply) || /(registration fee|security deposit|processing fee|pay to apply|training fee)/i.test(f.get('description') ?? '')) return bad('Listings must use an https apply link and must not charge applicants');
          await sitePool.query('INSERT INTO job_submissions(site_id,employer_name,employer_domain,contact_email,title,location,apply_url,description,employment_type,remote,salary_text) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [(isJobs ? site.id : (jobsSite?.id ?? site.id)), (f.get('employer') ?? '').slice(0, 120), (f.get('domain') ?? '').toLowerCase().slice(0, 120), email, (f.get('title') ?? '').slice(0, 160), (f.get('location') ?? '').slice(0, 120), apply.slice(0, 500), (f.get('description') ?? '').slice(0, 4000), ['FULL_TIME','PART_TIME','CONTRACTOR','TEMPORARY','INTERN','OTHER'].includes(f.get('employment_type') ?? '') ? f.get('employment_type') : 'FULL_TIME', f.get('remote') !== '0', (f.get('salary') ?? '').slice(0, 120) || null]);
          return done('Submitted. Listings are published only after we verify the employer and the listing.');
        }
        return send(404, '<h1>Not found</h1>');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, '<h1>Method not allowed</h1>', { allow: 'GET, HEAD, POST' });
      // ---------------------------------------------------------------- pages
      const formHead = () => `<input type="hidden" name="_t" value="${formToken()}"><div class="hp" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off"></label></div>`;
      const contactForm = (action: string, extra = '', btn = t(L, 'send')) => `<form class="stack" method="post" action="${action}">${formHead()}<label for="n">${esc(t(L, 'name'))}</label><input id="n" name="name" type="text" required maxlength="120" autocomplete="name"><label for="e">${esc(t(L, 'email'))}</label><input id="e" name="email" type="email" required autocomplete="email"><label for="c">${esc(t(L, 'company'))}</label><input id="c" name="company" type="text" maxlength="120">${extra}<label for="m">${esc(t(L, 'message'))}</label><textarea id="m" name="message" required minlength="10" maxlength="4000"></textarea><p><button>${esc(btn)}</button></p></form>`;
      if (isJobs) {
        const jobCols = 'id, is_demo, employer_name, employer_domain, title, location, apply_url, description, employment_type, remote, salary_text, valid_through, published_at';
        if (rest.length === 0) {
          hit(p); const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80), remoteOnly = url.searchParams.get('remote') === '1';
          const rows = (await sitePool.query(`SELECT ${jobCols} FROM public_jobs WHERE site_id=$1 AND ($2 = '' OR title ILIKE '%' || $3 || '%' OR employer_name ILIKE '%' || $3 || '%') AND (NOT $4 OR remote) ORDER BY published_at DESC LIMIT 60`, [site.id, q, q.replace(/[%_\\]/g, '\\$&'), remoteOnly])).rows;
          const ld = [{ '@context': 'https://schema.org', '@type': 'WebSite', name: site.name, url: `${origin}/${L}/` }];
          return send(200, base({ title: `${remoteOnly ? 'Work from home jobs' : 'Verified jobs'} — ${site.name}`, description: 'Verified work-from-home and remote jobs in India. Free for job seekers; every listing is checked against the employer website.', canonical: `${origin}/${L}/`, robots: (q || remoteOnly) ? 'noindex,follow' : undefined, jsonLd: ld, demo: rows.some((r: any) => r.is_demo), body: jobsHome(rows, L, q, remoteOnly) }), {}, adsOn);
        }
        if (rest[0] === 'job' && rest[1] && rest.length === 2) {
          const pre = jobIdPrefix(rest[1]); const j = pre ? (await sitePool.query(`SELECT ${jobCols} FROM public_jobs WHERE site_id=$1 AND id::text LIKE $2 || '%'`, [site.id, pre])).rows[0] : null;
          if (!j) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><meta charset=utf-8><title>Listing not available</title><h1>This listing has expired or does not exist</h1><p><a href="/${L}/">See current jobs</a></p>`); }
          if (rest[1] !== jobSlug(j)) return redirect(`/${L}/job/${jobSlug(j)}`, 301);
          hit(p); return send(200, base({ title: `${j.title} at ${j.employer_name} — ${site.name}`, description: `${j.title} at ${j.employer_name}. ${j.remote ? 'Work from home.' : j.location}`.slice(0, 160), canonical: `${origin}/${L}/job/${jobSlug(j)}`, jsonLd: j.is_demo ? [] : [jobPostingLd(j, origin, L)], demo: j.is_demo, body: jobDetail(j, L) }), {}, adsOn);
        }
        if (rest[0] === 'submit' && !rest[1]) return send(200, base({ title: `Post a job — ${site.name}`, canonical: `${origin}${p}`, robots: 'noindex', body: `<h1>Post a job</h1><p class="notice">Free to post. Listings must not charge applicants anything. We check that the apply link is on your company's own domain and that the job is listed there before publishing.</p><form class="stack" method="post" action="/${L}/submit">${formHead()}<label for="employer">Company name</label><input id="employer" name="employer" type="text" required><label for="domain">Company website domain</label><input id="domain" name="domain" type="text" required placeholder="example.com"><label for="title">Job title</label><input id="title" name="title" type="text" required><label for="location">Location (city or “India — remote”)</label><input id="location" name="location" type="text" required><label for="remote">Work from home?</label><select id="remote" name="remote"><option value="1">Yes, remote</option><option value="0">No, on site</option></select><label for="employment_type">Type</label><select id="employment_type" name="employment_type"><option value="FULL_TIME">Full time</option><option value="PART_TIME">Part time</option><option value="CONTRACTOR">Contract</option><option value="INTERN">Internship</option><option value="TEMPORARY">Temporary</option></select><label for="salary">Pay (optional)</label><input id="salary" name="salary" type="text" placeholder="₹25,000–35,000 / month"><label for="apply_url">Apply link (https, on your domain)</label><input id="apply_url" name="apply_url" type="text" required><label for="email">Contact email</label><input id="email" name="email" type="email" required><label for="description">Description</label><textarea id="description" name="description" required></textarea><p><button>Submit for verification</button></p></form>` }));
        if (rest[0] === 'job-safety' && !rest[1]) { hit(p); return send(200, base({ title: `Job safety — ${site.name}`, canonical: `${origin}${p}`, body: `<h1>How to spot a fake job</h1>${jobSafetyBody}` })); }
        const legal = rest.length === 1 && (PAGE_TITLES as any)[rest[0]];
        if (!legal) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><meta charset=utf-8><title>Not found</title><h1>404</h1><p><a href="/${L}/">Jobs</a></p>`); }
      }
      if (!isJobs && (rest[0] === 'jobs' || (rest[0] === 'category' && rest[1] === 'jobs')) && rest[1] !== 'submit' && jobsUrl) return redirect(jobsUrl, 301);
      if (rest.length === 0) {
        hit(`/${L}/`);
        const html = await listing('', [], t(L, 'latest'), `${origin}/${L}/`, '', { home: true });
        return send(200, html, {}, adsOn);
      }
      if (rest[0] === 'feed.xml' && rest.length === 1) return sendFeed('', [], `${site.name}`, `${origin}/${L}/`);
      if (rest[0] === 'i' && rest[1] && rest[2] === 'feed.xml') { const h = (await sitePool.query(`SELECT * FROM public_hubs WHERE site_id=$1 AND locale=$2 AND slug=$3`, [site.id, L, rest[1]])).rows[0]; if (!h) return send(404, '<h1>Not found</h1>'); return sendFeed('AND industry_id=$3', [h.industry_id], `${h.name} — ${site.name}`, `${origin}/${L}/i/${h.slug}`); }
      if (rest[0] === 'i' && rest[1] && rest.length === 2) {
        const h = (await sitePool.query(`SELECT * FROM public_hubs WHERE site_id=$1 AND locale=$2 AND slug=$3`, [site.id, L, rest[1]])).rows[0];
        if (!h) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><meta charset=utf-8><title>Not found</title><h1>404</h1><p><a href="/${L}/">${esc(t(L, 'home'))}</a></p>`); }
        hit(p); const thin = h.state !== 'indexable' || Number(h.published) < 1;     // empty/thin hubs stay noindex until useful
        return send(200, await listing('AND industry_id=$3', [h.industry_id], h.name, `${origin}/${L}/i/${h.slug}`, h.editorial_scope ? `<p class="meta">${esc(h.editorial_scope)}</p>` : '', { robots: thin ? 'noindex,follow' : undefined, feed: `/${L}/i/${h.slug}/feed.xml` }), {}, adsOn);
      }
      if (rest[0] === 'industries' && rest.length === 1) {
        const hubs = (await sitePool.query(`SELECT slug, name, published, state FROM public_hubs WHERE site_id=$1 AND locale=$2 ORDER BY name`, [site.id, L])).rows.filter((h) => Number(h.published) > 0);
        return send(200, base({ title: `Industries — ${site.name}`, canonical: `${origin}/${L}/industries`, body: `<h1>Industries</h1>${hubs.length ? `<ul class="hubs">${hubs.map((h) => `<li><a href="/${L}/i/${h.slug}">${esc(h.name)}</a> <span class="meta">(${h.published})</span></li>`).join('')}</ul>` : `<p>${esc(t(L, 'empty'))}</p>`}` }));
      }
      if (rest[0] === 'category' && rest[1] && rest[1] in CATEGORIES.en) { hit(p); return send(200, await listing('AND category=$3', [rest[1]], catName(L, rest[1]), `${origin}/${L}/category/${rest[1]}`), {}, adsOn); }
      if (rest[0] === 'search') {
        const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
        const rows = q ? (await sitePool.query(`SELECT revision_id, locale, slug, category, title, summary, published_at FROM public_articles WHERE site_id=$1 AND locale=$2 AND (tsv @@ plainto_tsquery('simple',$3) OR title ILIKE '%' || $4 || '%') ORDER BY ts_rank(tsv, plainto_tsquery('simple',$3)) DESC, published_at DESC LIMIT 20`, [site.id, L, q, q.replace(/[%_\\]/g, '\\$&')])).rows : [];
        const h = await heroes(rows.map((r) => r.revision_id));
        return send(200, base({ title: `${t(L, 'search')}: ${q}`, canonical: `${origin}/${L}/search`, robots: 'noindex,follow', demo: demoSite, body: `<h1>${esc(t(L, 'search'))}</h1><p class="meta">${q ? esc(q) : ''}</p>${rows.length ? `<div class="grid">${rows.map((r) => card(r, h.get(r.revision_id))).join('')}</div>` : `<p>${esc(t(L, 'noResults'))}</p>`}` }));
      }
      if (rest[0] === 'newsletter' && !rest[1]) { hit(p); return send(200, base({ title: t(L, 'newsletter'), canonical: `${origin}${p}`, body: `<h1>${esc(t(L, 'newsletter'))}</h1><form class="stack" method="post" action="/${L}/newsletter">${formHead()}<label for="e">${esc(t(L, 'email'))}</label><input id="e" name="email" type="email" required autocomplete="email"><p><label><input type="checkbox" name="consent" value="yes" required> ${esc(t(L, 'consentNews'))}</label></p><p><button>${esc(t(L, 'subscribe'))}</button></p></form>` })); }
      if (rest[0] === 'newsletter' && rest[1] === 'confirm') { const r = await sitePool.query(`UPDATE subscribers SET status='confirmed', confirmed_at=now() WHERE confirm_token_hash=$1 AND status='pending'`, [sha256(url.searchParams.get('t') ?? '')]); return send(200, base({ title: 'Newsletter', canonical: `${origin}${p}`, robots: 'noindex', body: `<h1>${r.rowCount ? 'Subscription confirmed' : 'This link is invalid or already used'}</h1>` })); }
      if (rest[0] === 'newsletter' && rest[1] === 'unsubscribe') { return send(200, base({ title: 'Unsubscribe', canonical: `${origin}${p}`, robots: 'noindex', body: `<h1>Unsubscribe</h1><form method="post" action="/${L}/newsletter/unsubscribe">${formHead()}<input type="hidden" name="t" value="${esc(url.searchParams.get('t') ?? '')}"><input type="hidden" name="h" value="${esc(/^[a-f0-9]{64}$/.test(url.searchParams.get('h') ?? '') ? url.searchParams.get('h')! : '')}"><p><button>Confirm unsubscribe</button></p></form>` })); }
      if (rest[0] === 'advertise') return send(200, base({ title: t(L, 'advertise'), canonical: `${origin}${p}`, body: `<h1>${esc(t(L, 'advertise'))}</h1><p>We accept clearly labelled advertising and sponsorships that meet our <a href="/${L}/editorial-standards">editorial standards</a>. Sponsored content is always labelled and never buys a verdict. Tell us what you have in mind and we will reply personally; we do not send automated sales email.</p>${contactForm(`/${L}/advertise`)}` }));
      if (rest[0] === 'partner-enquiry') return send(200, base({ title: 'Partner enquiry', canonical: `${origin}${p}`, body: `<h1>Partner enquiry</h1><form class="stack" method="post" action="/${L}/partner-enquiry">${formHead()}<label for="n">${esc(t(L, 'name'))}</label><input id="n" name="name" type="text" required><label for="e">${esc(t(L, 'email'))}</label><input id="e" name="email" type="email" required><label for="c">${esc(t(L, 'company'))}</label><input id="c" name="company" type="text"><label for="need">What do you need?</label><textarea id="need" name="need" required></textarea><p><label><input type="checkbox" name="consent" value="yes" required> I agree that my details may be shared with the approved partner I am connected to for this enquiry only.</label></p><p><button>${esc(t(L, 'send'))}</button></p></form>` }));
      if (rest[0] === 'jobs' && !rest[1]) {
        if (!offers.jobs && !active('M20')) return send(404, '<h1>Not found</h1>');
        hit(p); const rows = (await sitePool.query(`SELECT locale, slug, category, title, summary, published_at, revision_id FROM public_articles WHERE site_id=$1 AND locale=$2 AND kind='job' ORDER BY published_at DESC LIMIT 30`, [site.id, L])).rows;
        return send(200, base({ title: `${t(L, 'jobs')} — ${site.name}`, canonical: `${origin}${p}`, body: `<h1>${esc(t(L, 'jobs'))}</h1><p class="notice">We list only jobs we have verified with the employer. We never charge applicants and we never list fee-based “jobs”.</p>${rows.length ? `<div class="grid">${rows.map((r) => card(r)).join('')}</div>` : '<p>No verified listings right now.</p>'}<h2>Employers</h2><p><a href="/${L}/jobs/submit">Submit a listing for verification</a></p>` }));
      }
      if (rest[0] === 'jobs' && rest[1] === 'submit') return send(200, base({ title: 'Submit a job listing', canonical: `${origin}${p}`, robots: 'noindex', body: `<h1>Submit a job listing</h1><p class="notice">Listings must not charge applicants. We verify the employer domain and that the listing exists on the employer's own site before anything is published.</p><form class="stack" method="post" action="/${L}/jobs/submit">${formHead()}<label for="employer">Employer</label><input id="employer" name="employer" type="text" required><label for="domain">Employer website domain</label><input id="domain" name="domain" type="text" required placeholder="example.com"><label for="title">Job title</label><input id="title" name="title" type="text" required><label for="location">Location</label><input id="location" name="location" type="text" required><label for="apply_url">Apply link (https, on employer domain)</label><input id="apply_url" name="apply_url" type="text" required><label for="email">Contact email</label><input id="email" name="email" type="email" required><label for="description">Description</label><textarea id="description" name="description" required></textarea><p><button>${esc(t(L, 'send'))}</button></p></form>` }));
      if (rest[0] === 'products') {
        const prods = (await sitePool.query(`SELECT id, method_id, slug, title, description, price_inr, preview_text FROM products WHERE site_id=$1 AND status='published' ORDER BY title`, [site.id])).rows.filter((r) => active(r.method_id));
        if (!rest[1]) { if (!prods.length) return send(404, '<h1>Not found</h1>'); return send(200, base({ title: 'Reports and products', canonical: `${origin}${p}`, body: `<h1>Reports and products</h1><div class="grid">${prods.map((r) => `<div class="card"><div class="pad"><h3><a href="/${L}/products/${esc(r.slug)}">${esc(r.title)}</a></h3><p class="meta">${esc(r.description)}</p><p>₹${esc(r.price_inr)}</p></div></div>`).join('')}</div>` })); }
        const pr = prods.find((r) => r.slug === rest[1]); if (!pr) return send(404, '<h1>Not found</h1>');
        if (rest[2] === 'request') return send(405, '<h1>Use the form</h1>');
        return send(200, base({ title: pr.title, canonical: `${origin}${p}`, body: `<h1>${esc(pr.title)}</h1><p>${esc(pr.description)}</p>${pr.preview_text ? `<h2>Preview</h2><p>${esc(pr.preview_text)}</p>` : ''}<p class="notice">Online payment is not enabled yet. Send a purchase request and we will reply with options; no card details are collected on this site.</p>${contactForm(`/${L}/products/${esc(pr.slug)}/request`, '', 'Request purchase')}` }));
      }
      if (rest[0] === 'membership') {
        const plan = offers.membership ? (await sitePool.query(`SELECT name, price_inr, interval, entitlements, cancellation_terms FROM membership_plans WHERE site_id=$1 AND active LIMIT 1`, [site.id])).rows[0] : null;
        if (!plan) return send(404, '<h1>Not found</h1>');
        return send(200, base({ title: 'Membership', canonical: `${origin}${p}`, body: `<h1>${esc(plan.name)}</h1><p>₹${esc(plan.price_inr)} / ${esc(plan.interval)}</p><ul>${plan.entitlements.map((e: string) => `<li>${esc(e)}</li>`).join('')}</ul><p>${esc(plan.cancellation_terms)}</p><p class="notice">Payments are not enabled yet; join the waitlist and we will contact you.</p>${contactForm(`/${L}/membership/waitlist`, '', 'Join waitlist')}` }));
      }
      if (rest.length === 1 && (PAGE_TITLES as any)[rest[0]]) {
        const slug = rest[0]; hit(p); const ctx = { siteName: site.name, publisher: site.publisher_identity ?? {}, origin, kind: site.site_kind };
        let extra = '';
        if (slug === 'contact') extra = contactForm(`/${L}/contact`);
        if (slug === 'corrections') { const c = (await sitePool.query(`SELECT locale, slug, title, kind, note, created_at FROM public_corrections WHERE site_id=$1 ORDER BY created_at DESC LIMIT 100`, [site.id])).rows; extra = c.length ? `<ul>${c.map((x) => `<li><a href="/${x.locale}/${x.slug}">${esc(x.title)}</a> — ${esc(x.kind)} (${new Date(x.created_at).toISOString().slice(0, 10)}): ${esc(x.note)}</li>`).join('')}</ul>` : '<p>No corrections have been published.</p>'; }
        const pending = L !== site.default_locale ? `<p class="notice">${esc(t(L, 'pendingLocale'))}</p>` : '';
        return send(200, base({ title: `${PAGE_TITLES[slug]} — ${site.name}`, canonical: `${origin}/${site.default_locale}/${slug}`, body: `<h1>${esc(PAGE_TITLES[slug])}</h1>${pending}${pageBody(slug, ctx)}${extra}` }));   // non-default locale pages canonicalise to the reviewed original
      }
      // ---------------------------------------------------------------- article
      if (rest.length === 1) {
        const a = (await sitePool.query(`SELECT * FROM public_articles WHERE site_id=$1 AND locale=$2 AND slug=$3`, [site.id, L, rest[0]])).rows[0];
        if (!a) { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); return res.end(`<!doctype html><meta charset=utf-8><title>Not found</title><h1>404</h1><p><a href="/${L}/">${esc(t(L, 'home'))}</a></p>`); }
        hit(p, a.article_id);
        const assets = (await sitePool.query(`SELECT uri, width, height, alt_text, is_hero FROM public_assets WHERE revision_id=$1`, [a.revision_id])).rows, hero = assets.find((x) => x.is_hero);
        const srcs = (await sitePool.query(`SELECT url, title, retrieved_at, published_at FROM public_sources WHERE revision_id=$1 ORDER BY url`, [a.revision_id])).rows;
        const alts = a.translation_group ? (await sitePool.query(`SELECT locale, slug FROM public_translations WHERE translation_group=$1 AND site_id=$2`, [a.translation_group, site.id])).rows : [{ locale: L, slug: a.slug }];
        const aff = new Set((await sitePool.query(`SELECT url FROM public_affiliate_hosts WHERE site_id=$1`, [site.id])).rows.map((r) => { try { return new URL(r.url).hostname; } catch { return ''; } }));
        let html = sanitizeHtml(a.body).replace(/<a href="(https:\/\/[^"]+)" rel="noopener noreferrer nofollow">/g, (m: string, h: string) => { try { return aff.has(new URL(h.replace(/&amp;/g, '&')).hostname) ? `<a href="${h}" rel="sponsored nofollow noopener">` : `<a href="${h}" rel="noopener noreferrer nofollow">`; } catch { return m; } });
        const related = (await sitePool.query(`SELECT locale, slug, title FROM public_articles WHERE site_id=$1 AND locale=$2 AND category=$3 AND article_id<>$4 ORDER BY published_at DESC LIMIT 3`, [site.id, L, a.category, a.article_id])).rows;
        const canonical = `${origin}/${a.locale}/${a.slug}`, img = hero ? `${origin}${existsSync(join(mediaDir, hero.uri.replace('/media/', '').replace(/\.svg$/, '.png'))) ? hero.uri.replace(/\.svg$/, '.png') : hero.uri}` : undefined;
        const mod = a.last_corrected_at ?? a.published_at;
        const ld = [{ '@context': 'https://schema.org', '@type': 'NewsArticle', headline: a.title, description: a.summary, datePublished: new Date(a.published_at).toISOString(), dateModified: new Date(mod).toISOString(), mainEntityOfPage: canonical, image: img ? [img] : undefined, author: { '@type': 'Organization', name: `${site.name} — ${t(L, 'editorialDesk')}` }, publisher: { '@type': 'Organization', name: site.name }, inLanguage: a.locale, isAccessibleForFree: true },
          { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: t(L, 'home'), item: `${origin}/${L}/` }, { '@type': 'ListItem', position: 2, name: catName(L, a.category), item: `${origin}/${L}/category/${a.category}` }, { '@type': 'ListItem', position: 3, name: a.title, item: canonical }] }];
        const inl = slot('in_article');
        const page = `<nav class="crumbs" aria-label="Breadcrumb"><a href="/${L}/">${esc(t(L, 'home'))}</a> › <a href="/${L}/category/${a.category}">${esc(catName(L, a.category))}</a></nav>
<article><header><span class="pill">${esc(catName(L, a.category))}</span>${a.is_sponsored ? ` <span class="pill">${esc(t(L, 'sponsored'))}</span>` : ''}<h1>${esc(a.title)}</h1><p class="meta">${esc(t(L, 'editorialDesk'))} · ${esc(t(L, 'published'))} <time datetime="${new Date(a.published_at).toISOString()}">${new Date(a.published_at).toISOString().slice(0, 10)}</time>${a.last_corrected_at ? ` · ${esc(t(L, 'updated'))} <time datetime="${new Date(a.last_corrected_at).toISOString()}">${new Date(a.last_corrected_at).toISOString().slice(0, 10)}</time>` : ''}</p>${a.disclosure ? `<div class="disclosure" role="note">${esc(a.disclosure)}</div>` : ''}${hero ? `<img class="hero" src="${esc(hero.uri)}" alt="${esc(hero.alt_text)}" width="${hero.width}" height="${hero.height}" fetchpriority="high">` : ''}</header>${slot('header')}${inl}${html}
<p class="meta">${esc(t(L, 'aiNote'))}</p>
${srcs.length ? `<section aria-labelledby="src"><h2 id="src">${esc(t(L, 'sources'))}</h2><ol>${srcs.map((s) => `<li><a href="${esc(s.url)}" rel="noopener noreferrer nofollow">${esc(s.title ?? s.url)}</a> <span class="meta">(${new Date(s.retrieved_at).toISOString().slice(0, 10)})</span></li>`).join('')}</ol></section>` : ''}
${related.length ? `<section aria-labelledby="rel"><h2 id="rel">${esc(t(L, 'related'))}</h2><ul>${related.map((r) => `<li><a href="/${r.locale}/${r.slug}">${esc(r.title)}</a></li>`).join('')}</ul></section>` : ''}${slot('sidebar')}${slot('footer')}${slot('anchor_bottom')}</article>`;
        return send(200, base({ title: `${a.title} — ${site.name}`, description: a.summary, canonical, alternates: hrefLang(alts), ogImage: img, jsonLd: ld, demo: a.demo, body: page }), {}, adsOn);
      }
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset=utf-8><title>Not found</title><h1>404</h1><p><a href="/${L}/">${esc(t(L, 'home'))}</a></p>`);
    } catch (e) { console.error('site error', (e as Error).message); try { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Internal error'); } catch { /* socket gone */ } }
  });
}
void textOf; void LANG_NAMES;
