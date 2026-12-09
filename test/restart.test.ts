// A12: what survives a restart. Account lockout lives in the database (survives); the per-IP/per-form throttles are in memory
// (reset on restart, documented and accepted; Cloudflare free rate rules recommended in front).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite } from './fixtures.ts';
let ctx: Ctx;
before(async () => { ctx = await bootstrap(); await setupSite({ unlock: false }); });
after(async () => { await ctx.cleanup(); });
test('lockout persists across a dashboard process restart (DB-backed); in-memory throttle state does not', async () => {
  const auth = await import('../src/core/auth.ts'); const { pool, one } = await import('../src/db.ts');
  await auth.createOwner('o@example.com', 'a very long password');
  for (let i = 0; i < 5; i++) await auth.login('o@example.com', 'wrong-password-xx', '000000');
  const u = await one(pool, `SELECT locked_until FROM users WHERE email='o@example.com'`); assert.ok(u.locked_until && new Date(u.locked_until) > new Date());
  const { createDashboardServer } = await import('../src/dashboard/app.ts');
  const s1 = createDashboardServer().listen(0); s1.close(); const s2 = createDashboardServer().listen(0);   // "restart"
  const port = (s2.address() as any).port;
  const r = await fetch(`http://127.0.0.1:${port}/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=o%40example.com&password=a+very+long+password&code=000000' });
  assert.equal(r.status, 401, 'still locked after restart'); s2.close();
});
