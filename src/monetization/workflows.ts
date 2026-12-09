// Internal management workflows for every monetization family. External integrations stay disabled until the activation gate passes.
import { pool, one, all, tx, gateCode } from '../db.ts';
import { audit } from '../core/audit.ts';
import { sha256, token } from '../lib/crypto.ts';
import { safeFetch, type FetchOpts } from '../lib/ssrf.ts';
import { withZeroCost } from '../core/costguard.ts';
import { authorizedFetch, registerSource } from '../agents/fetcher.ts';
import { WEB_PROVIDER } from '../agents/research.ts';
import { MonetizationError, isOwner } from './service.ts';

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => { try { return await fn(); } catch (e) { const c = gateCode(e); if (c) throw new MonetizationError(c); throw e; } };
const needOwner = (a: string) => { if (!isOwner(a)) throw new MonetizationError('ACT:owner_approval_missing'); };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// ------------------------------------------------ CRM + contracts (M04, M08, M15-M18, M25)
export const addOrg = (o: { name: string; kind?: string; website?: string; contactName?: string; contactEmail?: string }) =>
  one(pool, 'INSERT INTO crm_orgs(name,kind,website,contact_name,contact_email) VALUES ($1,$2,$3,$4,$5) RETURNING *', [o.name, o.kind ?? 'advertiser', o.website ?? null, o.contactName ?? null, o.contactEmail ?? null]);
