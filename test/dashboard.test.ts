import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite } from './fixtures.ts';

let ctx: Ctx; let base = ''; let srv: any; let cookie = ''; let csrf = ''; let siteId = ''; let secret = '';
const M = async () => ({ db: await import('../src/db.ts'), auth: await import('../src/core/auth.ts'), totp: await import('../src/lib/totp.ts'), app: await import('../src/dashboard/app.ts') });
const code = async () => { const { totp } = await M(); return totp.totpAt(secret, totp.currentStep()); };
before(async () => {
  ctx = await bootstrap(); siteId = await setupSite({ unlock: false }); const m = await M();
  const o = await m.auth.createOwner('founder@example.com', 'correct horse battery staple'); secret = o.totpSecret;
  srv = m.app.createDashboardServer().listen(0); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(async () => { srv?.close(); await ctx.cleanup(); });
const post = (path: string, f: Record<string, string>, withCookie = true) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(withCookie ? { cookie } : {}) }, body: new URLSearchParams(f) });

test('unauthenticated access redirects to login; API returns 401', async () => {
  const r = await fetch(base + '/', { redirect: 'manual' }); assert.equal(r.status, 303); assert.equal(r.headers.get('location'), '/login');
  assert.equal((await fetch(base + '/api/budget')).status, 401);
});
test('wrong password and wrong TOTP are refused with a uniform message', async () => {
  const a = await post('/login', { email: 'founder@example.com', password: 'nope-nope-nope', code: '000000' }, false);
  assert.equal(a.status, 401);
  const b = await post('/login', { email: 'founder@example.com', password: 'correct horse battery staple', code: '000000' }, false); assert.equal(b.status, 401);
  assert.match(await a.text(), /invalid credentials/); assert.match(await b.text(), /invalid credentials/);
});
test('login with valid password + TOTP sets HttpOnly SameSite=Strict cookie; replayed code refused', async () => {
  const c = await code(); const r = await post('/login', { email: 'founder@example.com', password: 'correct horse battery staple', code: c }, false);
  assert.equal(r.status, 303); const sc = r.headers.get('set-cookie')!; assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/);
  cookie = sc.split(';')[0];
  const again = await post('/login', { email: 'founder@example.com', password: 'correct horse battery staple', code: c }, false); assert.equal(again.status, 401, 'TOTP replay');
  const h = await (await fetch(base + '/', { headers: { cookie } })).text(); csrf = h.match(/name="_csrf" value="([^"]+)"/)![1];
  assert.match(h, /Overview/); assert.match(h, /ENGAGED/, 'kill switch starts engaged');
});
test('POST without CSRF token is rejected and changes nothing', async () => {
  const r = await post('/safety', { do: 'kill', active: '0', reason: 'x' }); assert.equal(r.status, 403);
  const { db } = await M(); assert.equal((await db.one(db.pool, `SELECT (value->>'active')::boolean a FROM app_state WHERE key='kill_switch'`)).a, true);
});
test('all pages render for the owner without error', async () => {
  for (const p of ['/', '/queue', '/articles', '/agents', '/budget', '/monetization', '/revenue', '/traffic', '/locales', '/crm', '/safety', '/audit']) {
    const r = await fetch(base + p, { headers: { cookie } }); assert.equal(r.status, 200, p); const t = await r.text(); assert.doesNotMatch(t, /Internal error/, p);
  }
  const ag = await (await fetch(base + '/agents', { headers: { cookie } })).text(); for (let i = 1; i <= 12; i++) assert.match(ag, new RegExp('B' + String(i).padStart(2, '0')));
  const mo = await (await fetch(base + '/monetization', { headers: { cookie } })).text(); for (const id of ['M01', 'M13', 'M25']) assert.match(mo, new RegExp(id));
});
test('monetization: activation without evidence/approval is refused through the UI; nothing becomes active', async () => {
  const r = await (await post('/monetization', { _csrf: csrf, do: 'transition', method: 'M01', to: 'active' })).text();
  assert.match(r, /Refused/); const { db } = await M();
  assert.notEqual((await db.one(db.pool, `SELECT state FROM monetization_activation WHERE method_id='M01' AND site_id=$1`, [siteId])).state, 'active');
});
test('kill switch can be released and re-engaged from the dashboard and is audited', async () => {
  await post('/safety', { _csrf: csrf, do: 'kill', active: '0', reason: 'staging test' });
  const { db } = await M(); assert.equal((await db.one(db.pool, `SELECT (value->>'active')::boolean a FROM app_state WHERE key='kill_switch'`)).a, false);
  await post('/safety', { _csrf: csrf, do: 'kill', active: '1', reason: 'back to safe' });
  assert.equal((await db.one(db.pool, `SELECT (value->>'active')::boolean a FROM app_state WHERE key='kill_switch'`)).a, true);
  assert.ok((await db.one(db.pool, `SELECT count(*)::int n FROM audit_events WHERE action LIKE 'kill_switch%' OR action LIKE '%kill%'`)).n >= 2);
});
test('audit chain verifies, then detects tampering', async () => {
  const ok = await (await post('/audit', { _csrf: csrf, do: 'verify' })).text(); assert.match(ok, /intact/);
  const { db } = await M();
  await db.pool.query(`ALTER TABLE audit_events DISABLE TRIGGER USER`); await db.pool.query(`UPDATE audit_events SET action='tampered' WHERE seq=(SELECT min(seq) FROM audit_events)`); await db.pool.query(`ALTER TABLE audit_events ENABLE TRIGGER USER`);
  assert.match(await (await post('/audit', { _csrf: csrf, do: 'verify' })).text(), /BROKEN/);
});
test('service API: agent token scoped by permission; B05 cannot publish; owner pause needs owner', async () => {
  const { auth } = await M(); const b05 = auth.signServiceToken('B05'), b01 = auth.signServiceToken('B01');
  const h = (t: string) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json' });
  assert.equal((await fetch(base + '/api/budget', { headers: h(b01) })).status, 200);
  assert.equal((await fetch(base + '/api/revisions/00000000-0000-0000-0000-000000000000/publish', { method: 'POST', headers: h(b05), body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/site/pause', { method: 'POST', headers: h(b01), body: '{}' })).status, 403);
  assert.equal((await fetch(base + '/api/budget', { headers: h(b01 + 'x') })).status, 401);
});
test('security headers: CSP locks down, no framing, no caching', async () => {
  const r = await fetch(base + '/login'); assert.match(r.headers.get('content-security-policy')!, /default-src 'none'/); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('cache-control'), 'no-store');
});
test('a locked account answers exactly like a wrong password (no enumeration)', async () => {
  const { db } = await M(); await db.pool.query(`UPDATE users SET locked_until=now() + interval '10 minutes'`);
  const r = await post('/login', { email: 'founder@example.com', password: 'correct horse battery staple', code: '000000' }, false);
  assert.equal(r.status, 401); const t = await r.text(); assert.match(t, /invalid credentials/); assert.doesNotMatch(t, /locked/);
  await db.pool.query(`UPDATE users SET locked_until=NULL, failed_attempts=0`);
});
test('API: malformed JSON is a 400, not a crash', async () => {
  const { auth } = await M(); const r = await fetch(base + '/api/tasks', { method: 'POST', headers: { authorization: `Bearer ${auth.signServiceToken('B01')}`, 'content-type': 'application/json' }, body: '{not json' });
  assert.equal(r.status, 400);
});
test('V5 pages render for the owner; missing integrations show as unavailable, never as zero', async () => {
  const { db } = await M(); const ind = await import('../src/network/industries.ts'); const eng = await import('../src/engines/index.ts'); await ind.seedIndustries(); await eng.seedEngines();
  for (const pth of ['/', '/sites', '/industries', '/engines', '/distribution', '/reviews', '/alerts', '/resources', '/setup']) {
    const r = await fetch(base + pth, { headers: { cookie } }); assert.equal(r.status, 200, pth); const t = await r.text(); assert.doesNotMatch(t, /Internal error/, pth);
  }
  const ov = await (await fetch(base + '/', { headers: { cookie } })).text();
  assert.match(ov, /unavailable \(no provider report imported\)/); assert.match(ov, /ENGAGED/); for (const e of ['viral', 'jobs', 'linkedin', 'distribution', 'organic', 'competitor', 'retention', 'repurposing', 'hybrid', 'formats']) assert.match(ov, new RegExp(`>${e}<`));
  const st = await (await fetch(base + '/setup', { headers: { cookie } })).text(); assert.match(st, /none: drafting is blocked/); assert.match(st, /not configured: production readiness blocked/);
  void db;
});
test('V5 site selector: per-site pause acts only on the selected site; setup stores secrets encrypted and never echoes them', async () => {
  const { db } = await M();
  const b = (await db.one(db.pool, `INSERT INTO sites(slug,name,paused) VALUES ('second','Second Site',false) RETURNING id`)).id;
  const pg = await fetch(base + `/safety?site=${b}`, { headers: { cookie } }); const sc = pg.headers.get('set-cookie') ?? ''; assert.match(sc, /pubos_site=/);
  const ck = `${cookie}; pubos_site=${b}`;
  await fetch(base + `/safety?site=${b}`, { method: 'POST', redirect: 'manual', headers: { cookie: ck, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, do: 'pause', paused: '1', reason: 'test' }) });
  assert.equal((await db.one(db.pool, 'SELECT paused FROM sites WHERE id=$1', [b])).paused, true); assert.equal((await db.one(db.pool, 'SELECT paused FROM sites WHERE id=$1', [siteId])).paused, false, 'other site untouched');
  const r = await fetch(base + '/setup', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, do: 'llm', provider: 'gemini', kind: 'gemini', models: 'gemini-free-model', apikey: 'SECRET-KEY-123', terms: 'https://ai.google.dev/pricing', quota: '100', period: 'day', billing: 'no billing account on project', commercial: '1' }) });
  const t = await r.text(); assert.doesNotMatch(t, /SECRET-KEY-123/); assert.match(t, /key stored/);
  const row = await db.one(db.pool, `SELECT ciphertext FROM vault_secrets WHERE name='llm:gemini'`); assert.ok(row && !row.ciphertext.includes('SECRET-KEY-123'));
  const logs = await db.one(db.pool, `SELECT count(*)::int n FROM audit_events WHERE details::text LIKE '%SECRET-KEY-123%'`); assert.equal(logs.n, 0, 'secret never reaches the audit log');
});
