// jobs (B04): verified job intelligence from EMPLOYER-OWNED career pages / authorised feeds (JobPosting structured data).
// A record is verified only when employer, requisition, location, dates and a direct https apply URL on the employer's domain
// check out. Salary is used only when the source states it. Listings still need the OWNER'S publish; closed/stale ones disappear.
import { pool, one, all } from '../db.ts';
import { authorizedFetch } from '../agents/fetcher.ts';
import { sha256 } from '../lib/crypto.ts';
import { audit } from '../core/audit.ts';
import type { EngineCtx } from './index.ts';

const FEE = /(registration fee|security deposit|processing fee|pay to apply|training fee|joining fee|refundable deposit|kit charges?)/i;
const DISCRIM = /\b(only (male|female|boys|girls)|caste|religion:|fair (skin|complexion)|below \d+ years only)\b/i;
const host = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const onDomain = (u: string, d: string) => { const h = host(u); return !!h && (h === d || h.endsWith('.' + d)); };
export function extractJobPostings(text: string): any[] {
  const out: any[] = []; const push = (x: any) => { if (!x) return; if (Array.isArray(x)) x.forEach(push); else if (x['@graph']) push(x['@graph']); else if (String(x['@type']).toLowerCase() === 'jobposting') out.push(x); };
  const t = text.trim();
  if (t.startsWith('[') || t.startsWith('{')) { try { push(JSON.parse(t)); } catch { /* not json */ } }
  for (const m of text.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) { try { push(JSON.parse(m[1])); } catch { /* skip malformed */ } }
  return out;
}
export function verifyPosting(p: any, employerDomain: string, now = new Date()) {
  const reasons: string[] = []; const title = String(p.title ?? '').trim(); const org = p.hiringOrganization ?? {};
  const employer = String(org.name ?? '').trim(); const orgDomain = host(org.sameAs ?? org.url ?? '') || employerDomain;
  const apply = String(p.url ?? p.applicationContact?.url ?? '').trim();
  const posted = p.datePosted ? new Date(p.datePosted) : null, closes = p.validThrough ? new Date(p.validThrough) : null;
  const remote = String(p.jobLocationType ?? '').toUpperCase() === 'TELECOMMUTE';
  const loc = p.jobLocation?.address ?? (Array.isArray(p.jobLocation) ? p.jobLocation[0]?.address : null);
  const location = remote ? (p.applicantLocationRequirements?.name ? `${p.applicantLocationRequirements.name} — remote` : 'Remote') : [loc?.addressLocality, loc?.addressRegion, loc?.addressCountry].filter(Boolean).join(', ');
  const desc = String(p.description ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) reasons.push('missing_title'); if (!employer) reasons.push('missing_employer');
  if (orgDomain !== employerDomain && !orgDomain.endsWith('.' + employerDomain)) reasons.push('employer_domain_mismatch');
  if (!/^https:\/\//.test(apply) || !onDomain(apply, employerDomain)) reasons.push('apply_url_not_on_employer_domain');
  if (!posted || isNaN(+posted)) reasons.push('missing_date_posted'); else if (now.getTime() - posted.getTime() > 60 * 864e5) reasons.push('posting_older_than_60_days');
  if (closes && closes < now) reasons.push('closed');
  if (!remote && !location) reasons.push('missing_location');
  if (!remote && /work from home|remote|wfh/i.test(title)) reasons.push('misleading_remote_claim');
  if (FEE.test(desc) || FEE.test(title)) reasons.push('applicant_fee'); if (DISCRIM.test(desc)) reasons.push('discriminatory_content');
  if (desc.length < 80) reasons.push('description_too_thin');
  const salary = p.baseSalary?.value ? (() => { const v = p.baseSalary.value; const cur = p.baseSalary.currency ?? ''; const unit = String(v.unitText ?? '').toLowerCase(); return v.minValue && v.maxValue ? `${cur} ${v.minValue}–${v.maxValue}${unit ? ' / ' + unit : ''}` : v.value ? `${cur} ${v.value}${unit ? ' / ' + unit : ''}` : null; })() : null;
  const requisition = String(p.identifier?.value ?? p.identifier ?? '').trim() || sha256(apply.replace(/[?#].*$/, '').toLowerCase()).slice(0, 24);
  return { ok: reasons.length === 0, reasons, record: { title, employer, apply, posted, closes, remote, location: location || 'Remote', description: desc.slice(0, 4000), salary, requisition, employmentType: Array.isArray(p.employmentType) ? p.employmentType[0] : (p.employmentType ?? 'FULL_TIME') } };
}
export async function jobsEngine(ctx: EngineCtx) {
  const feeds = await all(pool, `SELECT url FROM site_feeds WHERE site_id=$1 AND purpose='jobs' AND enabled`, [ctx.siteId]);
  const site = await one(pool, 'SELECT site_kind FROM sites WHERE id=$1', [ctx.siteId]);
  if (site.site_kind !== 'jobs') return { blocked: true, reason: 'jobs engine runs only for jobs sites' };
  if (!feeds.length) return { blocked: true, reason: 'no authorised employer career pages/feeds (Setup → Sources → jobs)' };
  const now = ctx.now ?? new Date(); let verified = 0, blocked = 0, expired = 0, hidden = 0; const blockedReasons: Record<string, number> = {}; const errors: string[] = [];
  for (const f of feeds) {
    const employerDomain = host(f.url); let page;
    try { page = await authorizedFetch(f.url, { siteId: ctx.siteId, fetchOpts: ctx.fetchOpts as any, maxAgeSec: 6 * 3600 }); }
    catch (e) {   // cannot re-verify: anything from this source unverified for 48h is hidden
      errors.push(`${f.url}: ${(e as Error).message.slice(0, 80)}`);
      const st = await pool.query(`UPDATE job_records SET state='expired' WHERE site_id=$1 AND source_url=$2 AND state='verified' AND checked_at < $3::timestamptz - interval '48 hours' RETURNING submission_id`, [ctx.siteId, f.url, now]);
      for (const r of st.rows) if (r.submission_id) { await pool.query(`UPDATE job_submissions SET valid_through=current_date - 1 WHERE id=$1 AND status='published'`, [r.submission_id]); hidden++; }
      continue;
    }
    const seen = new Set<string>();
    for (const p of extractJobPostings(page.text)) {
      const v = verifyPosting(p, employerDomain, now); const r = v.record; seen.add(r.requisition);
      if (!v.ok) { blocked++; for (const x of v.reasons) blockedReasons[x] = (blockedReasons[x] ?? 0) + 1;
        await pool.query(`INSERT INTO job_records(site_id,employer,employer_domain,requisition_key,apply_url,source_url,source_sha256,checked_at,state,blocked_reason,details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'blocked',$9,$10)
          ON CONFLICT (site_id,employer_domain,requisition_key) DO UPDATE SET checked_at=$8, state=CASE WHEN job_records.state='verified' AND $9 LIKE '%closed%' THEN 'expired' ELSE 'blocked' END, blocked_reason=$9, source_sha256=$7`,
          [ctx.siteId, r.employer || '(unknown)', employerDomain, r.requisition, /^https:\/\//.test(r.apply) ? r.apply : `https://${employerDomain}/`, f.url, page.contentSha256, now, v.reasons.join(','), JSON.stringify({ title: r.title })]);
        continue; }
      const details = { title: r.title, location: r.location, remote: r.remote, employment_type: r.employmentType, posted: r.posted, closing: r.closes, salary: r.salary };
      const rec = await one(pool, `INSERT INTO job_records(site_id,employer,employer_domain,requisition_key,apply_url,source_url,source_sha256,checked_at,expires_at,state,details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'verified',$10)
        ON CONFLICT (site_id,employer_domain,requisition_key) DO UPDATE SET checked_at=$8, expires_at=$9, state='verified', blocked_reason=NULL, details=$10, source_sha256=$7, apply_url=$5 RETURNING id, submission_id`,
        [ctx.siteId, r.employer, employerDomain, r.requisition, r.apply, f.url, page.contentSha256, now, r.closes, JSON.stringify(details)]);
      if (!rec.submission_id) {
        const verification = { employer_domain_checked: true, apply_url_matches_domain: true, no_applicant_fee: true, listing_confirmed_at_source: true, source_url: f.url, source_sha256: page.contentSha256, checked_at: now.toISOString(), checker: 'B04 jobs engine' };
        const sub = await one(pool, `INSERT INTO job_submissions(site_id,employer_name,employer_domain,contact_email,title,location,apply_url,description,employment_type,remote,salary_text,status,verification,verified_by,job_record_id,valid_through)
          VALUES ($1,$2,$3,'',$4,$5,$6,$7,$8,$9,$10,'verified',$11,'B04',$12,$13) RETURNING id`,
          [ctx.siteId, r.employer, employerDomain, r.title, r.location, r.apply, r.description, ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN'].includes(String(r.employmentType).toUpperCase()) ? String(r.employmentType).toUpperCase() : 'OTHER', r.remote, r.salary, JSON.stringify(verification), rec.id, r.closes]);
        await pool.query('UPDATE job_records SET submission_id=$2 WHERE id=$1', [rec.id, sub.id]);
      } else await pool.query(`UPDATE job_submissions SET valid_through=coalesce($2::date, valid_through) WHERE id=$1`, [rec.submission_id, r.closes]);
      verified++;
    }
    // listings that disappeared from the employer's page are closed: expire and hide immediately
    const gone = await all(pool, `SELECT id, submission_id, requisition_key FROM job_records WHERE site_id=$1 AND source_url=$2 AND state='verified'`, [ctx.siteId, f.url]);
    for (const g of gone) if (!seen.has(g.requisition_key)) { await pool.query(`UPDATE job_records SET state='expired', checked_at=$2 WHERE id=$1`, [g.id, now]); if (g.submission_id) await pool.query(`UPDATE job_submissions SET valid_through=current_date - 1 WHERE id=$1`, [g.submission_id]); expired++; }
  }
  await audit(pool, 'B04', 'jobs.engine', { verified, blocked, expired, hidden }, ctx.siteId);
  return { sources: feeds.length, verified, blocked, blocked_reasons: blockedReasons, expired, hidden_stale: hidden, awaiting_owner_publish: (await one(pool, `SELECT count(*)::int n FROM job_submissions WHERE site_id=$1 AND status='verified'`, [ctx.siteId])).n, errors };
}
