// linkedin (B05), repurposing (B06), distribution (B08). Everything is derived from an APPROVED, PUBLISHED revision and bound to
// its content hash: a newer revision or a withdrawal invalidates queued variants. Channels send only through supported,
// owner-authorised API endpoints (email via the consented outbox, Telegram Bot API); every other channel gets a manual draft.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pool, one, all } from '../db.ts';
import { esc } from '../lib/html.ts';
import { sha256 } from '../lib/crypto.ts';
import { mediaDir } from '../config.ts';
import { renderPng, paletteFor } from '../agents/creative.ts';
import { withZeroCost } from '../core/costguard.ts';
import { getSecret } from '../core/vault.ts';
import { audit } from '../core/audit.ts';
import type { EngineCtx } from './index.ts';

const SUPPORTED_API: Record<string, boolean> = { email: true, telegram: true };   // LinkedIn articles/newsletters, WhatsApp Channels, Instagram etc.: draft export only
async function recentPublished(siteId: string, days = 14) {
  return all(pool, `SELECT a.id article_id, a.locale, a.slug, a.industry_id, a.category, r.id revision_id, r.title, r.summary, r.content_hash, s.domain, s.name site_name,
      (SELECT id FROM reviews v WHERE v.revision_id=r.id AND v.kind='qc' AND v.decision='approve' ORDER BY created_at DESC LIMIT 1) qc_review
    FROM articles a JOIN revisions r ON r.id=a.published_revision_id JOIN sites s ON s.id=a.site_id
    WHERE a.site_id=$1 AND NOT a.demo AND a.state <> 'archived' AND EXISTS (SELECT 1 FROM releases rel WHERE rel.revision_id=r.id AND rel.status='published' AND rel.published_at > now() - make_interval(days => $2))`, [siteId, days]);
}
const canonical = (a: any, channel: string) => `${a.domain ? `https://${a.domain}` : (process.env.PUBOS_SITE_ORIGIN ?? 'http://127.0.0.1:8081')}/${a.locale}/${a.slug}?utm_source=${channel}&utm_medium=social&utm_campaign=${encodeURIComponent(a.slug).slice(0, 60)}`;
const claimsOf = (rev: string) => all(pool, `SELECT id, claim AS text FROM claims WHERE revision_id=$1 AND verified ORDER BY id LIMIT 3`, [rev]);

