#!/usr/bin/env python3
"""Read-mostly Cloudflare diagnostics for the deploy token (prints no secrets)."""
import json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
import importlib.util
spec = importlib.util.spec_from_file_location('d', os.path.join(os.path.dirname(__file__), 'cf-deploy.py')); d = importlib.util.module_from_spec(spec); spec.loader.exec_module(d)
A = d.ACCOUNT
def show(label, r):
    print(label, '->', 'ok' if r.get('success') else r.get('errors'), json.dumps(r.get('result'))[:200] if r.get('success') else '')
show('account tokens/verify', d.cf('GET', '/accounts/%s/tokens/verify' % A))
show('user tokens/verify', d.cf('GET', '/user/tokens/verify'))
show('account', d.cf('GET', '/accounts/%s' % A))
show('workers subdomain', d.cf('GET', '/accounts/%s/workers/subdomain' % A))
show('list scripts', d.cf('GET', '/accounts/%s/workers/scripts' % A))
code = b"export default { fetch() { return new Response('ok') } }"
body, ct = d.multipart([('metadata', None, 'application/json', json.dumps({'main_module': 'w.js', 'compatibility_date': '2026-01-01'}).encode()),
                        ('w.js', 'w.js', 'application/javascript+module', code)])
show('PUT test script', d.cf_raw('PUT', '/accounts/%s/workers/scripts/wfhjob-diag' % A, body, ct))
show('DELETE test script', d.cf('DELETE', '/accounts/%s/workers/scripts/wfhjob-diag' % A))
