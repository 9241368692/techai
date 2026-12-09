import pg from 'pg';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ADMIN = process.env.PUBOS_ADMIN_URL ?? 'postgres://pubos@127.0.0.1:54329/postgres';
export interface Ctx { db: string; url: string; siteUrl: string; cleanup: () => Promise<void>; }
/** Creates an isolated database, applies ALL migrations and points the app at it. Call before importing app modules. */
export async function bootstrap(): Promise<Ctx> {
  const db = `pubos_t_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: ADMIN }); await admin.connect();
  await admin.query(`CREATE DATABASE ${db}`); await admin.end();
  const base = new URL(ADMIN);
  const url = `postgres://${base.username}@${base.host}/${db}`, siteUrl = `postgres://pubos_site@${base.host}/${db}`;
  process.env.PUBOS_DATABASE_URL = url; process.env.PUBOS_SITE_DATABASE_URL = siteUrl;
  process.env.PUBOS_MEDIA_DIR = mkdtempSync(join(tmpdir(), 'pubos-media-'));
  process.env.PUBOS_MASTER_KEY_FILE = join(mkdtempSync(join(tmpdir(), 'pubos-key-')), 'master.key');
  process.env.PUBOS_BACKUP_DIR = mkdtempSync(join(tmpdir(), 'pubos-bak-'));
  const { migrateUp } = await import('../src/migrate.ts');
  await migrateUp(url);
  return { db, url, siteUrl, async cleanup() {
    const { pool, sitePool } = await import('../src/db.ts'); await pool.end().catch(() => {}); await sitePool.end().catch(() => {});
    const a = new pg.Client({ connectionString: ADMIN }); await a.connect(); await a.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); await a.end();
  } };
}
const P = [
  'Small teams rarely fail with open source because the code is bad. They fail because nobody wrote down what success looked like before the rollout started, so every disagreement later turns into a debate about feelings rather than evidence.',
  'A short pilot fixes that. Pick one workflow, one owner and one measurable outcome, then run the tool against real work instead of a demo dataset. Keep notes on friction: missing features, confusing settings, slow screens and anything that needed a workaround.',
  'Licences deserve a careful read before anyone commits. Permissive licences such as MIT or Apache leave plenty of freedom, while copyleft terms can oblige you to publish changes if you distribute modified software. Neither is good or bad; the point is knowing which obligations you are accepting.',
  'Security posture matters just as much. Check how the project stores credentials, whether logging can leak personal data, which network ports it opens by default and how quickly maintainers respond to reported vulnerabilities. A quiet security advisory page is not always reassuring.',
  'Maintainer behaviour is a surprisingly strong signal. Projects where issues get triaged, releases follow a predictable rhythm and breaking changes are announced in advance tend to age well. A dazzling feature list paired with abandoned pull requests usually tells a different story.',
  'Vendor benchmarks seldom reflect a small business workload. Your data volumes, integrations and staff habits are specific, so measure the things that will actually hurt: import time for your own files, memory use on your own server and how long a new colleague needs to become productive.',
  'Honest cost modelling includes the hidden hours. Upgrades, monitoring, backups and incident handling all take time, and that time has a price even when the software licence costs nothing. Write those tasks into the plan with a named person responsible for each one.',
  'Community forums and public issue trackers offer an unfiltered view of real usage. Read the oldest open bugs, search for complaints about data loss and look at how disagreements are handled. Tone in those threads predicts the support experience you will get.',
  'Plan the exit before the start. Open, documented export formats make it far cheaper to move away later, whether because the project stalls or your needs change. If data can only leave through a proprietary path, treat that as a serious risk.',
  'Accessibility is part of the evaluation, not an afterthought. Test the interface with a keyboard alone, check contrast on the screens your team uses most and confirm that error messages explain what went wrong. Tools that ignore these basics create daily friction for everyone, not only for colleagues with a disability.',
  'Integration effort is where optimistic plans usually slip. List every system the new tool must talk to, note whether a maintained connector exists and estimate who will own the glue code. Unowned integrations become the first thing to break after an upgrade, often at the worst possible moment.',
  'Documentation quality is a practical proxy for long-term health. Look for an up-to-date installation guide, a changelog that explains why things changed and examples that still run against the current release. When the official docs lag behind the code, expect your own team to fill the gap with tribal knowledge, which tends to leave when people do.',
  'Finally, invest in the people who will operate the system. Training, a shared runbook and a clear escalation route often decide whether a pilot becomes a lasting capability or quietly fades once its champion moves to another job.',
];
const para = (i: number) => `<p>${P[i]}</p>`;
export const goodBody = () => `<h2>Why evaluation comes before adoption</h2>${para(0)}${para(1)}<h2>Reading licences and security posture</h2>${para(2)}${para(3)}${para(4)}<h2>Measuring cost honestly</h2>${para(5)}${para(6)}${para(7)}<h2>Integration, accessibility and people</h2>${para(9)}${para(10)}${para(11)}<h2>Planning the exit before the start</h2>${para(8)}${para(12)}<p>See our <a href="/en/editorial-standards">editorial standards</a> for how we work.</p>`;
export const SRC_A = 'https://example.org/open-source-evaluation-guide';
export const SRC_B = 'https://example.net/small-team-tooling-report';
export const excerptA = 'The guide recommends a four week pilot with a defined success measure before any organisation commits to an open source tool, and advises reviewing licence terms and security defaults first.';
export const excerptB = 'The report found that maintainer responsiveness and documented data export formats were the strongest predictors of successful migrations for teams with fewer than fifty staff.';
/** Tests fetch from loopback fixture servers: authorise them like the owner would authorise a real source (interval 0 = no politeness delay for local fixtures only). */
export async function authoriseLoopbackSources() {
  const { pool } = await import('../src/db.ts'); const { registerSource } = await import('../src/agents/fetcher.ts');
  for (const d of ['127.0.0.1', 'localhost']) await registerSource(pool, { domain: d, label: `test fixture ${d}`, kind: 'other', termsUrl: 'internal:test-fixture', approvedBy: 'owner:test', minIntervalSec: 0 });
}
