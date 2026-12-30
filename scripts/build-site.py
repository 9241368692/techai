#!/usr/bin/env python3
"""Build the static websites (one per blog) for Cloudflare Workers (static assets) from the repo.

Usage: python3 scripts/build-site.py [--out site] [--only <key>]
Output: site/<key>/ (publish directory of that blog's Cloudflare worker (scripts/cf-deploy.py)).

Sources: posts/*.html (published articles), posts/pages/<key>-*.html (trust pages),
themes/<prefix>.css and themes/<prefix>-preview.html (design), blogger/network.json
(names, colours, new domains), blogger/url-map.json (old Blogger paths, kept so old
links and Google rankings carry over). Drafts are never built.
"""
import argparse, datetime as dt, html, json, os, re, shutil
from email.utils import format_datetime
from urllib.parse import quote, unquote, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NET = json.load(open(os.path.join(ROOT, 'blogger/network.json')))
URLMAP = json.load(open(os.path.join(ROOT, 'blogger/url-map.json'))) if os.path.exists(os.path.join(ROOT, 'blogger/url-map.json')) else {}
PREFIX = {'techai': 'techai', 'jobs': 'wfh', 'ecommerce': 'ecom', 'education': 'edu', 'marketing': 'mkt', 'cyber': 'cyber', 'cloud': 'cloud'}
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
BLOGS = {b['key']: b for b in NET['blogs']}


KH_CSS = (".kh{position:relative;overflow:hidden;color:#fff4e0;background:radial-gradient(circle at 80% 20%,rgba(255,200,90,.35),transparent 50%),repeating-conic-gradient(from 0deg,#c87510 0 25%,#e39a22 0 50%) 0 0/56px 56px;padding:clamp(2.2rem,6vw,4.5rem) 0 0}"
          ".kh:before{content:'';position:absolute;inset:0;background:linear-gradient(90deg,rgba(29,13,3,.93) 0,rgba(29,13,3,.82) 48%,rgba(29,13,3,.35) 100%)}"
          ".kh-grid{position:relative;display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);gap:2rem;align-items:center;padding-bottom:1.6rem}"
          ".kh-air{display:inline-block;padding:.35rem .8rem;border:2px solid #ff4b2b;border-radius:.4rem;color:#ff6a4a;font-weight:800;letter-spacing:.2em;font-size:.8rem;text-shadow:0 0 10px #ff3b1b;box-shadow:0 0 16px rgba(255,70,30,.4)}"
          ".kh h1{font-size:clamp(2.3rem,1.5rem + 3.4vw,3.8rem);line-height:1.02;margin:.8rem 0;color:#fff}.kh h1 em{font-style:normal;color:#ffb43a}"
          ".kh p{font-size:1.1rem;max-width:34rem;margin:0 0 1.3rem;color:#f3d9b5}"
          ".kh .kh-btn{background:#ff4b2b;color:#fff}.kh .btn.kh-ghost{color:#ffd27a;border:2px solid #ffd27a;background:transparent}"
          ".kh-bubbles{display:flex;flex-wrap:wrap;gap:.6rem;justify-content:center}"
          ".kh-bubbles span{background:#fff8ea;color:#2b1406;border:2px solid #2b1406;border-radius:18px;padding:.35rem .85rem;font-weight:700;font-size:1.05rem;box-shadow:4px 4px 0 #2b1406}"
          ".kh-bubbles span:nth-child(odd){transform:rotate(-3deg)}.kh-bubbles span:nth-child(3n){transform:rotate(2deg)}"
          ".kh-bubbles span:last-child{background:#2b1406;color:#ffd27a;border-color:#ffd27a}"
          ".kh-wave{position:relative;display:flex;align-items:center;justify-content:center;gap:5px;height:84px;background:#1d0d03;border-top:5px solid #120700}"
          ".kh-wave i{display:block;width:5px;border-radius:3px;background:#ffb43a}.kh-wave i:nth-child(7n){background:#ff4b2b}"
          ".kh-post .post-body h2{border-left:6px solid #ff4b2b;padding-left:.6rem}"
          "@media(max-width:760px){.kh-grid{grid-template-columns:minmax(0,1fr)}.kh-wave i:nth-child(n+30){display:none}}")
