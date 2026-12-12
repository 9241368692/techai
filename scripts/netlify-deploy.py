#!/usr/bin/env python3
"""Deploy site/<key>/ folders to Netlify (one Netlify site per blog) with the REST API.

Needs env NETLIFY_AUTH_TOKEN (a Netlify personal access token, stored as a GitHub secret).
For each blog in blogger/network.json: finds the Netlify site named `wfhjob-<key>` (creates it
if missing), makes sure its custom domain is the blog's `domain`, then does a file-digest deploy
(only changed files are uploaded) and publishes it. Prints one line per blog. Stdlib only.
Usage: python3 scripts/netlify-deploy.py [--only <key>] [--dir site]
"""
import argparse, hashlib, json, os, sys, time, urllib.error, urllib.request

API = 'https://api.netlify.com/api/v1'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOKEN = os.environ.get('NETLIFY_AUTH_TOKEN', '')


def call(method, path, body=None, raw=None, ctype='application/json'):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={'Authorization': 'Bearer ' + TOKEN, 'Content-Type': ctype, 'User-Agent': 'techai-network-deploy'})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                t = r.read()
                return json.loads(t) if t else {}
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors='replace')[:300]
            if e.code in (429, 500, 502, 503) and attempt < 3:
                time.sleep(3 * (attempt + 1)); continue
            raise SystemExit('Netlify API %s %s -> %s %s' % (method, path, e.code, msg))


def find_site(names, domain):
    page = 1
    while True:
        sites = call('GET', '/sites?filter=all&per_page=100&page=%d' % page)
        for s in sites:
            if s.get('name') in names or (domain and s.get('custom_domain') == domain):
                return s
        if len(sites) < 100:
            return None
        page += 1


def ensure_site(key, domain):
    names = ['wfhjob-' + key, 'wfhjob-in-' + key, 'wfhjob-' + key + '-site']
    s = find_site(names, domain)
    if not s:
        for name in names:
            try:
                s = call('POST', '/sites', {'name': name}); break
            except SystemExit as e:
                if '422' not in str(e): raise
        print('  created Netlify site', s['name'], '->', s.get('ssl_url') or s.get('url'))
    if domain and s.get('custom_domain') != domain:
        aliases = []
        if domain.startswith('www.'):
            aliases = [domain[4:]]  # apex wfhjob.in also served (redirects to www)
        try:
            s = call('PATCH', '/sites/' + s['id'], {'custom_domain': domain, 'domain_aliases': aliases})
            print('  custom domain set:', domain, ('+ ' + ', '.join(aliases)) if aliases else '')
        except SystemExit as e:
            print('  custom domain PENDING (will retry on the next run):', domain, '-', str(e)[-120:])
    return s


def deploy(site, folder):
    files = {}
    for dp, _, fns in os.walk(folder):
        for fn in fns:
            fp = os.path.join(dp, fn)
            rel = '/' + os.path.relpath(fp, folder).replace(os.sep, '/')
            files[rel] = (fp, hashlib.sha1(open(fp, 'rb').read()).hexdigest())
    d = call('POST', '/sites/%s/deploys' % site['id'], {'files': {k: v[1] for k, v in files.items()}, 'async': False})
    need = set(d.get('required') or [])
    by_sha = {}
    for rel, (fp, sha) in files.items():
        by_sha.setdefault(sha, []).append(rel)
    up = 0
    for sha in need:
        rel = by_sha[sha][0]
        call('PUT', '/deploys/%s/files%s' % (d['id'], urllib.request.quote(rel)), raw=open(files[rel][0], 'rb').read(), ctype='application/octet-stream')
        up += 1
    for _ in range(60):
        st = call('GET', '/deploys/' + d['id'])
        if st.get('state') in ('ready', 'error'):
            break
        time.sleep(3)
    return st.get('state'), up, len(files), st.get('ssl_url') or st.get('url')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--only'); ap.add_argument('--dir', default=os.path.join(ROOT, 'site'))
    a = ap.parse_args()
    if not TOKEN:
        print('NETLIFY_AUTH_TOKEN is not set: skipping deploy (add it as a GitHub secret).')
        sys.exit(0)
    net = json.load(open(os.path.join(ROOT, 'blogger/network.json')))
    bad = 0
    for b in net['blogs']:
        if a.only and b['key'] != a.only:
            continue
        folder = os.path.join(a.dir, b['key'])
        if not os.path.isdir(folder):
            print(b['key'], 'no build folder, skipped'); continue
        site = ensure_site(b['key'], b.get('domain'))
        state, up, total, url = deploy(site, folder)
        print('%-10s %s  uploaded %d/%d files  %s  (netlify: %s.netlify.app)' % (b['key'], state.upper(), up, total, 'https://' + b.get('domain', ''), site['name']))
        bad += state != 'ready'
    sys.exit(1 if bad else 0)
