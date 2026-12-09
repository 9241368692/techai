import { esc } from '../lib/html.ts';
import { t, catName, LANG_NAMES, CATEGORIES } from './i18n.ts';

export const CSS = `
:root{--bg:#fff;--fg:#14181f;--muted:#4a5568;--line:#d9dee7;--brand:#0b3d91;--brand-fg:#fff;--soft:#f3f6fb;--focus:#d97706}
@media(prefers-color-scheme:dark){:root{--bg:#0e1116;--fg:#e8ecf3;--muted:#a3adbd;--line:#2a3140;--brand:#6ea8ff;--brand-fg:#0e1116;--soft:#161b24}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font:clamp(1rem,.95rem + .25vw,1.125rem)/1.65 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Devanagari",sans-serif;color:var(--fg);background:var(--bg)}
a{color:var(--brand);text-underline-offset:.18em}a:focus-visible,button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.skip{position:absolute;left:-999px;top:0;background:var(--brand);color:var(--brand-fg);padding:.6rem 1rem;z-index:10}.skip:focus{left:0}
header.site{border-bottom:1px solid var(--line);background:var(--bg)}.wrap{max-width:68rem;margin:0 auto;padding:0 1rem}
.bar{display:flex;flex-wrap:wrap;gap:.75rem 1.25rem;align-items:center;justify-content:space-between;padding:.8rem 0}
.brand{font-weight:800;font-size:1.3rem;color:var(--fg);text-decoration:none}nav ul{list-style:none;display:flex;flex-wrap:wrap;gap:.25rem 1rem;margin:0;padding:0}nav a{display:inline-block;padding:.5rem .25rem;min-height:44px;line-height:1.6}
.tools{display:flex;gap:.75rem;align-items:center;flex-wrap:wrap}select,input,textarea{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:.4rem;padding:.55rem .7rem;min-height:44px}
textarea{width:100%;min-height:9rem}button,.btn{font:inherit;background:var(--brand);color:var(--brand-fg);border:0;border-radius:.4rem;padding:.6rem 1.1rem;min-height:44px;cursor:pointer;text-decoration:none;display:inline-block}
.btn.alt{background:transparent;color:var(--brand);border:1px solid var(--brand)}
main{padding:1.5rem 0 3rem;min-height:60vh}h1{font-size:clamp(1.7rem,1.3rem + 1.8vw,2.6rem);line-height:1.2;margin:.2rem 0 .8rem}h2{font-size:clamp(1.3rem,1.1rem + .9vw,1.7rem);line-height:1.3;margin:2rem 0 .6rem}
.grid{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fill,minmax(17rem,1fr))}
.card{border:1px solid var(--line);border-radius:.6rem;overflow:hidden;background:var(--soft)}.card img{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover}.card .pad{padding:.9rem 1rem 1.1rem}.card h3,.card h2.h3{margin:.2rem 0 .4rem;font-size:1.15rem;line-height:1.35}
.meta{color:var(--muted);font-size:.9rem}.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:.05rem .65rem;font-size:.8rem;color:var(--muted)}
article .hero{width:100%;height:auto;aspect-ratio:16/9;border-radius:.6rem;margin:.5rem 0 1rem}article{max-width:44rem;margin:0 auto}
article p,article li{max-width:70ch}article table{border-collapse:collapse;width:100%;overflow-x:auto;display:block}article td,article th{border:1px solid var(--line);padding:.4rem .6rem}
.disclosure{border-left:4px solid var(--focus);background:var(--soft);padding:.7rem 1rem;margin:1rem 0;border-radius:.3rem}
.ad-slot{margin:1.5rem 0;border:1px dashed var(--line);display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:.8rem;text-align:center;overflow:hidden}
.crumbs{font-size:.9rem;color:var(--muted)}.crumbs a{color:inherit}
footer.site{border-top:1px solid var(--line);background:var(--soft);padding:1.5rem 0;color:var(--muted);font-size:.92rem}footer ul{list-style:none;display:flex;flex-wrap:wrap;gap:.2rem 1.2rem;padding:0;margin:.5rem 0}
.banner{background:#fff3cd;color:#3d2e00;padding:.5rem 1rem;text-align:center;font-size:.9rem}
#consent{position:fixed;inset:auto 0 0 0;background:var(--bg);border-top:1px solid var(--line);padding:1rem;display:none;gap:.75rem;align-items:center;flex-wrap:wrap;z-index:20}
form.stack label{display:block;margin:.8rem 0 .2rem;font-weight:600}form.stack input[type=text],form.stack input[type=email]{width:100%;max-width:30rem}
.hp{position:absolute;left:-9999px}.notice{background:var(--soft);padding:.7rem 1rem;border-radius:.4rem;margin:1rem 0}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;
export const JS = `(function(){try{var c=document.getElementById('consent');if(!c)return;var v=localStorage.getItem('pubos_consent');if(v){if(v==='yes')window.dispatchEvent(new Event('pubos-consent'));return}c.style.display='flex';c.querySelector('[data-yes]').onclick=function(){localStorage.setItem('pubos_consent','yes');c.style.display='none';window.dispatchEvent(new Event('pubos-consent'))};c.querySelector('[data-no]').onclick=function(){localStorage.setItem('pubos_consent','no');c.style.display='none'}}catch(e){}})();`;

export interface Layout { feedUrl?: string; nav?: { href: string; label: string }[]; jobsUrl?: string | null; hideSearch?: boolean; siteName: string; origin: string; locale: string; locales: string[]; title: string; description?: string; canonical: string; alternates?: { hreflang: string; href: string }[]; body: string; robots?: string; ogImage?: string; jsonLd?: object[]; nonce: string; demo?: boolean; adsClient?: string | null; showConsent?: boolean; path: string; navPages?: boolean; extraHead?: string; offerNewsletter?: boolean; offers?: { jobs: boolean; products: boolean; membership: boolean; advertise: boolean }; }
export function layout(l: Layout): string {
  const L = l.locale, nav = l.nav ? l.nav.map((n) => `<li><a href="${esc(n.href)}">${esc(n.label)}</a></li>`).join('') : Object.keys(CATEGORIES.en).map((c) => c === 'jobs' && l.jobsUrl ? `<li><a href="${esc(l.jobsUrl)}">${esc(catName(L, c))} ↗</a></li>` : `<li><a href="/${L}/category/${c}">${esc(catName(L, c))}</a></li>`).join('');
  const switcher = l.locales.length > 1 ? `<form class="tools" method="get" action="/switch"><label class="meta" for="lang">${esc(t(L, 'language'))}</label><select id="lang" name="to" onchange="location.href='/switch?to='+this.value+'&from='+encodeURIComponent(location.pathname)">${l.locales.map((x) => `<option value="${x}"${x === L ? ' selected' : ''}>${esc(LANG_NAMES[x] ?? x)}</option>`).join('')}</select><noscript><button>OK</button></noscript></form>` : '';
  const alt = (l.alternates ?? []).map((a) => `<link rel="alternate" hreflang="${esc(a.hreflang)}" href="${esc(a.href)}">`).join('\n');
  const ld = (l.jsonLd ?? []).map((j) => `<script type="application/ld+json" nonce="${l.nonce}">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`).join('\n');
  const f = (slug: string, k: string) => `<li><a href="/${L}/${slug}">${esc(t(L, k))}</a></li>`;
  const o = l.offers ?? { jobs: false, products: false, membership: false, advertise: true };
  return `<!doctype html>