NF_CSS = (".nf-hero{background:radial-gradient(circle at 15% 20%,color-mix(in srgb,var(--co) 22%,transparent),transparent 55%),repeating-linear-gradient(135deg,color-mix(in srgb,var(--co) 7%,transparent) 0 14px,transparent 14px 28px);padding:clamp(2rem,6vw,4.5rem) 0}"
          ".nf-grid{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:2.4rem;align-items:center}"
          ".nf-num{display:flex;align-items:center;justify-content:center;gap:.2rem;font-weight:900;font-size:clamp(5rem,16vw,11rem);line-height:1;color:var(--co);letter-spacing:-.04em}"
          ".nf-num span{text-shadow:6px 6px 0 color-mix(in srgb,var(--co) 25%,transparent)}"
          ".nf-o{position:relative;width:.78em;height:.78em;border-radius:50%;border:.13em solid var(--co);display:inline-block;animation:nfspin 6s linear infinite}"
          ".nf-o i{position:absolute;left:50%;top:50%;width:.06em;height:.3em;background:var(--co);transform-origin:50% 0;transform:translate(-50%,0) rotate(200deg);border-radius:9px}"
          ".nf-o:after{content:'';position:absolute;left:50%;top:50%;width:.1em;height:.1em;border-radius:50%;background:var(--co);transform:translate(-50%,-50%)}"
          "@keyframes nfspin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.nf-o{animation:none}}"
          ".nf-kick{text-transform:uppercase;letter-spacing:.16em;font-weight:700;font-size:.8rem;color:var(--co);margin:0 0 .4rem}"
          ".nf-hero h1{font-size:clamp(2rem,1.3rem + 3vw,3.2rem);line-height:1.05;margin:0 0 .7rem}.nf-lead{font-size:1.08rem;margin:0 0 1.2rem;opacity:.85}"
          ".nf-search{display:flex;gap:.5rem;margin:0 0 1rem;max-width:520px}.nf-search input{flex:1;min-height:48px;padding:0 1rem;border-radius:.7rem;border:2px solid color-mix(in srgb,var(--co) 40%,transparent);font:inherit;background:var(--bg,#fff);color:inherit}"
          ".nf-search button{min-height:48px;padding:0 1.2rem;border:0;border-radius:.7rem;background:var(--co);color:#fff;font:inherit;font-weight:700;cursor:pointer}"
          ".nf-chips{display:flex;flex-wrap:wrap;gap:.5rem}.nf-chip{padding:.45rem .9rem;border-radius:99px;border:1.5px solid color-mix(in srgb,var(--co) 45%,transparent);text-decoration:none;font-weight:600;font-size:.92rem;color:inherit}"
          ".nf-chip:hover,.nf-chip.home{background:var(--co);color:#fff;border-color:var(--co)}"
          ".nf-hire{display:block;margin-top:1.1rem;padding:.9rem 1.1rem;border-radius:.8rem;background:#1d0d03;color:#ffd27a;text-decoration:none;border-left:6px solid #ff4b2b}.nf-hire b{color:#fff}"
          "@media(max-width:760px){.nf-grid{grid-template-columns:minmax(0,1fr);gap:1rem}.nf-num{justify-content:flex-start}}")
HIRING_CSS = (".hire{padding:1.6rem 0;background:color-mix(in srgb,var(--co) 9%,transparent);border-top:1px solid color-mix(in srgb,var(--co) 25%,transparent);border-bottom:1px solid color-mix(in srgb,var(--co) 25%,transparent)}"
              ".hire .row{display:flex;flex-wrap:wrap;gap:1rem 2rem;align-items:center;justify-content:space-between}.hire h2{margin:0 0 .3rem}.hire p{margin:0;max-width:44rem}"
              ".hire .acts{display:flex;flex-wrap:wrap;gap:.7rem}.hire .grid{margin-top:1.2rem}"
              ".cta-box{margin:2rem 0;padding:1.2rem 1.3rem;border:1px solid color-mix(in srgb,var(--co) 40%,transparent);border-radius:.8rem;background:color-mix(in srgb,var(--co) 8%,transparent)}"
              ".cta-box h2{margin-top:0}.cta-box small{display:block;margin-top:.8rem;opacity:.85}.note{padding:.8rem 1rem;border-left:4px solid var(--co);background:color-mix(in srgb,var(--co) 8%,transparent)}")
# IndexNow (Bing, Yandex...; Bing feeds ChatGPT search). The key is public by design: it is served at /<key>.txt.
INDEXNOW_KEY = 'e1b0bb8b743455629432642a4c41d5b2'
KARMYUG_APPLY = 'https://work.karmyug.in/'
HIRING_LABEL = 'Karmyug AI Hiring'


def karmyug_link(where):
    return KARMYUG_APPLY + '?utm_source=wfhjob&amp;utm_medium=jobs-site&amp;utm_campaign=karmyug-hiring&amp;utm_content=' + where


def site_url(b):
    return 'https://' + b['domain'] + '/' if b.get('domain') else b['url']


def esc(s):
    return html.escape(s or '', quote=True)


def text(h):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', re.sub(r'<script.*?</script>', ' ', h or '', flags=re.S)))).strip()


def read_doc(path):
    raw = open(path, encoding='utf-8').read()
    m = re.match(r'^<!--(\{.*?\})-->\n?', raw, re.S)
    head = json.loads(m.group(1)) if m else {}
    body = raw[m.end():] if m else raw
    body = re.sub(r'^\s*<!--.*?-->\s*', '', body, flags=re.S)  # status notes
    return head, body.strip()


def slugify(t):
    s = re.sub(r'[^a-z0-9]+', '-', t.lower()).strip('-')
    return s[:60].rstrip('-') or 'post'


SLUG_V2_FROM = dt.date(2026, 12, 22)


