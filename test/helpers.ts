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
const sentences = [
  'Teams that adopt new tooling carefully tend to document every assumption before rollout begins',
  'A short pilot with a clearly defined success measure reveals problems that planning documents never surface',
  'Licensing terms vary widely between projects and deserve a line by line read before any commitment is made',
  'Security reviews should cover how the software handles credentials, logging and network access by default',
  'Maintainers who respond quickly to reported issues are usually a better long term bet than raw feature counts suggest',
  'Benchmarks published by vendors rarely match the workload a small business actually runs day to day',
  'Cost modelling needs to include the hidden hours spent on upgrades, monitoring and incident handling',
  'Community forums and public issue trackers offer an honest picture of how the project behaves under real pressure',
  'Exit planning matters because migrating away is far cheaper when data formats are open and well documented',
  'Training the people who will operate the system often decides whether a pilot becomes a lasting capability',
];
const para = (seed: number, n = 9) => `<p>${Array.from({ length: n }, (_, i) => sentences[(seed * 3 + i * 7) % sentences.length] + ` (note ${seed}-${i})`).join('. ')}.</p>`;
export const goodBody = () => `<h2>Why evaluation comes before adoption</h2>${para(1)}${para(2)}<h2>Reading licences and security posture</h2>${para(3)}${para(4)}<h2>Measuring cost honestly</h2>${para(5)}${para(6)}<h2>Planning the exit before the start</h2>${para(7)}<p>See our <a href="/en/editorial-standards">editorial standards</a> for how we work.</p>`;
export const SRC_A = 'https://example.org/open-source-evaluation-guide';
export const SRC_B = 'https://example.net/small-team-tooling-report';
export const excerptA = 'The guide recommends a four week pilot with a defined success measure before any organisation commits to an open source tool, and advises reviewing licence terms and security defaults first.';
export const excerptB = 'The report found that maintainer responsiveness and documented data export formats were the strongest predictors of successful migrations for teams with fewer than fifty staff.';