<html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(l.title)}</title>${l.description ? `\n<meta name="description" content="${esc(l.description)}">` : ''}
<meta name="robots" content="${esc(l.robots ?? 'index,follow,max-image-preview:large')}">
<link rel="canonical" href="${esc(l.canonical)}">
${alt}
<meta property="og:site_name" content="${esc(l.siteName)}"><meta property="og:title" content="${esc(l.title)}"><meta property="og:type" content="${l.jsonLd?.some((j: any) => j['@type'] === 'NewsArticle') ? 'article' : 'website'}"><meta property="og:url" content="${esc(l.canonical)}">${l.description ? `<meta property="og:description" content="${esc(l.description)}">` : ''}${l.ogImage ? `<meta property="og:image" content="${esc(l.ogImage)}"><meta name="twitter:card" content="summary_large_image">` : ''}
<link rel="stylesheet" href="/assets/site.css">${l.feedUrl ? `<link rel="alternate" type="application/rss+xml" title="${esc(l.siteName)}" href="${esc(l.feedUrl)}">` : ''}${l.extraHead ?? ''}
${ld}
</head><body>
<a class="skip" href="#main">${esc(t(L, 'skip'))}</a>
${l.demo ? `<div class="banner" role="status">${esc(t(L, 'demoBanner'))}</div>` : ''}
<header class="site"><div class="wrap"><div class="bar"><a class="brand" href="/${L}/">${esc(l.siteName)}</a>
<div class="tools">${l.hideSearch ? '' : `<form role="search" method="get" action="/${L}/search"><label class="meta" for="q" style="position:absolute;left:-9999px">${esc(t(L, 'search'))}</label><input id="q" name="q" type="search" placeholder="${esc(t(L, 'searchPlaceholder'))}"> <button>${esc(t(L, 'search'))}</button></form>`}${switcher}</div></div>
<nav aria-label="Categories"><ul>${nav}</ul></nav></div></header>
<main id="main"><div class="wrap">${l.body}</div></main>
<footer class="site"><div class="wrap"><nav aria-label="Footer"><ul>${l.nav ? `${f('about', 'about')}${f('contact', 'contact')}${f('privacy', 'privacy')}${f('cookies', 'cookies')}${f('terms', 'terms')}<li><a href="/${L}/job-safety">Job safety</a></li>` : `${f('about', 'about')}${f('contact', 'contact')}${f('editorial-standards', 'standards')}${f('corrections', 'corrections')}${f('privacy', 'privacy')}${f('cookies', 'cookies')}${f('terms', 'terms')}${f('affiliate-disclosure', 'affiliate')}${l.offerNewsletter !== false ? f('newsletter', 'newsletter') : ''}${o.jobs ? f('jobs', 'jobs') : ''}${o.advertise ? f('advertise', 'advertise') : ''}`}</ul></nav><p>© ${new Date().getUTCFullYear()} ${esc(l.siteName)}</p></div></footer>
${l.showConsent ? `<div id="consent" role="dialog" aria-label="Consent"><p style="margin:0;flex:1 1 20rem">${esc(t(L, 'consentText'))}</p><button data-yes>${esc(t(L, 'accept'))}</button><button class="btn alt" data-no>${esc(t(L, 'decline'))}</button></div>` : ''}
<script src="/assets/site.js" defer></script>
</body></html>`;
}
export function adSlot(p: { slot_key: string; reserved_height_px: number; network: string; format: string; position: string }, L: string, client: string | null, creative?: { image_uri: string; click_url: string; alt_text: string; label_text: string } | null, nonce = '') {
  // Reserved height prevents layout shift. The network script is injected only after consent, from the approved account's public client id.
  const label = `<span class="meta">${esc(creative?.label_text ?? t(L, 'adLabel'))}</span>`;
  const inner = creative ? `<a href="${esc(creative.click_url)}" rel="sponsored nofollow noopener" target="_blank"><img src="${esc(creative.image_uri)}" alt="${esc(creative.alt_text)}" style="max-width:100%;height:auto"></a>`
    : (p.network === 'adsense' && client ? `<ins class="adsbygoogle" style="display:block;width:100%;height:${p.reserved_height_px - 22}px" data-ad-client="${esc(client)}" data-ad-slot="${esc(p.slot_key)}" data-ad-format="auto"></ins><script nonce="${nonce}">window.addEventListener('pubos-consent',function(){var s=document.createElement('script');s.async=true;s.src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${esc(client)}';document.head.appendChild(s);(window.adsbygoogle=window.adsbygoogle||[]).push({})},{once:true})</script>` : '');
  return `<aside class="ad-slot" style="min-height:${p.reserved_height_px}px" aria-label="${esc(t(L, 'adLabel'))}" data-slot="${esc(p.slot_key)}"><div>${label}${inner}</div></aside>`;
}
