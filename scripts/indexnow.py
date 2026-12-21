#!/usr/bin/env python3
"""Tell IndexNow (Bing, Yandex, Seznam, Naver) about new and changed URLs on all 7 sites.
Reads the built sitemaps; sends URLs whose lastmod is within --days (default 3), plus each homepage.
Usage: python3 scripts/indexnow.py --dir site [--days 3] [--all]"""
import argparse, datetime as dt, json, os, re, urllib.request, importlib.util

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(root, 'scripts/build-site.py')).read()
key = re.search(r"INDEXNOW_KEY = '([0-9a-f]+)'", src).group(1)
ap = argparse.ArgumentParser()
ap.add_argument('--dir', required=True)
ap.add_argument('--days', type=int, default=3)
ap.add_argument('--all', action='store_true')
a = ap.parse_args()
since = dt.date.today() - dt.timedelta(days=a.days)
for site in sorted(os.listdir(a.dir)):
    sm = os.path.join(a.dir, site, 'sitemap.xml')
    if not os.path.exists(sm):
        continue
    xml = open(sm, encoding='utf-8').read()
    urls = []
    for loc, lm in re.findall(r'<loc>([^<]+)</loc>(?:<lastmod>([^<]+)</lastmod>)?', xml):
        if a.all or loc.endswith('/') and loc.count('/') == 3 or (lm and dt.date.fromisoformat(lm) >= since):
            urls.append(loc)
    if not urls:
        continue
    host = urls[0].split('/')[2]
    body = json.dumps({'host': host, 'key': key, 'keyLocation': 'https://%s/%s.txt' % (host, key), 'urlList': urls[:10000]}).encode()
    req = urllib.request.Request('https://api.indexnow.org/indexnow', data=body, headers={'Content-Type': 'application/json; charset=utf-8'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            print(host, len(urls), 'urls ->', r.status)
    except Exception as e:
        print(host, len(urls), 'urls -> error', getattr(e, 'code', ''), e)
