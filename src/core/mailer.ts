// A06: outbound email through the OWNER'S EXISTING authorised SMTP mailbox only (no paid email service). Consent, unsubscribe,
// suppression, rate limits (via the zero-cost guard quota) and bounded retries. Newsletter consent is re-checked at send time.
import nodemailer from 'nodemailer';
import { pool, one, all } from '../db.ts';
import { getSecret } from './vault.ts';
import { withZeroCost, CostDenied } from './costguard.ts';
import { audit } from './audit.ts';
import { raiseAlert } from './alerts.ts';

export const SMTP_PROVIDER = 'smtp';
export interface SmtpConfig { host: string; port: number; secure: boolean; user: string; from: string; bulkAllowed: boolean; replyTo?: string; }
export type Transport = { sendMail(m: any): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[] }> };
export async function smtpConfig(): Promise<SmtpConfig | null> { const r = await one(pool, `SELECT value FROM app_state WHERE key='smtp'`); return r?.value?.host ? r.value : null; }
export async function setSmtpConfig(c: SmtpConfig, actor: string) {
  if (!actor.startsWith('owner:')) throw new Error('owner only');
  if (!/^[a-z0-9.-]+$/i.test(c.host) || !(c.port > 0 && c.port < 65536) || !/@/.test(c.from)) throw new Error('invalid SMTP settings');
  await pool.query(`INSERT INTO app_state(key,value) VALUES ('smtp',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify(c)]);
  await audit(pool, actor, 'smtp.configured', { host: c.host, port: c.port, from: c.from, bulkAllowed: c.bulkAllowed });
}
let transportOverride: Transport | null = null;
export const setTransportForTests = (t: Transport | null) => { transportOverride = t; };
async function transport(c: SmtpConfig): Promise<Transport | null> {
  if (transportOverride) return transportOverride;
  const pass = await getSecret('smtp_password'); if (!pass) return null;
  return nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass }, pool: false, requireTLS: !c.secure, tls: { rejectUnauthorized: true } }) as unknown as Transport;
}
const BULK = new Set(['newsletter', 'newsletter_issue', 'digest']);
const OWN_SITE_ORIGIN = (siteDomain: string | null) => siteDomain ? `https://${siteDomain}` : (process.env.PUBOS_SITE_ORIGIN ?? 'http://127.0.0.1:8081');

export async function sendPending(limit = 20) {
  const c = await smtpConfig();
  const pending = (await one(pool, `SELECT count(*)::int n FROM mail_queue WHERE status IN ('queued','retry')`)).n;
  if (!c || !(await transport(c))) { if (pending) await raiseAlert({ kind: 'email_not_configured', severity: 'warning', message: `${pending} email(s) waiting: SMTP is not configured (Setup → Email).`, dedupeKey: 'email_not_configured' }); return { sent: 0, deferred: pending, reason: 'smtp_not_configured' }; }
  const t = (await transport(c))!;
  let sent = 0, failed = 0, suppressed = 0, deferred = 0;
  const rows = await all(pool, `UPDATE mail_queue SET status='sending' WHERE id IN (SELECT id FROM mail_queue WHERE status IN ('queued','retry') AND next_attempt_at <= now() ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING *`, [limit]);
  for (const m of rows) {
    const finish = (status: string, extra: Record<string, unknown> = {}) => pool.query(`UPDATE mail_queue SET status=$2, last_error=$3, sent_at=$4, message_id=$5, attempts=$6, next_attempt_at=$7 WHERE id=$1`,
      [m.id, status, extra.err ?? null, extra.sentAt ?? null, extra.messageId ?? m.message_id, extra.attempts ?? m.attempts, extra.next ?? new Date()]);
    const sup = await one(pool, 'SELECT reason FROM email_suppressions WHERE email=$1', [m.to_email.toLowerCase()]);
    if (sup && (BULK.has(m.kind) || sup.reason !== 'unsubscribed')) { await finish('suppressed', { err: `suppressed: ${sup.reason}` }); suppressed++; continue; }
    let unsubUrl: string | null = null;
    if (BULK.has(m.kind)) {
      if (!c.bulkAllowed) { await finish('blocked', { err: 'bulk mail not authorised for this mailbox (Setup → Email)' }); deferred++; continue; }
      const sub = m.subscriber_id ? await one(pool, `SELECT s.status, s.unsub_token_hash, s.locale, st.domain FROM subscribers s JOIN sites st ON st.id=s.site_id WHERE s.id=$1`, [m.subscriber_id]) : null;
      if (!sub || sub.status !== 'confirmed') { await finish('suppressed', { err: 'subscriber not confirmed or unsubscribed at send time' }); suppressed++; continue; }
      unsubUrl = `${OWN_SITE_ORIGIN(sub.domain)}/${sub.locale}/newsletter/unsubscribe?h=${sub.unsub_token_hash}`;
    }
    try {
      const info = await withZeroCost(SMTP_PROVIDER, null, () => t.sendMail({ from: c.from, to: m.to_email, subject: m.subject, text: m.body + (unsubUrl ? `\n\nUnsubscribe: ${unsubUrl}` : ''), replyTo: c.replyTo,
        messageId: `<${m.id}@publishing-os>`,                                   // stable id: a retried send is recognisable as the same message
        headers: unsubUrl ? { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {} }), { siteId: m.site_id, essential: !BULK.has(m.kind) });
      if ((info.rejected as unknown[] | undefined)?.length) throw new Error('recipient rejected by server');
      await finish('sent', { sentAt: new Date(), messageId: info.messageId ?? `<${m.id}@publishing-os>` }); sent++;
    } catch (e) {
      const err = (e as Error).message.slice(0, 200);
      if (e instanceof CostDenied) { await finish('queued', { err, next: new Date(Date.now() + 15 * 60e3) }); deferred++; continue; }   // quota: wait, never pay
      const attempts = m.attempts + 1;
      if (attempts >= 5) { await finish('failed', { err, attempts }); failed++; await raiseAlert({ kind: 'email_failed', severity: 'warning', message: `Email to ${m.to_email.replace(/(.).+@/, '$1***@')} failed after 5 attempts`, details: { id: m.id, err }, dedupeKey: `email_failed:${m.id}` }); }
      else { await finish('retry', { err, attempts, next: new Date(Date.now() + 2 ** attempts * 60e3) }); }
    }
  }
  return { sent, failed, suppressed, deferred };
}
export async function suppress(email: string, reason: 'unsubscribed' | 'bounced' | 'complaint' | 'owner', actor = 'system') {
  await pool.query(`INSERT INTO email_suppressions(email, reason) VALUES ($1,$2) ON CONFLICT (email) DO UPDATE SET reason=EXCLUDED.reason`, [email.toLowerCase(), reason]);
  await audit(pool, actor, 'email.suppressed', { reason });
}
/** Queue an approved newsletter issue to every confirmed subscriber of its site (consent re-checked again at send time). */
export async function queueIssue(issueId: string, actor: string) {
  const i = await one(pool, 'SELECT * FROM newsletter_issues WHERE id=$1', [issueId]);
  if (!i || i.status !== 'approved') throw new Error('issue must be approved first');
  const subs = await all(pool, `SELECT id, email FROM subscribers WHERE site_id=$1 AND status='confirmed'`, [i.site_id]);
  for (const s of subs) await pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind,subscriber_id,idempotency_key) VALUES ($1,$2,$3,$4,'newsletter_issue',$5,$6) ON CONFLICT (idempotency_key) DO NOTHING`, [i.site_id, s.email, i.subject, i.body, s.id, `issue:${issueId}:${s.id}`]);
  await pool.query(`UPDATE newsletter_issues SET status='sent' WHERE id=$1`, [issueId]); await audit(pool, actor, 'newsletter.queued', { issueId, recipients: subs.length });
  return subs.length;
}
