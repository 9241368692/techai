#!/usr/bin/env python3
"""Deploy site/<key>/ folders to Cloudflare Workers (static assets), one Worker per blog.

Needs env CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (GitHub secrets). Uses the Cloudflare REST API directly (no wrangler).
Worker name: wfhjob-<key>. Custom domain: the blog's `domain` from blogger/network.json
(jobs also gets the apex wfhjob.in, which the worker 301-redirects to www).

Only changed sites are deployed: a hash of each built folder is written to build-hash.txt and
compared with the live copy. --force deploys everything.
Before attaching a custom domain it removes old CNAME/A/AAAA records for that host (e.g. the
Netlify ones) because Workers custom domains manage their own DNS. TXT/MX records are never touched.
If the zone is not active on Cloudflare yet, it deploys to workers.dev only and prints PENDING.
Usage: python3 scripts/cf-deploy.py [--dir site] [--only <key>] [--force]
"""
import argparse, hashlib, json, os, sys, urllib.error, urllib.request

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


def cf_raw(method, path, data, ctype, token=None):
    req = urllib.request.Request(API + path, method=method, data=data,
                                 headers={'Authorization': 'Bearer ' + (token or TOKEN), 'Content-Type': ctype})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        return {'success': False, 'status': e.code, 'errors': e.read().decode(errors='replace')[:400]}


def multipart(fields):
    b = '----wfh' + hashlib.md5(os.urandom(8)).hexdigest()
    out = b''
    for name, fn, ct, data in fields:
        out += ('--%s\r\nContent-Disposition: form-data; name="%s"' % (b, name)).encode()
        if fn:
            out += ('; filename="%s"' % fn).encode()
        out += ('\r\nContent-Type: %s\r\n\r\n' % ct).encode() + data + b'\r\n'
    return out + ('--%s--\r\n' % b).encode(), 'multipart/form-data; boundary=' + b


def deploy_worker(name, d):
    import base64, mimetypes
    files = {}
    for base, dirs, fs in os.walk(d):
        for f in fs:
            if f in ('_headers', '_redirects'):
                continue
            p = os.path.join(base, f)
            raw = open(p, 'rb').read()
            b64 = base64.b64encode(raw).decode()
            ext = os.path.splitext(f)[1].lstrip('.')
            h = hashlib.sha256((b64 + ext).encode()).hexdigest()[:32]
            files['/' + os.path.relpath(p, d).replace(os.sep, '/')] = (h, len(raw), b64, mimetypes.guess_type(f)[0] or 'application/octet-stream')
    manifest = {k: {'hash': v[0], 'size': v[1]} for k, v in files.items()}
    r = cf('POST', '/accounts/%s/workers/scripts/%s/assets-upload-session' % (ACCOUNT, name), {'manifest': manifest})
    if not r.get('success'):
        return 'upload-session: %s' % r.get('errors')
    jwt = r['result']['jwt']
    by_hash = {v[0]: v for v in files.values()}
    done = jwt
    for bucket in r['result'].get('buckets') or []:
        body, ct = multipart([(h, h, by_hash[h][3], by_hash[h][2].encode()) for h in bucket])
        u = cf_raw('POST', '/accounts/%s/workers/assets/upload?base64=true' % ACCOUNT, body, ct, token=jwt)
        if not u.get('success'):
            return 'asset upload: %s' % u.get('errors')
        done = (u.get('result') or {}).get('jwt') or done
    meta = {'main_module': 'worker.js', 'compatibility_date': '2026-01-01',
            'assets': {'jwt': done, 'config': {'html_handling': 'none', 'not_found_handling': 'none'}},
            'bindings': [{'type': 'assets', 'name': 'ASSETS'}]}
    code = open(os.path.join(ROOT, 'scripts', 'cf-worker.js'), 'rb').read()
    body, ct = multipart([('metadata', None, 'application/json', json.dumps(meta).encode()),
                          ('worker.js', 'worker.js', 'application/javascript+module', code)])
    u = cf_raw('PUT', '/accounts/%s/workers/scripts/%s' % (ACCOUNT, name), body, ct)
    if not u.get('success'):
        return 'script upload: %s' % u.get('errors')
    cf('POST', '/accounts/%s/workers/scripts/%s/subdomain' % (ACCOUNT, name), {'enabled': True, 'previews_enabled': False})
    return ''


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
    t = cf('GET', '/accounts/%s/workers/scripts' % ACCOUNT)
    print('Workers access on account: %s' % ('ok' if t.get('success') else t.get('errors')))
    sub = (cf('GET', '/accounts/%s/workers/subdomain' % ACCOUNT).get('result') or {}).get('subdomain', '')
    if not sub:
        for cand in ('wfhjob', 'wfhjob-in', 'wfhjobin'):
            r = cf('PUT', '/accounts/%s/workers/subdomain' % ACCOUNT, {'subdomain': cand})
            if r.get('success'):
                sub = cand
                print('Created workers.dev subdomain: %s.workers.dev' % sub)
                break
            print('workers.dev subdomain %s: %s' % (cand, r.get('errors')))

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
            have = {x.get('hostname') for x in (cf('GET', '/accounts/%s/workers/domains?service=%s' % (ACCOUNT, name)).get('result') or [])}
            missing = [h for h in hosts if h not in have] if zone_ok else []
            if not missing:
                print('%-10s unchanged, skipped' % key)
                continue
            for h in missing:
                clear_dns(zone['id'], h)
                cd = cf('PUT', '/accounts/%s/workers/domains' % ACCOUNT, {'hostname': h, 'service': name, 'zone_id': zone['id'], 'environment': 'production'})
                print('%-10s unchanged; attach %s -> %s' % (key, h, 'ok' if cd.get('success') else cd.get('errors')))
            continue
        if zone_ok:
            for h in hosts:
                clear_dns(zone['id'], h)
        err = deploy_worker(name, d)
        if not err and zone_ok:
            for h in hosts:
                cd = cf('PUT', '/accounts/%s/workers/domains' % ACCOUNT,
                        {'hostname': h, 'service': name, 'zone_id': zone['id'], 'environment': 'production'})
                if not cd.get('success'):
                    err += ' domain %s: %s' % (h, cd.get('errors'))
        if err:
            failed += 1
            print('%-10s FAILED: %s' % (key, err))
            continue
        where = ', '.join(hosts) if zone_ok else 'workers.dev only (custom domain PENDING: zone not active)'
        print('%-10s deployed %s -> %s' % (key, hsh, where))
        if sub:
            import time
            for attempt in range(6):
                try:
                    with urllib.request.urlopen(urllib.request.Request('https://%s.%s.workers.dev/' % (name, sub), headers={'User-Agent': 'Mozilla/5.0 wfhjob-deploy-check'}), timeout=20) as rr:
                        print('   check https://%s.%s.workers.dev/ -> %s' % (name, sub, rr.status)); break
                except Exception as e:
                    if attempt == 5:
                        print('   check https://%s.%s.workers.dev/ -> %s' % (name, sub, e))
                    time.sleep(10)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
