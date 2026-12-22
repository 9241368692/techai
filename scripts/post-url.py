#!/usr/bin/env python3
"""Print the live URL (new domain) of an article file in posts/ or posts/drafts/.
Usage: python3 scripts/post-url.py posts/<file>.html
The URL is the same one scripts/build-site.py builds, so it can be used in the Sheet log."""
import importlib.util, json, os, re, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location('bs', os.path.join(root, 'scripts/build-site.py'))
src = open(spec.origin).read()
ns = {'__name__': 'bs_lib', '__file__': spec.origin}
# load only the helper definitions (slugify, site_url, BLOGS) without running the build
exec(compile(src.split('def main')[0] if 'def main' in src else src, spec.origin, 'exec'), ns)
f = sys.argv[1]
txt = open(f, encoding='utf-8').read()
h = json.loads(re.match(r'<!--(.*?)-->', txt, re.S).group(1))
d = re.match(r'(\d{4})-(\d{2})-', os.path.basename(f))
b = ns['BLOGS'][h['blog']]
import datetime as _dt
day = _dt.date(int(d.group(1)), int(d.group(2)), int(re.match(r'\d{4}-\d{2}-(\d{2})', os.path.basename(f)).group(1)))
# posts first published on Blogger keep their old path (blogger/url-map.json), exactly as build-site.py does
from urllib.parse import urlparse as _up
_mp = ns['URLMAP'].get(_up(b['url']).netloc, {})
_live = {ns['norm'](p['title']): p['path'] for p in _mp.get('posts', [])}.get(ns['norm'](h['title']))
print(ns['site_url'](b).rstrip('/') + (_live or '/%s/%s/%s.html' % (d.group(1), d.group(2), ns['post_slug'](h['title'], day))))