def post_slug(title, day):
    # posts from 22 Dec 2026 on: cut at a word boundary (max 80 chars) instead of mid-word at 60.
    # Older posts keep the old rule so their live URLs never change.
    if day < SLUG_V2_FROM:
        return slugify(title)
    s = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')
    if len(s) > 80:
        s = s[:81].rsplit('-', 1)[0]
    return s or 'post'


def label_slug(label):
    return re.sub(r'[^a-z0-9]+', '-', label.lower()).strip('-') or 'all'


def label_path(label):
    # plain ASCII slug: folder names with spaces or %XX broke on Cloudflare (404 on every multi-word section)
    return '/search/label/' + label_slug(label) + '/'


def norm(t):
    return re.sub(r'[^a-z0-9]', '', html.unescape(t or '').lower())


def collect(key):
    b = BLOGS[key]
    host = urlparse(b['url']).netloc
    mp = URLMAP.get(host, {})
    by_title = {norm(p['title']): p for p in mp.get('posts', [])}
    posts = []
    files = sorted(os.listdir(os.path.join(ROOT, 'posts')))
    cands = [os.path.join(ROOT, 'posts', f) for f in files if f.endswith('.html')]
    drafts = os.path.join(ROOT, 'posts/drafts')
    if os.path.isdir(drafts):  # posts published by hand from a draft (found in the Blogger URL map)
        cands += [os.path.join(drafts, f) for f in sorted(os.listdir(drafts)) if f.endswith('.html')]
    seen = set()
    for path in cands:
        head, body = read_doc(path)
        if head.get('blog') != key or head.get('type') == 'page' or not head.get('title'):
            continue
        live = by_title.get(norm(head['title']))
        if '/drafts/' in path and not live:
            continue
        if norm(head['title']) in seen:
            continue
        seen.add(norm(head['title']))
        fn = os.path.basename(path)
        d = re.match(r'(\d{4})-(\d{2})-(\d{2})', fn)
        if live:
            pub = dt.datetime.fromisoformat(live['published']).astimezone(IST)
            ppath = live['path']
        else:
            pub = dt.datetime(int(d.group(1)), int(d.group(2)), int(d.group(3)), 9, 0, tzinfo=IST) if d else dt.datetime.now(IST)
            ppath = '/%04d/%02d/%s.html' % (pub.year, pub.month, post_slug(head['title'], pub.date()))
        one = re.search(r'<p>\s*<(?:b|strong)>\s*In one line:?\s*</(?:b|strong)>(.*?)</p>', body, re.S | re.I)
        desc = head.get('meta') or (text(one.group(1)) if one else text(body)[:160])
        img = re.search(r'<img[^>]*src="([^"]+)"', body)
        for ob in BLOGS.values():
            body = body.replace(ob['url'].rstrip('/'), site_url(ob).rstrip('/'))
        body = body.replace('KARMYUG_APPLY_URL', karmyug_link('post'))
        posts.append(dict(title=head['title'], body=body, path=ppath, pub=pub, labels=head.get('labels') or [],
                          desc=desc[:200], img=img.group(1) if img and 'POSTER_URL' not in img.group(1) else '', keywords=head.get('keywords') or [],
                          src=os.path.relpath(path, ROOT)))
    posts.sort(key=lambda p: p['pub'], reverse=True)
    pages = []
    pdir = os.path.join(ROOT, 'posts/pages')
    for f in sorted(os.listdir(pdir)):
        if not f.startswith(key + '-'):
            continue
        head, body = read_doc(os.path.join(pdir, f))
        for ob in BLOGS.values():
            body = body.replace(ob['url'].rstrip('/'), site_url(ob).rstrip('/'))
        body = body.replace('KARMYUG_APPLY_URL', karmyug_link('page'))
        pages.append(dict(title=head.get('title') or f, body=body, path='/p/' + f[len(key) + 1:], meta=head.get('meta') or '', faq=head.get('faq') or [], seo_title=head.get('seo_title') or ''))
    return posts, pages


def theme_parts(key):
    pre = PREFIX[key]
    s = open(os.path.join(ROOT, 'themes', pre + '-preview.html'), encoding='utf-8').read()
    style = re.search(r'<style>(.*?)</style>', s, re.S).group(1)
    fonts = re.search(r"<link href='(https://fonts.googleapis.com[^']+)'", s)
    body = s[s.index('<body'):]
    header = re.search(r"<header class='top'>.*?</header>", body, re.S).group(0)
    footer = re.search(r"<footer class='foot'>.*?</footer>", body, re.S).group(0)
    script = re.search(r'<script>.*?</script>', s, re.S).group(0)
    hero = re.search(r"<section class='hero'>.*?</section>", body, re.S)
    secs = re.search(r"<section class='band'><div class='wrap'><div class='head'><h2>[^<]*</h2></div><div class='secs'>.*?</section>", body, re.S)
    tail = body[body.index("<section class='band zone'>"):body.index('<footer')]
    tail = re.sub(r"^<section class='band zone'>.*?</section>", '', tail, count=1, flags=re.S)
    return dict(style=style, fonts=fonts.group(1).replace('&amp;', '&') if fonts else '', header=header, footer=footer,
                script=script, hero=hero.group(0) if hero else '', secs=secs.group(0) if secs else '', tail=tail.strip())


