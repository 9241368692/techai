// Jobs site (e.g. workfromhomejobai): a separate site on its own domain, sharing the engine but not the blog's content.
// Only listings that passed a real verification AND an owner publish are visible (public_jobs view; DB trigger enforces it).
import { esc, slugify } from '../lib/html.ts';
import { textOf } from '../lib/sanitize.ts';

export const jobSlug = (j: { id: string; title: string; employer_name: string }) => `${slugify(`${j.title} ${j.employer_name}`).slice(0, 70)}-${j.id.slice(0, 8)}`;
export const jobIdPrefix = (slug: string) => (slug.match(/-([0-9a-f]{8})$/) ?? [])[1] ?? null;
const ET: Record<string, string> = { FULL_TIME: 'Full time', PART_TIME: 'Part time', CONTRACTOR: 'Contract', TEMPORARY: 'Temporary', INTERN: 'Internship', OTHER: 'Other' };
export const jobsNav = (L: string) => [{ href: `/${L}/`, label: 'All jobs' }, { href: `/${L}/?remote=1`, label: 'Work from home' }, { href: `/${L}/submit`, label: 'Post a job' }, { href: `/${L}/job-safety`, label: 'Job safety' }];

export function jobCard(j: any, L: string) {
  return `<article class="card"><div class="pad"><span class="pill">${j.remote ? 'Work from home' : esc(j.location)}</span> <span class="pill">${esc(ET[j.employment_type] ?? j.employment_type)}</span><h2 class="h3"><a href="/${L}/job/${jobSlug(j)}">${esc(j.title)}</a></h2><p class="meta">${esc(j.employer_name)} · ${esc(j.employer_domain)}</p>${j.salary_text ? `<p class="meta">${esc(j.salary_text)}</p>` : ''}<p class="meta">Posted ${new Date(j.published_at).toISOString().slice(0, 10)} · apply by ${new Date(j.valid_through).toISOString().slice(0, 10)}</p></div></article>`;
}
export function jobsHome(rows: any[], L: string, q: string, remoteOnly: boolean) {
  return `<h1>${remoteOnly ? 'Verified work-from-home jobs' : 'Verified jobs'}</h1>
<p class="notice"><strong>We never charge job seekers.</strong> Every listing here was checked against the employer's own website before it was published. If anyone asks you for a registration fee, deposit or “training fee”, it is a scam — report it to us.</p>
<form role="search" method="get" action="/${L}/" class="tools"><label for="jq" style="position:absolute;left:-9999px">Search jobs</label><input id="jq" name="q" type="search" value="${esc(q)}" placeholder="Job title or company"><label><input type="checkbox" name="remote" value="1"${remoteOnly ? ' checked' : ''}> Work from home only</label> <button>Search</button></form>
${rows.length ? `<div class="grid" style="margin-top:1rem">${rows.map((j) => jobCard(j, L)).join('')}</div>` : '<p>No verified listings match right now. New listings appear only after verification.</p>'}`;
}
export function jobDetail(j: any, L: string) {
  return `<nav class="crumbs" aria-label="Breadcrumb"><a href="/${L}/">Jobs</a> › ${esc(j.title)}</nav>
<article><header><span class="pill">${j.remote ? 'Work from home' : esc(j.location)}</span> <span class="pill">${esc(ET[j.employment_type] ?? j.employment_type)}</span><h1>${esc(j.title)}</h1><p class="meta">${esc(j.employer_name)} · <a href="https://${esc(j.employer_domain)}" rel="noopener noreferrer nofollow">${esc(j.employer_domain)}</a> · Posted ${new Date(j.published_at).toISOString().slice(0, 10)} · Apply by ${new Date(j.valid_through).toISOString().slice(0, 10)}</p>${j.salary_text ? `<p><strong>Pay:</strong> ${esc(j.salary_text)}</p>` : ''}<p><strong>Location:</strong> ${esc(j.location)}${j.remote && !/remote/i.test(j.location) ? ' (remote)' : ''}</p></header>
${j.is_demo ? '<div class="disclosure" role="note">DEMO listing: shown only to preview the design. No real verification was run.</div>' : `<div class="disclosure" role="note">Verified: the apply link is on the employer's own domain and the listing was found there. We never charge applicants — never pay anyone to get a job.</div>`}
<div style="white-space:pre-wrap">${esc(j.description)}</div>
<p style="margin-top:1.5rem"><a class="btn" href="${esc(j.apply_url)}" rel="noopener noreferrer nofollow" target="_blank">Apply on ${esc(j.employer_domain)}</a></p>
<p class="meta">Something wrong with this listing? <a href="/${L}/contact">Report it</a>.</p></article>`;
}
export function jobPostingLd(j: any, origin: string, L: string) {
  const ld: any = { '@context': 'https://schema.org', '@type': 'JobPosting', title: j.title, description: `<p>${esc(j.description).replace(/\n+/g, '</p><p>')}</p>`, datePosted: new Date(j.published_at).toISOString().slice(0, 10), validThrough: new Date(j.valid_through).toISOString(), employmentType: j.employment_type, url: `${origin}/${L}/job/${jobSlug(j)}`, directApply: false,
    hiringOrganization: { '@type': 'Organization', name: j.employer_name, sameAs: `https://${j.employer_domain}` }, identifier: { '@type': 'PropertyValue', name: j.employer_name, value: j.id } };
  if (j.remote) { ld.jobLocationType = 'TELECOMMUTE'; ld.applicantLocationRequirements = { '@type': 'Country', name: /india/i.test(j.location) || !j.location ? 'India' : j.location }; }
  else ld.jobLocation = { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: j.location, addressCountry: 'IN' } };
  return ld;
}
export const jobSafetyBody = `<p>Fake “work from home” offers are common. Real employers do not ask you to pay to get hired.</p><ul><li>Never pay a registration, security deposit, kit or training fee.</li><li>Check that the email and the apply link are on the company's own website.</li><li>Do not share OTPs, bank PINs or card details with a recruiter.</li><li>Be careful with “earn daily from home by liking videos or typing” offers.</li><li>If something feels wrong, report the listing to us and to the cyber crime portal (cybercrime.gov.in, helpline 1930).</li></ul>`;
void textOf;
