#!/usr/bin/env python3
"""Deploy site/<key>/ folders to Cloudflare Workers (static assets), one Worker per blog.

Needs env CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (GitHub secrets). Uses `npx wrangler`.
Worker name: wfhjob-<key>. Custom domain: the blog's `domain` from blogger/network.json
(jobs also gets the apex wfhjob.in, which the worker 301-redirects to www).

Only changed sites are deployed: a hash of each built folder is written to build-hash.txt and
compared with the live copy. --force deploys everything.
Before attaching a custom domain it removes old CNAME/A/AAAA records for that host (e.g. the
Netlify ones) because Workers custom domains manage their own DNS. TXT/MX records are never touched.
If the zone is not active on Cloudflare yet, it deploys to workers.dev only and prints PENDING.
Usage: python3 scripts/cf-deploy.py [--dir site] [--only <key>] [--force]
"""
import argparse, hashlib, json, os, subprocess, sys, tempfile, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = 'https://api.cloudflare.com/client/v4'
TOKEN = os.environ.get('CLOUDFLARE_API_TOKEN', '')
ACCOUNT = os.environ.get('CLOUDFLARE_ACCOUNT_ID', '')
ZONE_NAME = 'wfhjob.in'


def cf(method, path, body=None):
    req = urllib.request.Request(API + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        return {'success': False, 'status': e.code, 'errors': e.read().decode(errors='replace')[:300]}


def folder_hash(d):
    h = hashlib.sha256()
    for base, dirs, files in os.walk(d):
        dirs.sort()
        for f in sorted(files):
            if f == 'build-hash.txt':
                continue
            p = os.path.join(base, f)
            h.update(os.path.relpath(p, d).encode() + b'\0')
            with open(p, 'rb') as fh:
                h.update(fh.read())
    h.update(open(os.path.join(ROOT, 'scripts', 'cf-worker.js'), 'rb').read())
    return h.hexdigest()[:20]


def live_hash(urls):
    for u in urls:
        try:
            req = urllib.request.Request(u + '/build-hash.txt', headers={'User-Agent': 'wfhjob-deploy', 'Cache-Control': 'no-cache'})
            with urllib.request.urlopen(req, timeout=15) as r:
                return r.read().decode().strip()
        except Exception:
            continue
    return ''


def clear_dns(zone_id, host):
    res = cf('GET', '/zones/%s/dns_records?name=%s&per_page=50' % (zone_id, host))
    for rec in res.get('result') or []:
        if rec['type'] in ('CNAME', 'A', 'AAAA') and not (rec.get('meta') or {}).get('read_only'):
            if 'workers' in json.dumps(rec.get('meta') or {}).lower():
                continue
            d = cf('DELETE', '/zones/%s/dns_records/%s' % (zone_id, rec['id']))
            print('   removed old DNS %s %s -> %s (%s)' % (rec['type'], host, rec['content'], 'ok' if d.get('success') else d.get('errors')))


def main():
    global ACCOUNT
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', default='site')
    ap.add_argument('--only')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    if not TOKEN or not ACCOUNT:
        print('SKIP: CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID not set')
        return 0
    net = json.load(open(os.path.join(ROOT, 'blogger', 'network.json')))
    blogs = net['blogs'] if isinstance(net.get('blogs'), dict) else {b['key']: b for b in net['blogs']}

    z = cf('GET', '/zones?name=' + ZONE_NAME)
    zone = (z.get('result') or [None])[0]
    zone_ok = bool(zone and zone.get('status') == 'active')
    print('Zone %s: %s' % (ZONE_NAME, zone.get('status') if zone else 'NOT FOUND (token needs Zone read)'))
    zacc = ((zone or {}).get('account') or {}).get('id', '')
    if zone and zacc and zacc != ACCOUNT:
        print('NOTE: CLOUDFLARE_ACCOUNT_ID secret does not match the account that owns %s%s; using the zone\'s account id instead.'
              % (ZONE_NAME, ' (looks like the Zone ID was pasted)' if ACCOUNT == zone.get('id') else ''))
        ACCOUNT = zacc
    os.environ['CLOUDFLARE_ACCOUNT_ID'] = ACCOUNT
    v = cf('GET', '/user/tokens/verify')
    print('Token: %s' % ((v.get('result') or {}).get('status') or v.get('errors')))
    t = cf('GET', '/accounts/%s/workers/scripts' % ACCOUNT)
    print('Workers access on account: %s' % ('ok' if t.get('success') else t.get('errors')))
    sub = (cf('GET', '/accounts/%s/workers/subdomain' % ACCOUNT).get('result') or {}).get('subdomain', '')

    failed = 0
    for key, b in blogs.items():
        if a.only and key != a.only:
            continue
        d = os.path.abspath(os.path.join(ROOT, a.dir, key))
        if not os.path.isdir(d):
            continue
        name = 'wfhjob-' + key
        hosts = [b['domain']] + (['wfhjob.in'] if b['domain'] == 'www.wfhjob.in' else [])
        hsh = folder_hash(d)
        open(os.path.join(d, 'build-hash.txt'), 'w').write(hsh + '\n')
        urls = (['https://' + b['domain']] if zone_ok else []) + (['https://%s.%s.workers.dev' % (name, sub)] if sub else [])
        if not a.force and live_hash(urls) == hsh:
            print('%-10s unchanged, skipped' % key)
            continue
        if zone_ok:
            for h in hosts:
                clear_dns(zone['id'], h)
        routes = ''.join('{ pattern = "%s", custom_domain = true },' % h for h in hosts) if zone_ok else ''
        toml = (
            'name = "%s"\nmain = "%s"\ncompatibility_date = "2026-01-01"\nworkers_dev = true\n'
            'routes = [%s]\n\n[assets]\ndirectory = "%s"\nbinding = "ASSETS"\n'
            'html_handling = "none"\nnot_found_handling = "none"\n'
        ) % (name, os.path.join(ROOT, 'scripts', 'cf-worker.js'), routes, d)
        with tempfile.NamedTemporaryFile('w', suffix='.toml', delete=False) as t:
            t.write(toml)
        r = subprocess.run(['npx', '--yes', 'wrangler@4', 'deploy', '--config', t.name],
                           capture_output=True, text=True, env=dict(os.environ, CI='1', CLOUDFLARE_ACCOUNT_ID=ACCOUNT))
        out = (r.stdout + r.stderr).strip().splitlines()
        if r.returncode != 0:
            failed += 1
            print('%-10s FAILED\n   %s' % (key, '\n   '.join(out[-12:])))
            continue
        where = ', '.join(hosts) if zone_ok else 'workers.dev only (custom domain PENDING: zone not active)'
        print('%-10s deployed %s -> %s' % (key, hsh, where))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