def fix_links(chunk, key, labels, pages):
    """Replace the preview's '#' links with real paths."""
    page_by = {re.sub(r'[^a-z]', '', p['title'].lower()): p['path'] for p in pages}
    def lab_for(t):
        tn = text(t).lower()
        for l in labels:
            if l.lower() == tn:
                return label_path(l)
        for p, path in page_by.items():
            if p == re.sub(r'[^a-z]', '', tn):
                return path
        for l in labels:
            w = [x for x in re.findall(r'[a-z]+', l.lower()) if len(x) > 3]
            if any(x in tn for x in w):
                return label_path(l)
        return None
    def rep(m):
        inner = m.group(3)
        lt = re.search(r'<b>(.*?)</b>', inner, re.S)
        target = lab_for(lt.group(1) if lt else inner) or '/#latest'
        return "<a%s href='%s'%s>%s</a>" % (m.group(1), target, m.group(2), inner)
    chunk = re.sub(r"<a((?:\s+[a-z-]+='[^']*')*?)\s+href=(?:'#'|#)((?:\s+[a-z-]+='[^']*')*)>(.*?)</a>", rep, chunk, flags=re.S)
    # network links in the footer and brand home links
    for k, ob in BLOGS.items():
        chunk = chunk.replace(ob['url'], site_url(ob))
    return chunk


def page_html(key, parts, title, desc, path, main, kind='website', img='', extra_head='', times=None):
    b = BLOGS[key]
    url = site_url(b).rstrip('/') + path
    og_img = img or ''
    h = ["<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>",
         '<title>%s</title>' % esc(title),
         "<meta name='description' content='%s'>" % esc(desc),
         "<link rel='canonical' href='%s'>" % esc(url),
         "<meta property='og:type' content='%s'><meta property='og:title' content='%s'><meta property='og:description' content='%s'><meta property='og:url' content='%s'><meta property='og:site_name' content='%s'>" % (kind, esc(title), esc(desc), esc(url), esc(b['name'])),
         ("<meta property='og:image' content='%s'><meta name='twitter:card' content='summary_large_image'>" % esc(og_img)) if og_img else "<meta name='twitter:card' content='summary'>",
         "<meta name='robots' content='index, follow, max-image-preview:large, max-snippet:-1'><meta property='og:locale' content='%s'>" % ('en_IN' if b.get('audience') == 'india' else 'en_US'),
         ("<meta property='article:published_time' content='%s'><meta property='article:modified_time' content='%s'>" % times) if times else '',
         "<link rel='alternate' type='application/rss+xml' title='%s' href='/feed.xml'>" % esc(b['name']),
         "<link rel='preconnect' href='https://fonts.gstatic.com' crossorigin><link href='%s' rel='stylesheet'>" % esc(parts['fonts']) if parts['fonts'] else '',
         GOOGLE_TAG,
         '<style>' + parts['style'] + '.thumb img{display:block;width:100%;height:100%;object-fit:cover}.archive li{margin:.35rem 0}.archive time{color:var(--mut);font-size:.85rem;margin-left:.4rem}</style>',
         ("<meta name='google-adsense-account' content='ca-%s'><script async src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-%s' crossorigin='anonymous'></script>" % (b['adsense_pub'], b['adsense_pub'])) if b.get('adsense_pub') else '',
         extra_head, '</head><body>', parts['header'], main, parts['footer'], parts['script'], '</body></html>']
    return '\n'.join(x for x in h if x)


# Google Analytics 4 (property wfhjob.in, one measurement ID for all 7 subdomains).
GA_ID = 'G-XD6TLW669Q'
GOOGLE_TAG = ("<script async src=\"https://www.googletagmanager.com/gtag/js?id=%s\"></script>"
              "<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());"
              # owner's own visits: open any page once with ?me=1 (cookie for all *.wfhjob.in, 2 years); ?me=0 removes it.
              # GA4 drops them when the 'Internal Traffic' data filter is set to Active.
              "(function(){try{var q=location.search;if(/[?&]me=1/.test(q))document.cookie='wfh_me=1;domain=.wfhjob.in;path=/;max-age=63072000;SameSite=Lax';"
              "if(/[?&]me=0/.test(q))document.cookie='wfh_me=;domain=.wfhjob.in;path=/;max-age=0';}catch(e){}})();"
              "gtag('config','%s',/(^|; )wfh_me=1/.test(document.cookie)?{traffic_type:'internal'}:{});"
              # key event: any click to work.karmyug.in (Apply buttons), with where it was clicked
              "document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href*=\"work.karmyug.in\"]');"
              "if(a){var m=/utm_content=([^&]+)/.exec(a.href);gtag('event','karmyug_apply_click',{placement:m?m[1]:'link',page_path:location.pathname,transport_type:'beacon'});}},true);"
              "</script>") % (GA_ID, GA_ID)


