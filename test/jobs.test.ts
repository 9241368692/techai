import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { bootstrap, type Ctx } from './helpers.ts';

let ctx: Ctx; let port = 0; let srv: any; let jobsId = ''; let blogId = '';
const db = () => import('../src/db.ts');
const req = (host: string, path: string, method = 'GET', body?: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((res, rej) => {
  const r = http.request({ host: '127.0.0.1', port, path, method, headers: { host, 'user-agent': 'Mozilla/5.0', ...(body ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) } : {}) } }, (m) => { let t = ''; m.on('data', (d) => (t += d)); m.on('end', () => res({ status: m.statusCode!, headers: m.headers, text: t })); });
  r.on('error', rej); if (body) r.write(body); r.end();
});
const JOBS = 'workfromhomejobai.test', BLOG = 'techai.test';
before(async () => {
  ctx = await bootstrap(); const { pool, one } = await db();
  blogId = (await one(pool, `INSERT INTO sites(slug,name,domain,paused) VALUES ('techai','TechAI',$1,false) RETURNING id`, [BLOG])).id;
  jobsId = (await one(pool, `INSERT INTO sites(slug,name,domain,paused,site_kind) VALUES ('wfh','WorkFromHomeJobAI',$1,false,'jobs') RETURNING id`, [JOBS])).id;
  const app = await import('../src/site/app.ts'); srv = app.createSiteServer().listen(0); port = (srv.address() as AddressInfo).port;
});
after(async () => { srv?.close(); await ctx.cleanup(); });
async function addJob(over: Record<string, unknown> = {}) {
  const { pool, one } = await db();
  return (await one(pool, `INSERT INTO job_submissions(site_id,employer_name,employer_domain,contact_email,title,location,apply_url,description,remote) VALUES ($1,'Acme Data','acme.example','hr@acme.example',$2,'India — remote','https://acme.example/careers/annotator','Label text data from home. No fees.',true) RETURNING id`, [jobsId, over.title ?? 'Remote Data Annotator'])).id as string;
}
const verify = async (id: string) => (await db()).pool.query(`UPDATE job_submissions SET status='verified', verified_by='B07', verification='{"employer_domain_checked":true,"listing_confirmed_at_source":true,"no_applicant_fee":true,"apply_url_matches_domain":true}' WHERE id=$1`, [id]);

test('jobs site is resolved by its own domain and starts empty; blog Jobs link points to the jobs domain', async () => {
  const h = await req(JOBS, '/en/'); assert.equal(h.status, 200); assert.match(h.text, /WorkFromHomeJobAI/); assert.match(h.text, /never charge/);
  const b = await req(BLOG, '/en/'); assert.match(b.text, new RegExp(`href="https://${JOBS.replace('.', '\\.')}/en/"`));
  const r = await req(BLOG, '/en/jobs'); assert.equal(r.status, 301); assert.equal(r.headers.location, `https://${JOBS}/en/`);
});
test('publishing is refused unless verified AND by the owner (DB trigger)', async () => {
  const { pool } = await db(); const id = await addJob();
  await assert.rejects(pool.query(`UPDATE job_submissions SET status='published', published_by='owner:x' WHERE id=$1`, [id]), /JOB:(not_verified|verification_incomplete)/);
  await verify(id);
  await assert.rejects(pool.query(`UPDATE job_submissions SET status='published', published_by='B07' WHERE id=$1`, [id]), /JOB:(owner_required|article_or_owner_publish_required)/);
  await pool.query(`UPDATE job_submissions SET status='published', published_by='owner:x' WHERE id=$1`, [id]);
  const h = await req(JOBS, '/en/'); assert.match(h.text, /Remote Data Annotator/);
});
test('job detail has JobPosting structured data (TELECOMMUTE), canonical slug redirect, apply link nofollow', async () => {
  const h = await req(JOBS, '/en/'); const href = h.text.match(/href="(\/en\/job\/[^"]+)"/)![1];
  const d = await req(JOBS, href); assert.equal(d.status, 200);
  assert.match(d.text, /"@type":"JobPosting"/); assert.match(d.text, /"jobLocationType":"TELECOMMUTE"/); assert.match(d.text, /"validThrough"/);
  assert.match(d.text, /rel="noopener noreferrer nofollow" target="_blank">Apply on acme\.example/);
  const id8 = href.slice(-8); const r = await req(JOBS, `/en/job/wrong-slug-${id8}`); assert.equal(r.status, 301); assert.equal(r.headers.location, href);
  assert.match((await req(JOBS, '/sitemap.xml')).text, new RegExp(href.replace(/\//g, '\\/')));
});
test('expired listings disappear automatically', async () => {
  const { pool } = await db(); const id = await addJob({ title: 'Expired Transcription Role' }); await verify(id);
  await pool.query(`UPDATE job_submissions SET status='published', published_by='owner:x', valid_through=current_date - 1 WHERE id=$1`, [id]);
  assert.doesNotMatch((await req(JOBS, '/en/')).text, /Expired Transcription Role/);
});
test('employers can submit through the form; fee-charging listings refused; submission lands on the jobs site unpublished', async () => {
  const f = await req(JOBS, '/en/submit'); const tok = f.text.match(/name="_t" value="([^"]+)"/)![1]; await new Promise((r) => setTimeout(r, 1700));
  const form = (o: Record<string, string>) => new URLSearchParams({ _t: tok, employer: 'Beta Labs', domain: 'beta.example', title: 'Hindi Voice Recorder', location: 'India — remote', remote: '1', employment_type: 'PART_TIME', apply_url: 'https://beta.example/jobs/1', email: 'hr@beta.example', description: 'Record short Hindi sentences.', ...o }).toString();
  assert.equal((await req(JOBS, '/en/submit', 'POST', form({ description: 'Pay a registration fee of 500' }))).status, 422);
  assert.equal((await req(JOBS, '/en/submit', 'POST', form({}))).status, 200);
  const { pool, one } = await db(); const j = await one(pool, `SELECT site_id, status, employment_type, remote FROM job_submissions WHERE title='Hindi Voice Recorder'`);
  assert.equal(j.site_id, jobsId); assert.equal(j.status, 'submitted'); assert.equal(j.employment_type, 'PART_TIME'); assert.equal(j.remote, true);
  assert.doesNotMatch((await req(JOBS, '/en/')).text, /Hindi Voice Recorder/, 'not public before verification + owner publish');
});
test('site role cannot read raw submissions or contact emails; blog articles are not served on the jobs domain', async () => {
  const { sitePool } = await db();
  await assert.rejects(sitePool.query('SELECT contact_email FROM job_submissions LIMIT 1'), /permission denied/);
  const cols = (await sitePool.query('SELECT * FROM public_jobs LIMIT 1')).fields.map((f) => f.name); assert.ok(!cols.includes('contact_email')); assert.ok(!cols.includes('verification'));
  assert.equal((await req(JOBS, '/en/category/ai')).status, 404);
});