export async function submitInquiry(siteId: string, i: { name: string; email: string; company?: string; message: string; interest?: string }, source: 'public_form' | 'manual' = 'public_form') {
  if (!EMAIL.test(i.email) || !i.name.trim() || i.message.trim().length < 10) throw new Error('invalid inquiry');
  const spam = /(https?:\/\/\S+.*){3,}|viagra|casino|crypto giveaway/i.test(i.message);
  return one(pool, `INSERT INTO crm_inquiries(site_id,name,email,company,message,interest,source,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,status`, [siteId, i.name.slice(0, 120), i.email.toLowerCase(), i.company?.slice(0, 120) ?? null, i.message.slice(0, 4000), (i.interest ?? 'general').slice(0, 40), source, spam ? 'spam' : 'new']);
}
export const setInquiryStatus = (id: string, status: string, notes: string, actor: string) => audit(pool, actor, 'crm.inquiry', { id, status }).then(() => pool.query('UPDATE crm_inquiries SET status=$2, notes=$3 WHERE id=$1', [id, status, notes]));
export async function createContract(siteId: string, c: { methodId: string; orgId?: string; title: string; termsVersion: string; documentRef: string; valueInr?: string }, actor: string) {
  return one(pool, 'INSERT INTO contracts(site_id,method_id,org_id,title,terms_version,document_ref,value_inr) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [siteId, c.methodId, c.orgId ?? null, c.title, c.termsVersion, c.documentRef, c.valueInr ?? null]).then(async (r) => { await audit(pool, actor, 'contract.created', { id: r.id, method: c.methodId }, siteId); return r.id as string; });
}
/** Only the owner records that an agreement has actually been signed (we never sign or send contracts automatically). */
export async function recordContractSigned(contractId: string, owner: string, signedAt = new Date()) {
  needOwner(owner); await pool.query('UPDATE contracts SET signed_at=$2, approved_by=$3 WHERE id=$1', [contractId, signedAt, owner]); await audit(pool, owner, 'contract.signed', { id: contractId });
}

// ------------------------------------------------ ads (M01-M07)
export async function createPlacement(siteId: string, p: { methodId: string; slotKey: string; format: string; position: string; network: string; reservedHeightPx: number; creativeId?: string }, actor: string) {
  return wrap(async () => (await one(pool, `INSERT INTO ad_placements(site_id,method_id,slot_key,format,position,network,reserved_height_px,creative_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [siteId, p.methodId, p.slotKey, p.format, p.position, p.network, p.reservedHeightPx, p.creativeId ?? null])).id as string);
}
export async function setPlacementEnabled(placementId: string, enabled: boolean, actor: string) {
  if (enabled) needOwner(actor);
  await wrap(() => pool.query('UPDATE ad_placements SET enabled=$2 WHERE id=$1', [placementId, enabled])); await audit(pool, actor, 'ad.placement', { placementId, enabled });
}
export async function approveCreative(siteId: string, c: { orgId?: string; name: string; imageUri: string; clickUrl: string; altText: string; labelText?: string }, owner: string) {
  needOwner(owner); if (!/^https:\/\//.test(c.clickUrl)) throw new Error('click url must be https');
  return (await one(pool, `INSERT INTO ad_creatives(site_id,org_id,name,image_uri,click_url,alt_text,label_text,approved_by,approved_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()) RETURNING id`, [siteId, c.orgId ?? null, c.name, c.imageUri, c.clickUrl, c.altText, c.labelText ?? 'Advertisement', owner])).id as string;
}

// ------------------------------------------------ affiliate (M09-M14) + link health
export async function createProgram(siteId: string, p: { methodId: string; name: string; network?: string; termsUrl?: string; commissionNote?: string }, actor: string) {
  return (await one(pool, 'INSERT INTO affiliate_programs(site_id,method_id,name,network,terms_url,commission_note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [siteId, p.methodId, p.name, p.network ?? null, p.termsUrl ?? null, p.commissionNote ?? null])).id as string;
}
export async function approveProgram(programId: string, owner: string) { needOwner(owner); await pool.query('UPDATE affiliate_programs SET approved=true, approved_by=$2 WHERE id=$1', [programId, owner]); await audit(pool, owner, 'affiliate.program_approved', { programId }); }
export async function addLink(programId: string, l: { label: string; url: string; articleId?: string }) {
  return wrap(async () => (await one(pool, 'INSERT INTO affiliate_links(program_id,article_id,label,url) VALUES ($1,$2,$3,$4) RETURNING id', [programId, l.articleId ?? null, l.label, l.url])).id as string);
}
export async function setLinkActive(linkId: string, active: boolean, actor: string) { await wrap(() => pool.query('UPDATE affiliate_links SET active=$2 WHERE id=$1', [linkId, active])); await audit(pool, actor, 'affiliate.link_active', { linkId, active }); }
/** B11 link health audit: bounded, SSRF-safe, zero-cost guarded. A broken link is deactivated immediately. */
export async function checkLinks(siteId: string | null, opts: FetchOpts = {}, actor = 'B11') {
  const links = await all(pool, `SELECT l.id, l.url FROM affiliate_links l JOIN affiliate_programs p ON p.id=l.program_id WHERE ($1::uuid IS NULL OR p.site_id=$1) ORDER BY l.last_checked_at NULLS FIRST LIMIT 50`, [siteId]);
  const out = { ok: 0, broken: 0, errors: 0 };
  for (const l of links) {
    let status = 0, ok = false, detail = '';
    try { const r = await withZeroCost(WEB_PROVIDER, null, () => safeFetch(l.url, { ...opts, maxBytes: 50_000 })); status = r.status; ok = r.status >= 200 && r.status < 400; } catch (e) { detail = String((e as Error).message).slice(0, 150); }
    await pool.query('INSERT INTO affiliate_link_checks(link_id,http_status,ok,detail) VALUES ($1,$2,$3,$4)', [l.id, status || null, ok, detail]);
    await pool.query(`UPDATE affiliate_links SET status=$2, http_status=$3, last_checked_at=now(), active=CASE WHEN $2='ok' THEN active ELSE false END WHERE id=$1`, [l.id, ok ? 'ok' : 'broken', status || null]);
    if (ok) out.ok++; else out.broken++;
  }
  await audit(pool, actor, 'affiliate.link_audit', out, siteId);
  return out;
}
/** Disclosure text shown beside any affiliate content (proximate disclosure). */
export const AFFILIATE_DISCLOSURE = 'Disclosure: this page contains affiliate links. If you buy through them we may earn a commission at no extra cost to you. It does not influence our editorial verdicts.';

// ------------------------------------------------ B2B leads (M19)
export async function captureLead(siteId: string, l: { name: string; email: string; company?: string; need: string; consent: boolean; consentText: string; consentVersion: string }) {
  if (!l.consent) throw new MonetizationError('LEAD:consent_required'); if (!EMAIL.test(l.email)) throw new Error('invalid email');
  return (await one(pool, 'INSERT INTO b2b_leads(site_id,name,email,company,need,consent_given,consent_text,consent_version) VALUES ($1,$2,$3,$4,$5,true,$6,$7) RETURNING id', [siteId, l.name, l.email.toLowerCase(), l.company ?? null, l.need, l.consentText, l.consentVersion])).id as string;
}
export async function shareLead(leadId: string, recipientOrgId: string, owner: string) {
  needOwner(owner);
  await wrap(() => pool.query(`UPDATE b2b_leads SET status='shared', recipient_org_id=$2, recipient_approved_by=$3 WHERE id=$1`, [leadId, recipientOrgId, owner])); await audit(pool, owner, 'lead.shared', { leadId, recipientOrgId });
}
export async function eraseLead(leadId: string, actor: string) { await pool.query(`UPDATE b2b_leads SET name='[erased]', email=concat('erased-',id,'@invalid'), company=NULL, need='[erased]', status='erased' WHERE id=$1`, [leadId]); await audit(pool, actor, 'lead.erased', { leadId }); }

// ------------------------------------------------ sponsorship (M15-M18)
export async function createOrder(siteId: string, o: { methodId: string; contractId?: string; orgId?: string; articleId?: string; labelText?: string }, actor: string) {
  return (await one(pool, `INSERT INTO sponsorship_orders(site_id,method_id,contract_id,org_id,article_id,label_text) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [siteId, o.methodId, o.contractId ?? null, o.orgId ?? null, o.articleId ?? null, o.labelText ?? ''])).id as string;
}
export async function advanceOrder(orderId: string, status: string, actor: string, patch: { independentVerdictAttested?: boolean; issuerVerifiedBy?: string; issuerEvidence?: unknown; articleId?: string; labelText?: string } = {}) {
  await wrap(() => pool.query(`UPDATE sponsorship_orders SET status=$2, independent_verdict_attested=coalesce($3, independent_verdict_attested), issuer_verified_by=coalesce($4,issuer_verified_by), issuer_evidence=coalesce($5,issuer_evidence), article_id=coalesce($6,article_id), label_text=coalesce($7,label_text) WHERE id=$1`,
    [orderId, status, patch.independentVerdictAttested ?? null, patch.issuerVerifiedBy ?? null, patch.issuerEvidence ? JSON.stringify(patch.issuerEvidence) : null, patch.articleId ?? null, patch.labelText ?? null]));
  await audit(pool, actor, 'sponsorship.advance', { orderId, status });
}

// ------------------------------------------------ newsletter (M08): double opt-in, unsubscribe, manual export (no bulk sending)
export async function subscribe(siteId: string, email: string, locale: string, consentText: string) {
  if (!EMAIL.test(email)) throw new Error('invalid email');
  const confirm = token(20), unsub = token(20);
  const r = await pool.query(`INSERT INTO subscribers(site_id,email,locale,confirm_token_hash,unsub_token_hash,consent_text) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (site_id,email) DO UPDATE SET confirm_token_hash=EXCLUDED.confirm_token_hash, unsub_token_hash=EXCLUDED.unsub_token_hash, status=CASE WHEN subscribers.status='confirmed' THEN 'confirmed' ELSE 'pending' END RETURNING status`,
    [siteId, email.toLowerCase(), locale, sha256(confirm), sha256(unsub), consentText]);
  return { status: r.rows[0].status as string, confirmToken: confirm, unsubToken: unsub };       // token is delivered to the subscriber by the mail adapter
}
export async function confirmSubscription(tok: string) { const r = await pool.query(`UPDATE subscribers SET status='confirmed', confirmed_at=now() WHERE confirm_token_hash=$1 AND status='pending'`, [sha256(tok)]); return r.rowCount === 1; }
export async function unsubscribe(tok: string) { const r = await pool.query(`UPDATE subscribers SET status='unsubscribed', unsubscribed_at=now() WHERE unsub_token_hash=$1 AND status<>'unsubscribed'`, [sha256(tok)]); return r.rowCount === 1; }
export async function exportSubscribers(siteId: string) { return all(pool, `SELECT email, locale, confirmed_at FROM subscribers WHERE site_id=$1 AND status='confirmed' ORDER BY confirmed_at`, [siteId]); }
export async function draftIssue(siteId: string, subject: string, body: string, sponsorOrderId?: string) { return (await one(pool, 'INSERT INTO newsletter_issues(site_id,subject,body,sponsor_order_id) VALUES ($1,$2,$3,$4) RETURNING id', [siteId, subject, body, sponsorOrderId ?? null])).id as string; }
export async function approveIssue(issueId: string, owner: string) {
  needOwner(owner);
  const i = await one(pool, 'SELECT * FROM newsletter_issues WHERE id=$1', [issueId]);
  if (i.sponsor_order_id) { const o = await one(pool, 'SELECT status FROM sponsorship_orders WHERE id=$1', [i.sponsor_order_id]); if (!o || !['agreed', 'in_production', 'in_review', 'delivered'].includes(o.status)) throw new Error('sponsor order not agreed'); if (!/sponsor|advert/i.test(i.body)) throw new Error('sponsored issue must carry a visible sponsor label'); }
  await pool.query(`UPDATE newsletter_issues SET status='approved', approved_by=$2 WHERE id=$1`, [issueId, owner]); await audit(pool, owner, 'newsletter.approved', { issueId });
}

// ------------------------------------------------ paid jobs (M20): verification is a real check, never a checkbox
export async function submitJob(siteId: string, j: { employerName: string; employerDomain: string; contactEmail: string; title: string; location: string; applyUrl: string; description: string; applicantFee?: boolean }) {
  if (j.applicantFee) throw new Error('listings that charge applicants are not accepted');
  if (/(registration fee|security deposit|pay (a )?fee to apply|training fee|send money|processing fee)/i.test(j.description)) throw new Error('listing appears to charge applicants; rejected');
  return (await one(pool, 'INSERT INTO job_submissions(site_id,employer_name,employer_domain,contact_email,title,location,apply_url,description) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [siteId, j.employerName, j.employerDomain.toLowerCase(), j.contactEmail, j.title, j.location, j.applyUrl, j.description])).id as string;
}
export async function verifyJob(jobId: string, actor: string, opts: FetchOpts = {}) {
  const j = await one(pool, 'SELECT * FROM job_submissions WHERE id=$1', [jobId]);
  const u = new URL(j.apply_url), dom = j.employer_domain.replace(/^www\./, '');
  const domainMatch = u.hostname === dom || u.hostname.endsWith('.' + dom);
  let confirmed = false, detail = '';
  if (domainMatch && actor.startsWith('owner:')) await registerSource(pool, { domain: dom, label: `${j.employer_name} (employer)`, kind: 'employer', termsUrl: `https://${dom}/robots.txt`, approvedBy: actor, minIntervalSec: 30, notes: 'single-page job verification authorised by owner' }).catch(() => {});
  if (domainMatch) { try { const r = await authorizedFetch(j.apply_url, { siteId: j.site_id, fetchOpts: opts, maxAgeSec: 3600 }); const toks = j.title.toLowerCase().split(/\s+/).filter((t: string) => t.length > 3); const hay = r.text.toLowerCase(); confirmed = r.status === 200 && toks.length > 0 && toks.filter((t: string) => hay.includes(t)).length / toks.length >= 0.6; detail = `http ${r.status}`; } catch (e) { detail = String((e as Error).message).slice(0, 100); } }
  const noFee = !/(registration fee|security deposit|processing fee|pay to apply)/i.test(j.description);
  const verification = { employer_domain_checked: true, apply_url_matches_domain: domainMatch, no_applicant_fee: noFee, listing_confirmed_at_source: confirmed, detail, checked_at: new Date().toISOString() };
  const pass = domainMatch && noFee && confirmed;
  await pool.query(`UPDATE job_submissions SET verification=$2, status=$3, verified_by=$4 WHERE id=$1`, [jobId, JSON.stringify(verification), pass ? 'verified' : 'rejected', pass ? actor : null]);
  await audit(pool, actor, 'job.verify', { jobId, pass, ...verification }, j.site_id);
  return { pass, verification };
}

// ------------------------------------------------ membership (M21): sandbox/manual only, no card data
export async function createPlan(siteId: string, p: { name: string; priceInr: string; interval: 'month' | 'year'; entitlements: string[]; cancellationTerms: string }) { return (await one(pool, 'INSERT INTO membership_plans(site_id,name,price_inr,interval,entitlements,cancellation_terms) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [siteId, p.name, p.priceInr, p.interval, p.entitlements, p.cancellationTerms])).id as string; }
export async function setPlanActive(planId: string, active: boolean, owner: string) {
  needOwner(owner);
  const p = await one(pool, 'SELECT site_id FROM membership_plans WHERE id=$1', [planId]);
  const st = await one(pool, `SELECT state FROM monetization_activation WHERE site_id=$1 AND method_id='M21'`, [p.site_id]);
  if (active && st?.state !== 'active') throw new MonetizationError('ACT:method_not_active');
  await pool.query('UPDATE membership_plans SET active=$2 WHERE id=$1', [planId, active]); await audit(pool, owner, 'membership.plan_active', { planId, active });
}
export async function startMembership(planId: string, email: string, mode: 'sandbox' | 'manual', ref?: string) {
  const p = await one(pool, 'SELECT * FROM membership_plans WHERE id=$1 AND active', [planId]); if (!p) throw new Error('plan not available');
  return (await one(pool, `INSERT INTO members(site_id,plan_id,email,payment_mode,payment_ref,status,started_at) VALUES ($1,$2,$3,$4,$5,'active',now()) RETURNING id`, [p.site_id, planId, email.toLowerCase(), mode, ref ?? null])).id as string;
}
export const cancelMembership = (id: string) => pool.query(`UPDATE members SET status='cancelled', cancelled_at=now() WHERE id=$1 AND status='active'`, [id]);
export async function hasEntitlement(email: string, siteId: string, feature: string) { return !!(await one(pool, `SELECT 1 FROM members m JOIN membership_plans p ON p.id=m.plan_id WHERE m.site_id=$1 AND m.email=$2 AND m.status='active' AND $3 = ANY(p.entitlements)`, [siteId, email.toLowerCase(), feature])); }

// ------------------------------------------------ products / reports / courses (M22-M24)
export async function createProduct(siteId: string, p: { methodId: string; slug: string; title: string; description: string; priceInr: string; licenseTerms?: string; refundTerms?: string; originality?: Record<string, unknown>; learningClaims?: string[]; previewText?: string; fileBytes?: Buffer }) {
  return (await one(pool, `INSERT INTO products(site_id,method_id,slug,title,description,price_inr,license_terms,refund_terms,originality_evidence,learning_claims,preview_text,file_sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [siteId, p.methodId, p.slug, p.title, p.description, p.priceInr, p.licenseTerms ?? '', p.refundTerms ?? '', JSON.stringify(p.originality ?? {}), JSON.stringify(p.learningClaims ?? []), p.previewText ?? null, p.fileBytes ? sha256(p.fileBytes.toString('latin1')) : null])).id as string;
}
export async function setProductStatus(productId: string, status: string, owner: string) {
  needOwner(owner);
  await wrap(() => pool.query(`UPDATE products SET status=$2, approved_by=CASE WHEN $2 IN ('approved','published') THEN $3 ELSE approved_by END WHERE id=$1`, [productId, status, owner])); await audit(pool, owner, 'product.status', { productId, status });
}
export async function placeOrder(productId: string, email: string, mode: 'sandbox' | 'manual') {
  const p = await one(pool, `SELECT * FROM products WHERE id=$1 AND status='published'`, [productId]); if (!p) throw new Error('product not available');
  return (await one(pool, `INSERT INTO orders(site_id,product_id,buyer_email,amount_inr,payment_mode) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [p.site_id, productId, email.toLowerCase(), p.price_inr, mode])).id as string;
}
export async function markOrderPaid(orderId: string, owner: string, ref: string) { needOwner(owner); await pool.query(`UPDATE orders SET status='paid', payment_ref=$2 WHERE id=$1 AND status='pending'`, [orderId, ref]); await audit(pool, owner, 'order.paid', { orderId, ref }); }
export async function fulfillOrder(orderId: string) {
  const o = await one(pool, 'SELECT * FROM orders WHERE id=$1', [orderId]); if (!o || o.status !== 'paid') throw new Error('order not paid');
  const t = token(24);
  await pool.query(`UPDATE orders SET status='fulfilled', fulfilled_at=now(), download_token_hash=$2, token_expires_at=now() + interval '7 days' WHERE id=$1`, [orderId, sha256(t)]);
  return { downloadToken: t };
}
export async function redeemDownload(t: string) {
  const r = await pool.query(`UPDATE orders SET downloads=downloads+1 WHERE download_token_hash=$1 AND status='fulfilled' AND token_expires_at > now() AND downloads < 5 RETURNING product_id`, [sha256(t)]);
  return r.rows[0]?.product_id as string | undefined;
}
export async function refundOrder(orderId: string, owner: string) { needOwner(owner); await pool.query(`UPDATE orders SET status='refunded', download_token_hash=NULL WHERE id=$1 AND status IN ('paid','fulfilled')`, [orderId]); await audit(pool, owner, 'order.refunded', { orderId }); }

// ------------------------------------------------ licensing (M25)
export async function addRights(siteId: string, r: { articleId?: string; assetId?: string; rightsHolder: string; origin: string; proofRef: string; canSublicense?: boolean }) { return (await one(pool, 'INSERT INTO rights_ledger(site_id,article_id,asset_id,rights_holder,origin,proof_ref,can_sublicense) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [siteId, r.articleId ?? null, r.assetId ?? null, r.rightsHolder, r.origin, r.proofRef, !!r.canSublicense])).id as string; }
export async function createGrant(siteId: string, g: { rightsId: string; licenseeOrgId: string; contractId?: string; scope: string; startsOn: string; endsOn?: string }) { return (await one(pool, 'INSERT INTO license_grants(site_id,rights_id,licensee_org_id,contract_id,scope,starts_on,ends_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [siteId, g.rightsId, g.licenseeOrgId, g.contractId ?? null, g.scope, g.startsOn, g.endsOn ?? null])).id as string; }
export async function activateGrant(grantId: string, owner: string) { needOwner(owner); await wrap(() => pool.query(`UPDATE license_grants SET status='active' WHERE id=$1`, [grantId])); await audit(pool, owner, 'license.activated', { grantId }); }

// ------------------------------------------------ media kit from ACTUAL data only
export async function mediaKit(siteId: string) {
  const site = await one(pool, 'SELECT name, domain, enabled_locales FROM sites WHERE id=$1', [siteId]);
  const pv = await one(pool, `SELECT sum(pageviews) pv, min(day)::text first_day, max(day)::text last_day FROM daily_metrics WHERE site_id=$1 AND source='first_party' AND NOT is_demo AND pageviews IS NOT NULL AND day > current_date - 30`, [siteId]);
  const cats = await all(pool, `SELECT category, count(*)::int n FROM public_articles WHERE site_id=$1 AND NOT demo GROUP BY 1 ORDER BY 2 DESC`, [siteId]);
  const loc = await all(pool, `SELECT locale, sum(pageviews)::bigint pv FROM daily_metrics WHERE site_id=$1 AND source='first_party' AND NOT is_demo AND day > current_date - 30 GROUP BY 1`, [siteId]);
  const slots = await all(pool, `SELECT slot_key, format, position, reserved_height_px FROM ad_placements WHERE site_id=$1`, [siteId]);
  const subs = await one(pool, `SELECT count(*) FILTER (WHERE status='confirmed')::int n FROM subscribers WHERE site_id=$1`, [siteId]);
  return { site, traffic_30d: pv.pv === null ? { available: false, note: 'no first-party analytics collected yet' } : { available: true, pageviews: Number(pv.pv), from: pv.first_day, to: pv.last_day, source: 'first-party, bot-filtered' },
    categories: cats, locale_mix: loc, newsletter_confirmed_subscribers: subs.n, audience_demographics: { available: false, note: 'not collected (privacy-preserving analytics)' }, inventory: slots, generated_at: new Date().toISOString(), disclaimer: 'All figures are measured values; none are projections.' };
}
export async function methodWorkflowSummary(siteId: string) {
  return all(pool, `SELECT m.id, m.name, m.family, m.owner_agent, a.state,
    CASE m.family
      WHEN 'ad' THEN (SELECT count(*) FROM ad_placements p WHERE p.site_id=$1 AND p.method_id=m.id)
      WHEN 'affiliate' THEN (SELECT count(*) FROM affiliate_programs p WHERE p.site_id=$1 AND p.method_id=m.id)
      WHEN 'sponsorship' THEN (SELECT count(*) FROM sponsorship_orders o WHERE o.site_id=$1 AND o.method_id=m.id)
      WHEN 'product' THEN (SELECT count(*) FROM products p WHERE p.site_id=$1 AND p.method_id=m.id)
      WHEN 'b2b_lead' THEN (SELECT count(*) FROM b2b_leads l WHERE l.site_id=$1)
      WHEN 'jobs' THEN (SELECT count(*) FROM job_submissions j WHERE j.site_id=$1)
      WHEN 'membership' THEN (SELECT count(*) FROM membership_plans p WHERE p.site_id=$1)
      WHEN 'newsletter' THEN (SELECT count(*) FROM newsletter_issues n WHERE n.site_id=$1)
      WHEN 'licensing' THEN (SELECT count(*) FROM license_grants g WHERE g.site_id=$1) END::int AS items,
    (SELECT coalesce(sum(net_inr),0) FROM revenue_entries r WHERE r.site_id=$1 AND r.method_id=m.id AND NOT r.is_demo AND r.status<>'void') AS net_inr
    FROM monetization_methods m JOIN monetization_activation a ON a.method_id=m.id AND a.site_id=$1 ORDER BY m.id`, [siteId]);
}
void tx;