def extract_faq(body):
    # Q&A under a 'questions' / 'FAQ' heading: <p><b>Question?</b> answer</p> or <h3>Question?</h3><p>answer</p>
    m = re.search(r"<h2[^>]*>[^<]*(?:question|faq)[^<]*</h2>(.*?)(?=<h2|$)", body, re.S | re.I)
    if not m:
        return []
    sec, qa = m.group(1), []
    for q, a in re.findall(r"<p>\s*<(?:b|strong)>([^<]{8,200}\?)\s*</(?:b|strong)>(.*?)</p>", sec, re.S):
        qa.append((text(q), text(a)))
    for q, a in re.findall(r"<h3[^>]*>([^<]{8,200}\?)</h3>\s*<p>(.*?)</p>", sec, re.S):
        qa.append((text(q), text(a)))
    return [(q, a) for q, a in qa if len(a) > 15][:10]


_GIT_TIMES = None


def git_modified(relpath):
    # last commit time of each post file (one git call for the whole repo)
    global _GIT_TIMES
    if _GIT_TIMES is None:
        _GIT_TIMES = {}
        try:
            import subprocess
            out = subprocess.run(['git', '-C', ROOT, 'log', '--format=@%cI', '--name-only', '--', 'posts'],
                                 capture_output=True, text=True, timeout=60).stdout
            cur = None
            for line in out.splitlines():
                if line.startswith('@'):
                    cur = line[1:]
                elif line.strip() and cur and line not in _GIT_TIMES:
                    _GIT_TIMES[line] = cur
        except Exception:
            pass
    t = _GIT_TIMES.get(relpath)
    return dt.datetime.fromisoformat(t) if t else None


def short(t, n):
    t = t or ''
    return t if len(t) <= n else t[:n].rsplit(' ', 1)[0].rstrip(',.;:') + '…'


def card(p, b):
    lab = p['labels'][0] if p['labels'] else b['short']
    thumb = "<img src='%s' alt='%s' loading='lazy' width='640' height='360'>" % (esc(p['img']), esc(p['title'])) if p['img'] else '<span>%s</span>' % esc(b['name'])
    return ("<article class='card'><a class='thumb' href='%s'>%s</a><div class='pad'><a class='lab' href='%s'>%s</a><h3><a href='%s'>%s</a></h3><p>%s</p><time class='ago' datetime='%s'>%s</time></div></article>"
            % (p['path'], thumb, label_path(lab), esc(lab), p['path'], esc(p['title']), esc(short(p['desc'], 150)), p['pub'].isoformat(), p['pub'].strftime('%d %b %Y')))


STOP = set('a an and are as at be before by can do does for from how in is it its of on or real fake safe safely check guide india indian 2026 2027 the this to vs what when who why will with without you your'.split())
MIN_LABEL_POSTS = 3  # smaller section pages stay usable but are noindex and out of the sitemap


def internal_links(posts):
    """path -> up to 5 'Keep reading' posts: closest topics first, and every article gets
    at least one link from another article (30 Dec 2026: 44 articles had none)."""
    words = {p['path']: {w for w in re.findall(r'[a-z0-9]+', (p['title'] + ' ' + ' '.join(p['keywords'])).lower()) if w not in STOP and len(w) > 2} for p in posts}
    freq = {}
    for ws in words.values():
        for w in ws:
            freq[w] = freq.get(w, 0) + 1

    def score(a, c):
        return sum(1 / freq[w] for w in words[a['path']] & words[c['path']]) + 0.15 * len(set(a['labels']) & set(c['labels']))
    out = {}
    for p in posts:
        ranked = sorted((q for q in posts if q is not p), key=lambda q: (-score(p, q), -q['pub'].timestamp()))
        out[p['path']] = ranked[:4]
    linked = {q['path'] for r in out.values() for q in r}
    for p in posts:
        if p['path'] in linked:
            continue
        hosts = sorted((q for q in posts if q is not p), key=lambda q: (len(out[q['path']]) > 4, -score(p, q)))
        if hosts:
            out[hosts[0]['path']].append(p)
    return out


