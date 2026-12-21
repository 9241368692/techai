#!/usr/bin/env python3
"""Stage 2 of the Blogger plan: Blogger themes whose canonical points to the new wfhjob.in sites.

For every post and page in blogger/url-map.json that also exists on the new site (checked against a
fresh build), the Blogger theme emits <link rel=canonical> to the new URL. Every other Blogger view
(labels, archives, search) keeps Blogger's own canonical. Also adds the GA4 tag.
Usage: python3 scripts/make-canonical-themes.py --site /tmp/site --out out/blogger-canonical
"""
import argparse, json, os, re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GA = 'G-XD6TLW669Q'
THEME = {'techai': 'techai', 'jobs': 'wfh', 'ecommerce': 'ecom', 'education': 'edu',
         'marketing': 'mkt', 'cyber': 'cyber', 'cloud': 'cloud'}
HOST = {'techai': 'https://tech.wfhjob.in', 'jobs': 'https://www.wfhjob.in', 'ecommerce': 'https://shop.wfhjob.in',
        'education': 'https://learn.wfhjob.in', 'marketing': 'https://grow.wfhjob.in',
        'cyber': 'https://safe.wfhjob.in', 'cloud': 'https://host.wfhjob.in'}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--site', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--urls', help='file of live Blogger URLs (from the blogger-urls workflow), added to url-map.json')
    a = ap.parse_args()
    net = json.load(open(os.path.join(ROOT, 'blogger/network.json'), encoding='utf-8'))
    blogs = {x['key']: x for x in net['blogs']}
    umap = json.load(open(os.path.join(ROOT, 'blogger/url-map.json'), encoding='utf-8'))
    os.makedirs(a.out, exist_ok=True)
    report = []
    for key, tf in THEME.items():
        b = blogs[key]
        old = b['url'].rstrip('/')
        oldhost = old.split('//')[1]
        new = HOST[key]
        entry = umap[oldhost]
        pairs, missing = [], []
        paths = [it['path'] for it in entry['posts'] + entry.get('pages', [])]
        if a.urls:
            paths += [u.strip().split(oldhost, 1)[1] for u in open(a.urls) if oldhost in u]
        for p in sorted(set(paths)):
            if os.path.exists(os.path.join(a.site, key, p.lstrip('/'))):
                pairs.append((old + p, new + p))
                continue
            # Blogger cut the slug short; the new site uses the full title slug in the same month folder
            d, stem = os.path.split(p)
            folder = os.path.join(a.site, key, d.lstrip('/'))
            hits = sorted(f for f in (os.listdir(folder) if os.path.isdir(folder) else [])
                          if f.endswith('.html') and f.startswith(stem[:-5]))
            if not hits:  # Blogger also drops small words ("a", "the"): match the words in order
                def sub(short, full):
                    it = iter(full)
                    return all(w in it for w in short)
                sw = stem[:-5].split('-')
                hits = sorted(f for f in (os.listdir(folder) if os.path.isdir(folder) else [])
                              if f.endswith('.html') and sub(sw, f[:-5].split('-')))
            if len(hits) == 1:
                pairs.append((old + p, new + d + '/' + hits[0]))
            else:
                missing.append(p + (' (%d matches)' % len(hits) if hits else ''))
        conds = ''.join("<b:elseif cond='data:blog.canonicalUrl == &quot;%s&quot; or data:blog.canonicalUrl == &quot;%s&quot;'/><link href='%s' rel='canonical'/>"
                        % (o, o.replace('https://', 'http://', 1), n) for o, n in pairs)
        head = ("<meta content='text/html; charset=UTF-8' http-equiv='Content-Type'/>"
                "<meta content='blogger' name='generator'/>"
                "<link expr:href='data:blog.blogspotFaviconUrl' rel='icon' type='image/x-icon'/>"
                "<b:if cond='data:view.isHomepage'><link href='%s/' rel='canonical'/>%s"
                "<b:else/><link expr:href='data:blog.canonicalUrl' rel='canonical'/></b:if>"
                "<link expr:href='data:blog.homepageUrl + &quot;feeds/posts/default&quot;' expr:title='data:blog.title + &quot; - Atom&quot;' rel='alternate' type='application/atom+xml'/>"
                "<link expr:href='data:blog.homepageUrl + &quot;feeds/posts/default?alt=rss&quot;' expr:title='data:blog.title + &quot; - RSS&quot;' rel='alternate' type='application/rss+xml'/>"
                "<script async='async' src='https://www.googletagmanager.com/gtag/js?id=%s'/>"
                "<script>//<![CDATA[\nwindow.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','%s');\n//]]></script>"
                % (new, conds, GA, GA))
        src = open(os.path.join(ROOT, 'themes', tf + '.xml'), encoding='utf-8').read()
        assert src.count("<b:include data='blog' name='all-head-content'/>") == 1, tf
        out = src.replace("<b:include data='blog' name='all-head-content'/>", head, 1)
        out = out.replace("<meta content='fx-v3' name='theme-build'/>", "<meta content='fx-v3-canonical' name='theme-build'/>", 1)
        # structured data on the homepage should name the new site too
        out = re.sub(r"(<script type='application/ld\+json'>.*?</script>)",
                     lambda m: m.group(1).replace(old, new), out, flags=re.S)
        name = b['name']
        fn = os.path.join(a.out, '%s theme.xml' % name)
        open(fn, 'w', encoding='utf-8').write(out)
        report.append('%-20s %2d posts/pages -> %s  (not on new site: %s)' % (name, len(pairs), new, ', '.join(missing) or 'none'))
    print('\n'.join(report))


if __name__ == '__main__':
    main()
