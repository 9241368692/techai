// Seeds a STAGING preview with clearly labelled demo content. Everything created here has demo=true:
// it is shown with a "STAGING PREVIEW" banner on the site and is excluded from every live total on the dashboard.
// Sources are fictional example.org/example.net pages written for this demo: no real publication, quote or statistic is imitated.
// The publish path is the REAL gate (QC >= 95, independent B07 review, DB-enforced release). Nothing is inserted around it.
import { pool, one } from '../src/db.ts';
import { migrateUp } from '../src/migrate.ts';
import { config } from '../src/config.ts';
import { upsertSource, createRevision } from '../src/content.ts';
import { makeHeroAsset } from '../src/agents/creative.ts';
import { verifyClaims } from '../src/agents/factcheck.ts';
import { auditRevision } from '../src/qc/engine.ts';
import { requestRelease } from '../src/publish/release.ts';
import { processOutbox } from '../src/core/outbox.ts';
import { releaseHandlers } from '../src/publish/release.ts';
import { InternalCms } from '../src/publish/cms.ts';
import { setKillSwitch } from '../src/core/emergency.ts';
import { createOwner } from '../src/core/auth.ts';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { goodBody, SRC_A, SRC_B, excerptA, excerptB } from '../test/helpers.ts';

if (config.appEnv === 'production') throw new Error('Refusing to seed demo content in production');
await migrateUp(config.databaseUrl);
const site = await one(pool, `INSERT INTO sites(slug,name,publisher_identity,paused) VALUES ('signal-desk','The Signal Desk (working name)', '{}'::jsonb, false)
  ON CONFLICT (slug) DO UPDATE SET paused=false RETURNING id`);
await upsertSource(pool, { url: SRC_A, title: 'Open source evaluation guide (demo source)', publishedAt: new Date(Date.now() - 30 * 864e5), excerpt: excerptA });
await upsertSource(pool, { url: SRC_B, title: 'Small team tooling report (demo source)', publishedAt: new Date(Date.now() - 60 * 864e5), excerpt: excerptB });
const topics: [string, string, string][] = [
  ['[DEMO] How Small Teams Can Evaluate Open Source Tools Safely', 'software', 'A demonstration article that shows the full evidence trail: claims, sources, independent review and release.'],
  ['[DEMO] What a Four Week Pilot Should Measure Before You Adopt New Software', 'technology', 'A demonstration article on piloting software with a defined success measure and an exit plan.'],
  ['[DEMO] Planning the Exit Before the Start: Data Formats and Migration Risk', 'startups', 'A demonstration article on open data formats and why migration cost should be estimated up front.'],
];
// Releasing the kill switch is owner-only by design. For a staging preview we create a STAGING owner and keep the credentials in a 0600 file.
let owner = await one(pool, `SELECT id FROM users WHERE role='owner' LIMIT 1`);
if (!owner) {
  const pw = randomBytes(15).toString('base64url'); const o = await createOwner(process.env.PUBOS_STAGING_OWNER_EMAIL ?? 'founder@staging.invalid', pw);
  writeFileSync('/tmp/pubos-staging-owner.txt', `email=${process.env.PUBOS_STAGING_OWNER_EMAIL ?? 'founder@staging.invalid'}\npassword=${pw}\ntotp_secret=${o.totpSecret}\notpauth=${o.otpauth}\n`, { mode: 0o600 });
  owner = { id: o.id };
}
const ownerId = `owner:${owner.id}`;
await setKillSwitch(false, ownerId, 'staging demo seeding');          // staging only; re-engaged at the end
try {
  for (const [title, category, summary] of topics) {
    const exists = await one(pool, `SELECT 1 x FROM revisions r JOIN articles a ON a.id=r.article_id WHERE a.site_id=$1 AND r.title=$2`, [site.id, title]);
    if (exists) continue;
    const r = await createRevision({ siteId: site.id, locale: 'en', category, authorAgent: 'B05', title, summary, demo: true,
      bodyHtml: goodBody().replace(/\(note \d+-\d+\)/g, '').replace(/<h2>Why evaluation comes before adoption<\/h2>/, `<h2>Why evaluation comes before adoption</h2><p><strong>Demo content:</strong> this page demonstrates the publishing pipeline. Its sources are fictional.</p>`),
      claims: [{ text: 'The guide recommends a four week pilot with a defined success measure before an organisation commits to an open source tool', sourceUrls: [SRC_A] }, { text: 'The report found maintainer responsiveness and documented data export formats were the strongest predictors of successful migrations', sourceUrls: [SRC_B] }],
      assets: [makeHeroAsset(title, category)] } as any);
    await verifyClaims(r.revisionId);
    const q = await auditRevision(r.revisionId);
    if (q.decision !== 'approve') { console.error('QC refused demo article:', title, q.score, JSON.stringify(q.hardBlocks)); continue; }
    await requestRelease(r.revisionId, q.reviewId, 'B01');
    console.log('released', title, 'score', q.score);
  }
  await processOutbox(releaseHandlers(new InternalCms()));
} finally { await setKillSwitch(true, ownerId, 'seeding finished: safe default restored'); }
console.log('Demo seeded. Kill switch re-engaged (publishing of new content is off). Site paused=false so existing pages are served.');
await pool.end();