async function ensureAccount(siteId: string, channel: string, external = 'manual-export') {
  const r = await one(pool, `INSERT INTO distribution_accounts(site_id,channel,external_account,enabled,capability) VALUES ($1,$2,$3,false,$4) ON CONFLICT (site_id,channel,external_account) DO UPDATE SET channel=EXCLUDED.channel RETURNING id`,
    [siteId, channel, external, JSON.stringify({ api_send: false, notes: 'draft export only until an authorised supported endpoint is configured' })]);
  return r.id as string;
}
export async function linkedin(ctx: EngineCtx) {
  const acct = (await one(pool, `SELECT id FROM distribution_accounts WHERE site_id=$1 AND channel='linkedin' ORDER BY enabled DESC LIMIT 1`, [ctx.siteId]))?.id ?? await ensureAccount(ctx.siteId, 'linkedin');
  let drafts = 0;
  for (const a of await recentPublished(ctx.siteId)) {
    const cl = await claimsOf(a.revision_id);
    const body = { kind: 'linkedin_article', headline: a.title, text: `${a.summary}\n\n${cl.map((c: any) => `• ${c.text}`).join('\n')}\n\nFull, sourced article: ${canonical(a, 'linkedin')}`, canonical: canonical(a, 'linkedin'),
      note: 'Original summary of our own published article. Every bullet is a verified claim with sources on the canonical page. No engagement bait.' };
    const v = await pool.query(`INSERT INTO distribution_variants(revision_id,account_id,locale,content_hash,body,review_evidence) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (revision_id,account_id,locale) DO NOTHING RETURNING id`,
      [a.revision_id, acct, a.locale, a.content_hash, JSON.stringify(body), JSON.stringify({ derived_from: a.revision_id, qc_review: a.qc_review, claim_refs: cl.map((c: any) => c.id) })]);
    if (v.rowCount) { drafts++; await pool.query(`INSERT INTO distribution_deliveries(variant_id,state,idempotency_key) VALUES ($1,'manual_required',$2) ON CONFLICT DO NOTHING`, [v.rows[0].id, `dlv:${v.rows[0].id}`]);
      await pool.query(`INSERT INTO content_variants(revision_id,content_hash,kind,body,claim_refs) VALUES ($1,$2,'linkedin_article',$3,$4) ON CONFLICT (revision_id,kind) DO NOTHING`, [a.revision_id, a.content_hash, JSON.stringify(body), cl.map((c: any) => c.id)]); }
  }
  return { drafts_created: drafts, delivery: 'manual_required — LinkedIn article/newsletter publishing has no supported endpoint for this account; drafts are exported for the owner to post' };
}
function slideSvg(title: string, line: string, n: number, total: number, key: string) {
  const [a, b] = paletteFor(key); const words = line.split(/\s+/); const rows: string[] = []; let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length > 34) { rows.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); } if (cur) rows.push(cur);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1080" height="1080" fill="url(#g)"/><text x="80" y="140" font-family="DejaVu Sans, sans-serif" font-size="30" fill="#fff" opacity="0.8">${esc(title.slice(0, 60))}</text>${rows.slice(0, 8).map((r, i) => `<text x="80" y="${360 + i * 72}" font-family="DejaVu Sans, sans-serif" font-size="56" font-weight="700" fill="#fff">${esc(r)}</text>`).join('')}<text x="80" y="1000" font-family="DejaVu Sans, sans-serif" font-size="28" fill="#fff" opacity="0.8">${n}/${total}</text></svg>`;
}
export async function repurposing(ctx: EngineCtx) {
  let made = 0;
  for (const a of await recentPublished(ctx.siteId)) {
    if (await one(pool, `SELECT 1 x FROM content_variants WHERE revision_id=$1 AND kind='carousel'`, [a.revision_id])) continue;
    const cl = await claimsOf(a.revision_id); const lines = [a.title, ...cl.map((c: any) => c.text), `Read the full sourced article at ${a.site_name}`];
    const files: string[] = []; mkdirSync(mediaDir, { recursive: true });
    lines.forEach((l, i) => { const svg = slideSvg(a.title, l, i + 1, lines.length, a.industry_id ?? a.category); const f = `slide-${sha256(svg).slice(0, 16)}.png`; writeFileSync(join(mediaDir, f), renderPng(svg, 1080)); files.push(`/media/${f}`); });
    const refs = cl.map((c: any) => c.id);
    await pool.query(`INSERT INTO content_variants(revision_id,content_hash,kind,body,files,claim_refs) VALUES ($1,$2,'carousel',$3,$4,$5) ON CONFLICT DO NOTHING`, [a.revision_id, a.content_hash, JSON.stringify({ slides: lines, alt: lines.map((l) => `Slide: ${l}`) }), files, refs]);
    await pool.query(`INSERT INTO content_variants(revision_id,content_hash,kind,body,claim_refs) VALUES ($1,$2,'summary',$3,$4) ON CONFLICT DO NOTHING`, [a.revision_id, a.content_hash, JSON.stringify({ text: `${a.summary} ${cl.map((c: any) => c.text).join('. ')}.`.slice(0, 700), canonical: canonical(a, 'summary') }), refs]);
    await pool.query(`INSERT INTO content_variants(revision_id,content_hash,kind,body,claim_refs) VALUES ($1,$2,'script',$3,$4) ON CONFLICT DO NOTHING`, [a.revision_id, a.content_hash, JSON.stringify({ seconds: 60, beats: [`Hook: ${a.title}`, ...cl.map((c: any, i: number) => `Point ${i + 1}: ${c.text}`), `Close: full sources at ${a.site_name}`] }), refs]);
    await pool.query(`INSERT INTO content_variants(revision_id,content_hash,kind,body,claim_refs) VALUES ($1,$2,'newsletter_blurb',$3,$4) ON CONFLICT DO NOTHING`, [a.revision_id, a.content_hash, JSON.stringify({ text: `${a.title} — ${a.summary}`, link: canonical(a, 'newsletter') }), refs]);
    made++;
  }
  return { revisions_repurposed: made, rights: 'All variants are original, generated locally from approved text; every point maps to a verified claim (claim_refs).' };
}
// ---------------------------------------------------------------- delivery
export type ChannelSender = (account: any, variant: any) => Promise<{ externalId: string }>;
const senders: Record<string, ChannelSender> = {
  async telegram(account, variant) {
    const tok = await getSecret(account.vault_ref ?? ''); if (!tok) throw Object.assign(new Error('telegram bot token missing in vault'), { blocked: true });
    return withZeroCost('telegram', null, async () => {
      const res = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: account.external_account, text: `${variant.body.headline ?? variant.body.title}\n\n${variant.body.canonical}`, disable_web_page_preview: false }) });
      const j = await res.json().catch(() => ({})) as any; if (!res.ok || !j.ok) throw new Error(`telegram ${res.status}`); return { externalId: String(j.result?.message_id) };
    }, { siteId: account.site_id });
  },
  async email(account, variant) {
    const subs = await all(pool, `SELECT id, email FROM subscribers WHERE site_id=$1 AND status='confirmed'`, [account.site_id]);
    for (const s of subs) await pool.query(`INSERT INTO mail_queue(site_id,to_email,subject,body,kind,subscriber_id,idempotency_key) VALUES ($1,$2,$3,$4,'digest',$5,$6) ON CONFLICT (idempotency_key) DO NOTHING`, [account.site_id, s.email, variant.body.headline, `${variant.body.text}\n\n${variant.body.canonical}`, s.id, `variant:${variant.id}:${s.id}`]);
    return { externalId: `queued:${subs.length}` };                       // consent re-checked again by the mailer at send time
  },
};
export const setSenderForTests = (ch: string, f: ChannelSender) => { senders[ch] = f; };
export async function distribution(ctx: EngineCtx) {
  const accounts = await all(pool, `SELECT * FROM distribution_accounts WHERE site_id=$1`, [ctx.siteId]);
  let queued = 0;
  for (const a of await recentPublished(ctx.siteId)) for (const acct of accounts.filter((x: any) => x.channel !== 'linkedin')) {
    const cl = await claimsOf(a.revision_id);
    const body = { headline: a.title, text: a.summary, canonical: canonical(a, acct.channel), points: cl.map((c: any) => c.text) };
    const v = await pool.query(`INSERT INTO distribution_variants(revision_id,account_id,locale,content_hash,body,review_evidence) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (revision_id,account_id,locale) DO NOTHING RETURNING id`,
      [a.revision_id, acct.id, a.locale, a.content_hash, JSON.stringify(body), JSON.stringify({ derived_from: a.revision_id, qc_review: a.qc_review })]);
    if (v.rowCount) { const st = acct.enabled && acct.capability?.api_send && SUPPORTED_API[acct.channel] ? 'queued' : 'manual_required';
      await pool.query(`INSERT INTO distribution_deliveries(variant_id,state,idempotency_key) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [v.rows[0].id, st, `dlv:${v.rows[0].id}`]); if (st === 'queued') queued++; }
  }
  // send queued deliveries; every send re-checks publication state, revision hash, account authorisation and capability
  const due = await all(pool, `UPDATE distribution_deliveries d SET state='sending', updated_at=now() FROM distribution_variants v, distribution_accounts ac
    WHERE d.variant_id=v.id AND v.account_id=ac.id AND ac.site_id=$1 AND d.state IN ('queued','retry') RETURNING ac.*, ac.id account_id, d.id delivery_id, d.attempts, d.external_id, v.id variant_id, v.body, v.revision_id, v.content_hash`, [ctx.siteId]);
  let sent = 0, blocked = 0, retry = 0;
  for (const d of due) {
    const set = (state: string, extra: { ext?: string; err?: string; attempts?: number } = {}) => pool.query(`UPDATE distribution_deliveries SET state=$2, external_id=coalesce($3, external_id), last_error=$4, attempts=coalesce($5, attempts), updated_at=now() WHERE id=$1`, [d.delivery_id, state, extra.ext ?? null, extra.err ?? null, extra.attempts ?? null]);
    const live = await one(pool, `SELECT 1 x FROM articles a JOIN revisions r ON r.id=a.published_revision_id WHERE r.id=$1 AND r.content_hash=$2 AND a.state <> 'archived'`, [d.revision_id, d.content_hash]);
    if (!live) { await set('blocked', { err: 'article withdrawn or revised after the variant was approved' }); blocked++; continue; }
    if (!d.enabled || !d.capability?.api_send || !SUPPORTED_API[d.channel]) { await set('manual_required', { err: 'account disabled or channel has no supported send endpoint' }); continue; }
    if (d.external_id) { await set('sent'); sent++; continue; }                         // a prior attempt already has a receipt: reconcile, never resend
    try { const r = await senders[d.channel]({ ...d, id: d.account_id }, { id: d.variant_id, body: d.body }); await set('sent', { ext: r.externalId }); sent++; await audit(pool, 'B08', 'distribution.sent', { channel: d.channel, variant: d.variant_id }, ctx.siteId); }
    catch (e) {
      const attempts = d.attempts + 1, ambiguous = /timeout|aborted|ECONNRESET/i.test((e as Error).message);
      if ((e as any).blocked) await set('blocked', { err: (e as Error).message });
      else if (ambiguous) await set('manual_required', { err: `ambiguous send (${(e as Error).message}); check the channel before any resend`, attempts });   // never risk a duplicate post
      else if (attempts >= 3) await set('blocked', { err: (e as Error).message.slice(0, 200), attempts });
      else { await set('retry', { err: (e as Error).message.slice(0, 200), attempts }); retry++; }
    }
  }
  const manual = (await one(pool, `SELECT count(*)::int n FROM distribution_deliveries d JOIN distribution_variants v ON v.id=d.variant_id JOIN distribution_accounts a ON a.id=v.account_id WHERE a.site_id=$1 AND d.state='manual_required'`, [ctx.siteId])).n;
  return { accounts: accounts.length, newly_queued: queued, sent, retry, blocked, manual_drafts_waiting: manual };
}
/** Correction/withdrawal: queued deliveries for the article stop immediately; sent ones are listed for manual follow-up. */
export async function withdrawDistribution(articleId: string, actor: string) {
  const r = await pool.query(`UPDATE distribution_deliveries d SET state='blocked', last_error='withdrawn by owner', updated_at=now() FROM distribution_variants v JOIN revisions r ON r.id=v.revision_id WHERE d.variant_id=v.id AND r.article_id=$1 AND d.state IN ('draft','reviewed','queued','retry','manual_required') RETURNING d.id`, [articleId]);
  const sent = await all(pool, `SELECT a.channel, d.external_id FROM distribution_deliveries d JOIN distribution_variants v ON v.id=d.variant_id JOIN distribution_accounts a ON a.id=v.account_id JOIN revisions r ON r.id=v.revision_id WHERE r.article_id=$1 AND d.state='sent'`, [articleId]);
  await audit(pool, actor, 'distribution.withdrawn', { articleId, stopped: r.rowCount, manual_followup: sent.length });
  return { stopped: r.rowCount, manualFollowUp: sent };
}