def build(key, out):
    b = BLOGS[key]
    posts, pages = collect(key)
    parts = theme_parts(key)
    labels = sorted({l for p in posts for l in p['labels']} | set(b.get('labels', [])))
    for k in ('header', 'footer', 'hero', 'secs', 'tail'):
        parts[k] = fix_links(parts[k], key, labels, pages)
    parts['header'] = re.sub(r"<form class='search'[^>]*>.*?</form>", "<form class='search' action='https://www.google.com/search' method='get'><input type='hidden' name='sitesearch' value='%s'><input aria-label='Search' name='q' placeholder='Search…' type='search'></form>" % b.get('domain', ''), parts['header'], flags=re.S)
    parts['header'] = re.sub(r"(<a class='brand' href=)'[^']*'", r"\1'/'", parts['header'])
    parts['footer'] = re.sub(r"(<a class='brand' href=)'[^']*'", r"\1'/'", parts['footer'])
    lab_by = {label_slug(l): l for l in labels}
    def fix_label_links(body):
        def rep(m):
            sl = label_slug(unquote(m.group(2)).replace('+', ' '))
            return m.group(1) + (label_path(lab_by[sl]) if sl in lab_by else '/archive/')
        return re.sub(r"((?:https://[a-z]+\.wfhjob\.in)?)/search/label/([^'\"?#]+?)/?(?=['\"?#])", lambda m: rep(m), body)
    for x in posts + pages:
        x['body'] = fix_label_links(x['body'])
    hire_posts = []
    if key == 'jobs':
        hire_posts = [p for p in posts if HIRING_LABEL in p['labels']]
        parts['style'] = parts['style'] + HIRING_CSS
        parts['header'] = parts['header'].replace("</ul><form", "<li><a href='/p/work-with-karmyug-ai.html'>Work with Karmyug AI</a></li></ul><form", 1)
    d = os.path.join(out, key)
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)

    def write(path, content):
        fp = os.path.join(d, path.lstrip('/'))
        if fp.endswith('/'):
            fp += 'index.html'
        os.makedirs(os.path.dirname(fp), exist_ok=True)
        open(fp, 'w', encoding='utf-8').write(content)

    # home
    grid = ''.join(card(p, b) for p in posts[:12]) or "<p>New articles are on the way.</p>"
    more = "<p style='text-align:center;margin:1.4rem 0 0'><a class='btn' href='/archive/'>All articles</a></p>" if len(posts) > 12 else ''
    home_ld = {"@context": "https://schema.org", "@type": "WebSite", "name": b['name'], "url": site_url(b), "description": b['topic']}
    hire_band = ''
    if key == 'jobs':
        hcards = ''.join(card(p, b) for p in hire_posts[:3])
        more_h = " <a class='btn ghost' href='%s'>All hiring posts</a>" % label_path(HIRING_LABEL) if hire_posts else ''
        hire_band = ("<section class='hire' id='karmyug-hiring'><div class='wrap'><div class='row'><div><h2>Hiring now at Karmyug AI</h2><p>Flexible, project-based voice and data work in Indian languages. Apply on the company's own platform. No fee, ever, and no income promises. Karmyug AI is owned by the publisher of this site.</p></div>"
                     "<div class='acts'><a class='btn' href='%s' rel='noopener'>Apply on Karmyug AI</a><a class='btn ghost' href='/p/work-with-karmyug-ai.html'>How to apply</a>%s</div></div>%s</div></section>"
                     % (karmyug_link('home'), more_h, ("<div class='grid'>%s</div>" % hcards) if hcards else ''))
    main = parts['hero'] + hire_band + parts['secs'] + "<section class='band zone' id='latest'><div class='wrap'><div class='head'><h2>Latest articles</h2></div><div class='grid'>%s</div>%s</div></section>" % (grid, more) + parts['tail']
    write('/', page_html(key, parts, b['name'] + ' | ' + b['topic'][:60], b['topic'], '/', main, extra_head='<script type="application/ld+json">%s</script>' % json.dumps(home_ld, ensure_ascii=False)))
    # posts
    keep_reading = internal_links(posts)
    for i, p in enumerate(posts):
        lab = p['labels'][0] if p['labels'] else ''
        crumbs = "<p class='crumbs'><a href='/'>%s</a>%s</p>" % (esc(b['name']), (" / <a href='%s'>%s</a>" % (label_path(lab), esc(lab))) if lab else '')
        rel = keep_reading[p['path']]
        related = ("<aside class='related'><h2>Keep reading</h2><ul>%s</ul></aside>" % ''.join("<li><a href='%s'>%s</a></li>" % (q['path'], esc(q['title'])) for q in rel)) if rel else ''
        ld = {"@context": "https://schema.org", "@type": "BlogPosting", "headline": p['title'], "description": p['desc'], "datePublished": p['pub'].isoformat(),
              "mainEntityOfPage": site_url(b).rstrip('/') + p['path'], "author": {"@type": "Organization", "name": b['name']},
              "publisher": {"@type": "Organization", "name": b['name']}, **({"image": p['img']} if p['img'] else {}), **({"keywords": ', '.join(p['keywords'])} if p['keywords'] else {})}
        cta = ''
        if key == 'jobs' and HIRING_LABEL in p['labels']:
            cta = ("<aside class='cta-box'><h2>Apply on Karmyug AI</h2><p>Applications go through the company's own platform. It never charges a fee.</p>"
                   "<p><a class='btn' href='%s' rel='noopener'>Apply at work.karmyug.in</a></p>"
                   "<small>Disclosure: Karmyug AI is owned by the publisher of this site. <a href='/p/work-with-karmyug-ai.html'>How to apply and stay safe</a>.</small></aside>" % karmyug_link('post-cta'))
        main = ("<main class='wrap'><article class='post'>%s<h1>%s</h1><p class='meta'>By %s · <time class='ago' datetime='%s'>%s</time></p><div class='post-body'>%s</div>%s%s</article></main>"
                % (crumbs, esc(p['title']), esc(b['name']), p['pub'].isoformat(), p['pub'].strftime('%d %B %Y'), p['body'], cta, related))
        mod = git_modified(p['src'])
        mod = mod if mod and mod > p['pub'] + dt.timedelta(hours=2) else p['pub']
        ld['dateModified'] = mod.isoformat()
        ld['inLanguage'] = 'en-IN' if b.get('audience') == 'india' else 'en-US'
        ld['isPartOf'] = {"@type": "WebSite", "name": b['name'], "url": site_url(b)}
        lds = [ld, {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": b['name'], "item": site_url(b)}]
            + ([{"@type": "ListItem", "position": 2, "name": lab, "item": site_url(b).rstrip('/') + label_path(lab)}] if lab else [])
            + [{"@type": "ListItem", "position": 3 if lab else 2, "name": p['title'], "item": site_url(b).rstrip('/') + p['path']}]}]
        faq = extract_faq(p['body'])
        if len(faq) >= 2 and 'FAQPage' not in p['body']:
            lds.append({"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
                {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]})
        ldtxt = ''.join('<script type="application/ld+json">%s</script>' % json.dumps(x, ensure_ascii=False).replace('</', '<\\/') for x in lds)
        write(p['path'], page_html(key, parts, p['title'] + ' | ' + b['name'], p['desc'], p['path'], main, 'article', p['img'],
                                   ldtxt, times=(p['pub'].isoformat(), mod.isoformat())))
    # pages
    for pg in pages:
        if key == 'jobs' and pg['path'] == '/p/work-with-karmyug-ai.html':
            langs = ['नमस्ते', 'নমস্কার', 'வணக்கம்', 'నమస్కారం', 'ನಮಸ್ಕಾರ', 'നമസ്കാരം', 'નમસ્તે', 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 'ନମସ୍କାର', 'آداب', '+ your language']
            bars = ''.join("<i style='height:%dpx'></i>" % (14 + (i * 37) % 46) for i in range(48))
            hero = ("<section class='kh'><div class='wrap kh-grid'><div><span class='kh-air'>ON AIR · HIRING</span><h1>Work with <em>Karmyug AI</em></h1>"
                    "<p>Project-based voice recording in every Indian language. Apply on the company's own platform. No fee, ever.</p>"
                    "<div class='cta'><a class='btn kh-btn' href='%s' rel='noopener'>Apply on work.karmyug.in</a><a class='btn ghost kh-ghost' href='#how'>How it works</a></div></div>"
                    "<div class='kh-bubbles' aria-label='Indian languages welcome'>%s</div></div><div class='kh-wave' aria-hidden='true'>%s</div></section>"
                    % (karmyug_link('page-hero'), ''.join("<span>%s</span>" % esc(x) for x in langs), bars))
            body = pg['body'].replace('<h2>How to apply, step by step</h2>', "<h2 id='how'>How to apply, step by step</h2>", 1)
            body = re.sub(r'<p><a class="btn"[^>]*>.*?</a></p>\n?', '', body, count=1, flags=re.S)
            main = hero + "<main class='wrap'><article class='post kh-post'><p class='crumbs'><a href='/'>%s</a></p><div class='post-body'>%s</div><p><a class='btn' href='%s' rel='noopener'>Apply on Karmyug AI</a></p></article></main>" % (esc(b['name']), body, karmyug_link('page-bottom'))
            pk = dict(parts); pk['style'] = parts['style'] + KH_CSS
            faq_ld = ''
            if pg['faq']:
                faq_ld = "<script type='application/ld+json'>%s</script>" % json.dumps({'@context': 'https://schema.org', '@type': 'FAQPage', 'mainEntity': [
                    {'@type': 'Question', 'name': q, 'acceptedAnswer': {'@type': 'Answer', 'text': a}} for q, a in pg['faq']]}, ensure_ascii=False).replace('</', '<\\/')
            write(pg['path'], page_html(key, pk, pg['seo_title'] or (pg['title'] + ' | ' + b['name']), pg['meta'] or text(pg['body'])[:160], pg['path'], main, extra_head=faq_ld))
            continue
        main = "<main class='wrap'><article class='post'><p class='crumbs'><a href='/'>%s</a></p><h1>%s</h1><div class='post-body'>%s</div></article></main>" % (esc(b['name']), esc(pg['title']), pg['body'])
        write(pg['path'], page_html(key, parts, pg['seo_title'] or (pg['title'] + ' | ' + b['name']), pg['meta'] or text(pg['body'])[:160], pg['path'], main))
    # labels + archive
    thin = {l for l in labels if l != HIRING_LABEL and sum(l in p['labels'] for p in posts) < MIN_LABEL_POSTS}
    for l in labels:
        lp = [p for p in posts if l in p['labels']]
        main = "<section class='band zone'><div class='wrap'><div class='head'><h1>%s</h1></div><div class='grid'>%s</div></div></section>" % (esc(l), ''.join(card(p, b) for p in lp) or '<p>No articles in this section yet.</p>')
        write(label_path(l), page_html(key, parts, l + ' | ' + b['name'], '%s articles on %s' % (l, b['name']), label_path(l), main,
                                       extra_head='<meta name="robots" content="noindex,follow">' if l in thin else ''))
    lis = ''.join("<li><a href='%s'>%s</a><time>%s</time></li>" % (p['path'], esc(p['title']), p['pub'].strftime('%d %b %Y')) for p in posts)
    write('/archive/', page_html(key, parts, 'All articles | ' + b['name'], 'Every article on ' + b['name'], '/archive/', "<main class='wrap'><article class='post'><h1>All articles</h1><ul class='archive'>%s</ul></article></main>" % lis))
    chips = ''.join("<a class='nf-chip' href='%s'>%s</a>" % (label_path(l), esc(l)) for l in labels)
    nf_cards = ''.join(card(p, b) for p in posts[:3])
    nf_hire = ("<a class='nf-hire' href='/p/work-with-karmyug-ai.html'><b>Looking for work?</b> Karmyug AI is hiring voice recorders in every Indian language. See how to apply &rarr;</a>" if key == 'jobs' else '')
    nf = ("<main class='nf'><section class='nf-hero'><div class='wrap nf-grid'><div class='nf-num' aria-hidden='true'><span>4</span><span class='nf-o'><i></i></span><span>4</span></div>"
          "<div><p class='nf-kick'>Wrong turn</p><h1>This page took a day off.</h1><p class='nf-lead'>The link may be old or typed wrong. Search the site, jump to a section, or pick a fresh article below.</p>"
          "<form class='nf-search' action='https://www.google.com/search' method='get'><input type='hidden' name='sitesearch' value='%s'><input name='q' aria-label='Search this site' placeholder='Search %s…'><button type='submit'>Search</button></form>"
          "<div class='nf-chips'><a class='nf-chip home' href='/'>Home</a>%s<a class='nf-chip' href='/archive/'>All articles</a></div>%s</div></div></section>"
          "<section class='band zone'><div class='wrap'><div class='head'><h2>Fresh on %s</h2></div><div class='grid'>%s</div></div></section></main>"
          % (urlparse(site_url(b)).netloc, esc(b['name']), chips, nf_hire, esc(b['name']), nf_cards))
    parts_nf = dict(parts); parts_nf['style'] = parts['style'] + NF_CSS
    write('/404.html', page_html(key, parts_nf, 'Page not found | ' + b['name'], 'Page not found', '/404.html', nf, extra_head='<meta name="robots" content="noindex">'))
    # sitemap, robots, feed, redirects, headers
    base = site_url(b).rstrip('/')
    urls = [('/', posts[0]['pub'] if posts else None)] + [(p['path'], p['pub']) for p in posts] + [(pg['path'], None) for pg in pages] + [(label_path(l), None) for l in labels if l not in thin]
    sm = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for u, t in urls:
        sm.append('<url><loc>%s</loc>%s</url>' % (esc(base + quote(u, safe="/%")), ('<lastmod>%s</lastmod>' % t.date().isoformat()) if t else ''))
    sm.append('</urlset>')
    write('/sitemap.xml', '\n'.join(sm))
    # llms.txt: plain map of the site for AI assistants (GEO)
    ll = ['# %s' % b['name'], '', '> %s' % b['topic'], '',
          'Audience: %s. Every article names its official sources and is checked before publishing. No paid placements.' % ('India' if b.get('audience') == 'india' else 'United States, United Kingdom, Canada and Australia'),
          '', '## Articles', '']
    ll += ['- [%s](%s%s): %s' % (p['title'], base, p['path'], p['desc']) for p in posts[:100]]
    ll += ['', '## About', ''] + ['- [%s](%s%s)' % (pg['title'], base, pg['path']) for pg in pages]
    write('/llms.txt', '\n'.join(ll) + '\n')
    write('/%s.txt' % INDEXNOW_KEY, INDEXNOW_KEY)
    write('/robots.txt', 'User-agent: *\nAllow: /\nSitemap: %s/sitemap.xml\n' % base)
    items = ''.join('<item><title>%s</title><link>%s</link><guid>%s</guid><pubDate>%s</pubDate><description>%s</description></item>'
                    % (esc(p['title']), esc(base + p['path']), esc(base + p['path']), format_datetime(p['pub']), esc(p['desc'])) for p in posts[:30])
    write('/feed.xml', '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>%s</title><link>%s/</link><description>%s</description><language>%s</language>%s</channel></rss>' % (esc(b['name']), base, esc(b['topic']), 'en-in' if b.get('audience')=='india' else 'en-us', items))
    write('/_redirects', '/feeds/posts/default  /feed.xml  301\n/feeds/*  /feed.xml  301\n/search  /archive/  302\n')
    write('/_headers', '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/*.html\n  Cache-Control: public, max-age=300\n')
    if b.get('adsense_pub'):
        write('/ads.txt', 'google.com, %s, DIRECT, f08c47fec0942fa0\n' % b['adsense_pub'])
    return len(posts), len(pages), len(labels)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(ROOT, 'site'))
    ap.add_argument('--only')
    a = ap.parse_args()
    for k in ([a.only] if a.only else [b['key'] for b in NET['blogs']]):
        n = build(k, a.out)
        print('%-10s posts=%d pages=%d labels=%d -> %s' % (k, *n, site_url(BLOGS[k])))
