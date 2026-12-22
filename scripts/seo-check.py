#!/usr/bin/env python3
"""SEO / AEO / GEO checker for one article file (posts/*.html or posts/drafts/*.html).
Usage: python3 scripts/seo-check.py <file> [<file> ...]
Prints PASS / WARN / FAIL lines per check; exits 1 if any FAIL. Rules: docs/seo-playbook.md"""
import html, json, re, sys
from urllib.parse import urlparse

NET = json.load(open(__file__.rsplit('/scripts/', 1)[0] + '/blogger/network.json'))
HOSTS = {b['key']: urlparse(b['url']).netloc for b in NET['blogs']}
ALL_HOSTS = set(HOSTS.values())
# new domains (wfhjob.in) count as the same blog as the old blogspot host
ALIAS = {b['domain']: urlparse(b['url']).netloc for b in NET['blogs'] if b.get('domain')}


def words(t):
    return re.findall(r"[\w₹'-]+", t.lower())


def text_of(h):
    h = re.sub(r'<script.*?</script>', ' ', h, flags=re.S | re.I)
    return html.unescape(re.sub(r'<[^>]+>', ' ', h))


def has_phrase(hay, kw):
    """True if all keyword words (ignoring very short ones) appear in hay."""
    ks = [w for w in words(kw) if len(w) > 2]
    hw = set(words(hay))
    return bool(ks) and all(w in hw for w in ks)


