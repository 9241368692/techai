// A04 off-site backups, A06 SMTP outbox, A07 alerts/uptime/resources — exercised against a real local SMTP server and real HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SMTPServer } from 'smtp-server';
import { bootstrap, type Ctx } from './helpers.ts';
import { setupSite, draft } from './fixtures.ts';

const OWNER = 'owner:test';
let ctx: Ctx; let siteId = ''; let smtp: SMTPServer; let smtpPort = 0; const inbox: { to: string; raw: string }[] = [];
const M = async () => ({ db: await import('../src/db.ts'), mail: await import('../src/core/mailer.ts'), al: await import('../src/core/alerts.ts'), off: await import('../src/core/offsite.ts'), bk: await import('../src/core/backup.ts'), cg: await import('../src/core/costguard.ts'), vault: await import('../src/core/vault.ts'), wf: await import('../src/monetization/workflows.ts') });
before(async () => {
  ctx = await bootstrap(); siteId = await setupSite(); await draft(siteId);
  smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData(stream, session, cb) { let raw = ''; stream.on('data', (d) => (raw += d)); stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address).join(','), raw }); cb(); }); },
    onRcptTo(addr, _s, cb) { if (addr.address.endsWith('@bounce.test')) return cb(new Error('550 mailbox unavailable')); cb(); } });
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r)); smtpPort = (smtp.server.address() as any).port;
});
after(async () => { smtp?.close(); await ctx.cleanup(); });

