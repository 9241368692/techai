import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';
let ctx: Ctx;
before(async () => { ctx = await bootstrap(); const s = await setupSite(); await draft(s); });
after(async () => { await ctx.cleanup(); });
test('backup is consistent and restore-tested against its own manifest, even while the live DB keeps changing', async () => {
  const b = await import('../src/core/backup.ts'); const { audit } = await import('../src/core/audit.ts'); const { pool } = await import('../src/db.ts');
  const f = await b.backup();
  await audit(pool, 'test', 'after.backup', {});                    // live DB moves on after the dump
  const r: any = await b.restoreTest(f);
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.audit_chain_ok, true); assert.ok(r.counts.revisions[0] >= 1);
});
test('a backup cannot be read without the right key', async () => {
  const b = await import('../src/core/backup.ts'); const { readFileSync } = await import('node:fs');
  const f = await b.backup(); const buf = readFileSync(f); buf[buf.length - 1] ^= 1;
  assert.throws(() => b.decryptBuf(buf));
});