def check(path):
    raw = open(path, encoding='utf-8').read()
    m = re.match(r'^<!--(\{.*?\})-->\n?', raw, re.S)
    res = []
    def r(level, name, msg=''):
        res.append((level, name, msg))
    if not m:
        r('FAIL', 'header', 'no JSON header line'); return res
    head = json.loads(m.group(1)); body = raw[m.end():]
    body = re.sub(r'^<!--.*?-->\n?', '', body, flags=re.S)  # status comments
    kw = head.get('keyword', ''); kws = head.get('keywords', []); meta = head.get('meta', '')
    title = head.get('title', ''); host = HOSTS.get(head.get('blog', ''), '')
    txt = text_of(body); wc = len(words(txt))

    r('PASS' if kw else 'FAIL', 'keyword field', kw or 'add "keyword" to header')
    r('PASS' if 3 <= len(kws) <= 8 else 'WARN', 'secondary keywords', f'{len(kws)} (want 3-8)')
    r('PASS' if 120 <= len(meta) <= 160 else ('WARN' if meta else 'FAIL'), 'meta description', f'{len(meta)} chars (want 120-160)')
    if meta and kw and not has_phrase(meta, kw): r('WARN', 'meta has keyword', 'primary keyword not in meta')
    r('PASS' if 40 <= len(title) <= 70 else 'WARN', 'title length', f'{len(title)} chars (want 40-70)')
    if kw:
        r('PASS' if has_phrase(title, kw) else 'FAIL', 'keyword in title', title)
        first = ' '.join(words(txt)[:100])
        r('PASS' if has_phrase(first, kw) else 'FAIL', 'keyword in first 100 words')
    # answer-first block
    am = re.search(r'<p>\s*<(?:strong|b)>\s*In one line:?\s*</(?:strong|b)>(.*?)</p>', body, re.S | re.I)
    if am:
        n = len(words(text_of(am.group(1))))
        r('PASS' if 25 <= n <= 70 else 'WARN', 'answer-first block', f'{n} words (want 40-60)')
    else:
        r('FAIL', 'answer-first block', 'add <p><strong>In one line:</strong> ...</p> near the top')
    r('FAIL' if re.search(r'<h1[\s>]', body, re.I) else 'PASS', 'no H1 in body')
    h2 = [text_of(x) for x in re.findall(r'<h2[^>]*>(.*?)</h2>', body, re.S | re.I)]
    r('PASS' if len(h2) >= 4 else 'FAIL', 'H2 sections', f'{len(h2)} (want 4+)')
    if kw:
        r('PASS' if any(has_phrase(x, kw) or len(set(words(kw)) & set(words(x))) >= 2 for x in h2) else 'WARN', 'keyword in an H2')
    r('PASS' if 700 <= wc <= 1600 else ('WARN' if 550 <= wc <= 2000 else 'FAIL'), 'word count', str(wc))
    r('PASS' if re.search(r'<(table|ol|ul)[\s>]', body, re.I) else 'WARN', 'table or list')
    # FAQ
    faq_i = re.search(r'questions people ask', body, re.I)
    faq_part = body[faq_i.start():] if faq_i else ''
    faq_part = re.split(r'<h[23][^>]*>\s*Sources', faq_part, flags=re.I)[0]
    qs = [text_of(x).strip() for x in re.findall(r'<h3[^>]*>(.*?)</h3>', faq_part, re.S | re.I)]
    qs += [text_of(x).strip() for x in re.findall(r'<p>\s*<(?:b|strong)>(.*?)</(?:b|strong)>', faq_part, re.S | re.I)]
    qs = [q for q in qs if q.endswith('?')]
    r('PASS' if len(qs) >= 3 else 'FAIL', 'FAQ questions', f'{len(qs)} questions after "Questions people ask" (want 3-5, as <h3> or <p><b>Q?</b>)')
    ld = re.findall(r'<script[^>]*application/ld\+json[^>]*>(.*?)</script>', body, re.S | re.I)
    faq_ld = None
    for blk in ld:
        try:
            d = json.loads(blk)
            if d.get('@type') == 'FAQPage': faq_ld = d
        except Exception:
            r('FAIL', 'JSON-LD valid', 'a ld+json block does not parse')
    if faq_ld:
        n = len(faq_ld.get('mainEntity', []))
        r('PASS' if n == len(qs) and n >= 3 else 'WARN', 'FAQPage JSON-LD', f'{n} entries vs {len(qs)} visible questions')
    else:
        r('FAIL', 'FAQPage JSON-LD', 'add FAQPage structured data matching the visible FAQ')
    # links
    links = re.findall(r'<a\s[^>]*href="([^"]+)"', body, re.I)
    hosts = [ALIAS.get(urlparse(u).netloc, urlparse(u).netloc) for u in links if u.startswith('http')]
    internal = [h for h in hosts if h == host]
    network = [h for h in hosts if h in ALL_HOSTS and h != host]
    external = [h for h in hosts if h not in ALL_HOSTS and 'githubusercontent' not in h]
    r('PASS' if internal else 'WARN', 'internal link (same blog)', f'{len(internal)}')
    r('PASS' if network else 'WARN', 'network link (sister blog)', f'{len(network)} (only when relevant)')
    r('PASS' if len(set(external)) >= 2 else 'FAIL', 'official source links', f'{len(set(external))} domains (want 2+)')
    bad_anchor = re.findall(r'<a\s[^>]*>\s*(click here|here|link)\s*</a>', body, re.I)
    if bad_anchor: r('WARN', 'anchor text', 'avoid "click here"/"here"')
    # image
    alt = re.search(r'<img[^>]*alt="([^"]*)"', body, re.I)
    if not alt: r('FAIL', 'image alt', 'no image or no alt')
    elif kw: r('PASS' if len(set(words(kw)) & set(words(alt.group(1)))) >= max(1, len(set(words(kw))) // 2) else 'WARN', 'keyword in image alt', alt.group(1)[:80])
    # trust + stuffing
    r('PASS' if re.search(r'facts checked on', txt, re.I) else 'FAIL', '"Facts checked on" line')
    r('PASS' if re.search(r'>\s*Sources\s*<', body, re.I) else 'WARN', 'Sources section')
    if kw and wc:
        kwl = ' '.join(words(kw)); n = ' '.join(words(txt)).count(kwl)
        dens = 100 * n * max(1, len(words(kw))) / wc
        r('PASS' if dens <= 2.5 else 'WARN', 'keyword density', f'{dens:.1f}% (keep under 2.5%)')
    # AI-writing tells (humanizer)
    dashes = txt.count('\u2014') + txt.count(' \u2013 ')
    r('PASS' if dashes <= 3 else 'WARN', 'AI tells: long dashes', f'{dashes} (keep 3 or fewer; run the humanizer pass)')
    stock = ['delve','tapestry','in today\'s fast-paced','in the ever-evolving','it\'s important to note','it is important to note','navigate the','game-changer','game changer','unlock the','unleash','seamless','embark','a testament to','in conclusion','not just','whether you\'re','look no further','landscape of','realm of','elevate your','boost your','supercharge','harness the power']
    low = txt.lower(); hits = [w for w in stock if w in low]
    r('PASS' if len(hits) <= 1 else ('FAIL' if len(hits) >= 4 else 'WARN'), 'AI tells: stock phrases', ', '.join(hits) or 'none')
    return res


fail = False
for f in sys.argv[1:]:
    print(f'== {f}')
    for lv, name, msg in check(f):
        print(f'{lv:4}  {name}' + (f' - {msg}' if msg else ''))
        fail |= lv == 'FAIL'
sys.exit(1 if fail else 0)