test('A06: no SMTP configured => nothing sent, mail stays queued, one deduplicated owner alert', async () => {
  const m = await M();
  await m.db.pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind) VALUES ($1,'reader@example.com','Confirm','Please confirm','newsletter_confirm')`, [siteId]);
  const r1 = await m.mail.sendPending(); const r2 = await m.mail.sendPending();
  assert.equal(r1.sent, 0); assert.equal(r1.reason, 'smtp_not_configured');
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='email_not_configured' AND acknowledged_at IS NULL`)).n, 1); void r2;
});
test('A06: authorised SMTP sends transactional mail; consent re-checked; unsubscribe and bounces suppress; retries bounded', async () => {
  const m = await M(); const nodemailer = (await import('nodemailer')).default;
  await m.cg.registerZeroCostProvider(m.db.pool, { provider: 'smtp', kind: 'email', evidenceUrl: 'internal:existing-mailbox-contract', evidenceNote: 'owner existing mailbox; no per-message charge', expiresAt: new Date(Date.now() + 864e5), approvedBy: OWNER, quotaLimit: 100, quotaPeriod: 'day', billingDisabledEvidence: 'existing plan, no overage billing', commercialUseOk: true });
  await m.mail.setSmtpConfig({ host: '127.0.0.1', port: smtpPort, secure: false, user: 'u', from: 'TechAI <desk@techai.test>', bulkAllowed: true }, OWNER);
  m.mail.setTransportForTests(nodemailer.createTransport({ host: '127.0.0.1', port: smtpPort, secure: false, ignoreTLS: true }) as any);
  const r = await m.mail.sendPending(); assert.equal(r.sent, 1, JSON.stringify(r) + JSON.stringify(await m.db.all(m.db.pool, 'SELECT status,last_error,kind FROM mail_queue')));
  assert.equal((await m.db.one(m.db.pool, `SELECT status, message_id FROM mail_queue WHERE to_email='reader@example.com'`)).status, 'sent');
  assert.ok(inbox.some((x) => x.to === 'reader@example.com'));
  // newsletter: confirmed subscriber gets List-Unsubscribe; unsubscribed one is suppressed at send time
  const sub = await m.wf.subscribe(siteId, 'fan@example.com', 'en', 'consent text'); const sub2 = await m.wf.subscribe(siteId, 'gone@example.com', 'en', 'consent text');
  await m.db.pool.query(`UPDATE subscribers SET status='confirmed', confirmed_at=now() WHERE email IN ('fan@example.com','gone@example.com')`);
  const issue = await m.wf.draftIssue(siteId, 'Weekly digest', 'Three useful reads this week.'); await m.wf.approveIssue(issue, OWNER);
  assert.equal(await m.mail.queueIssue(issue, OWNER), 2);
  await m.db.pool.query(`UPDATE subscribers SET status='unsubscribed' WHERE email='gone@example.com'`);      // unsubscribes after queueing
  await m.mail.sendPending();
  const fan = inbox.find((x) => x.to === 'fan@example.com'); assert.ok(fan); assert.match(fan!.raw, /List-Unsubscribe:\s+</); assert.match(fan!.raw, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
  assert.ok(!inbox.some((x) => x.to === 'gone@example.com'));
  assert.equal((await m.db.one(m.db.pool, `SELECT status FROM mail_queue WHERE to_email='gone@example.com'`)).status, 'suppressed');
  void sub; void sub2;
  // bounce: server rejects => retry with backoff, never more than 5 attempts
  await m.db.pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind) VALUES ($1,'x@bounce.test','Hi','Body','transactional')`, [siteId]);
  for (let i = 0; i < 6; i++) { await m.db.pool.query(`UPDATE mail_queue SET next_attempt_at=now() WHERE to_email='x@bounce.test'`); await m.mail.sendPending(); }
  const b = await m.db.one(m.db.pool, `SELECT status, attempts FROM mail_queue WHERE to_email='x@bounce.test'`); assert.equal(b.status, 'failed'); assert.equal(b.attempts, 5);
  await m.mail.suppress('x@bounce.test', 'bounced');
  await m.db.pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind) VALUES ($1,'x@bounce.test','Hi again','Body','transactional')`, [siteId]); await m.mail.sendPending();
  assert.equal((await m.db.one(m.db.pool, `SELECT status FROM mail_queue WHERE to_email='x@bounce.test' AND subject='Hi again'`)).status, 'suppressed');
  // bulk blocked unless the owner authorised bulk sending on this mailbox
  await m.mail.setSmtpConfig({ host: '127.0.0.1', port: smtpPort, secure: false, user: 'u', from: 'desk@techai.test', bulkAllowed: false }, OWNER);
  await m.db.pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind,subscriber_id) SELECT $1,'fan@example.com','Digest 2','Body','newsletter_issue',id FROM subscribers WHERE email='fan@example.com'`, [siteId]); await m.mail.sendPending();
  assert.equal((await m.db.one(m.db.pool, `SELECT status FROM mail_queue WHERE subject='Digest 2'`)).status, 'blocked');
  m.mail.setTransportForTests(null);
});
test('A07: simulated outage raises one critical alert after two failed checks; recovery resolves it; owner is emailed', async () => {
  const m = await M(); let up = false;
  const srv = http.createServer((_q, r) => { r.statusCode = up ? 200 : 503; r.end(); }); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/healthz`, t = [{ siteId, url }];
  await m.al.uptimeCheck(t); assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='site_down' AND acknowledged_at IS NULL`)).n, 0, 'one blip is not an outage');
  await m.al.uptimeCheck(t); await m.al.uptimeCheck(t);
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='site_down' AND acknowledged_at IS NULL`)).n, 1, 'deduplicated');
  await m.db.pool.query(`INSERT INTO app_state(key,value) VALUES ('owner_contact','{"email":"owner@example.com"}') ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);
  const n = await m.al.notifyAlerts(); assert.ok(n.notified >= 1);
  assert.ok((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM mail_queue WHERE to_email='owner@example.com' AND kind='alert'`)).n >= 1);
  up = true; await m.al.uptimeCheck(t);
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='site_down' AND acknowledged_at IS NULL`)).n, 0, 'recovery resolves');
  srv.close();
});
test('A07: backup failure / staleness alert; A04 off-site copy is checksum-verified and restore-tested FROM the off-site copy', async () => {
  const m = await M();
  await m.al.backupFreshness(); assert.ok((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='backup_stale' AND acknowledged_at IS NULL`)).n >= 1);
  const blocked = await m.off.shipOffsite(await m.bk.backup()); assert.equal(blocked.status, 'blocked');
  const dest = mkdtempSync(join(tmpdir(), 'pubos-offsite-')); await m.off.setOffsite(dest, OWNER);
  const bf = await m.bk.backup(); const r = await m.off.shipOffsite(bf); assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.equal(readdirSync(dest).filter((f) => f.endsWith('.sql.enc')).length, 1);
  const row = await m.db.one(m.db.pool, `SELECT restore_ok, verified_at FROM offsite_backups ORDER BY uploaded_at DESC LIMIT 1`); assert.equal(row.restore_ok, true); assert.ok(row.verified_at);
  await m.al.backupFreshness();
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind IN ('backup_stale','offsite_backup_missing') AND acknowledged_at IS NULL`)).n, 0);
  const { writeFileSync } = await import('node:fs'); writeFileSync(join(dest, 'not-a-dir'), 'x'); await m.off.setOffsite(join(dest, 'not-a-dir', 'sub'), OWNER);   // unwritable destination
  const f = await m.off.shipOffsite(await m.bk.backup()); assert.equal(f.status, 'failed');
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='offsite_failed' AND acknowledged_at IS NULL`)).n, 1);
});
test('resource sampling records measured headroom; pressure thresholds raise an alert', async () => {
  const m = await M(); const r = await m.al.sampleResources({ loadPerCpu: 999, memFreeMb: 1, diskFreeMb: 1 }); assert.equal(r.pressure, false);
  const p = await m.al.sampleResources({ loadPerCpu: 999, memFreeMb: 10_000_000, diskFreeMb: 1 }); assert.equal(p.pressure, true);
  assert.equal((await m.db.one(m.db.pool, `SELECT count(*)::int n FROM alerts WHERE kind='resource_pressure' AND acknowledged_at IS NULL`)).n, 1);
  await m.db.pool.query('DELETE FROM resource_samples'); await m.al.sampleResources({ loadPerCpu: 999, memFreeMb: 1, diskFreeMb: 1 });
});
