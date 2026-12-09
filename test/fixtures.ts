import { goodBody, SRC_A, SRC_B, excerptA, excerptB } from './helpers.ts';

export async function setupSite(opts: { locales?: string[]; unlock?: boolean; paused?: boolean } = {}) {
  const { pool, one } = await import('../src/db.ts') as any;
  const { upsertSource } = await import('../src/content.ts');
  const site = await (await import('../src/db.ts')).one(pool, `INSERT INTO sites(slug,name,domain,enabled_locales,paused) VALUES ($1,'Test Site',NULL,$2,$3) RETURNING id`, ['test-' + Math.random().toString(36).slice(2, 6), opts.locales ?? ['en'], opts.paused ?? false]);
  if (opts.unlock !== false) await pool.query(`UPDATE app_state SET value='{"active": false, "reason": "test"}' WHERE key='kill_switch'`);
  await upsertSource(pool, { url: SRC_A, title: 'Open source evaluation guide', publishedAt: new Date(Date.now() - 30 * 864e5), excerpt: excerptA });
  await upsertSource(pool, { url: SRC_B, title: 'Small team tooling report', publishedAt: new Date(Date.now() - 60 * 864e5), excerpt: excerptB });
  void one;
  return site.id as string;
}
export async function draft(siteId: string, over: Record<string, any> = {}) {
  const { createRevision } = await import('../src/content.ts');
  const { makeHeroAsset } = await import('../src/agents/creative.ts');
  const title = over.title ?? 'How Small Teams Can Evaluate Open Source Tools Safely';
  const r = await createRevision({
    siteId, locale: 'en', category: 'software', authorAgent: 'B05', title,
    summary: 'A practical, evidence based approach for small teams to pilot, assess and adopt open source software without nasty surprises.',
    bodyHtml: goodBody(),
    claims: [
      { text: 'The guide recommends a four week pilot with a defined success measure before an organisation commits to an open source tool', sourceUrls: [SRC_A] },
      { text: 'The report found maintainer responsiveness and documented data export formats were the strongest predictors of successful migrations', sourceUrls: [SRC_B] },
    ],
    assets: [makeHeroAsset(title, 'software')], valueEvidence: { type: 'synthesis', source_urls: [SRC_A, SRC_B], question: 'How should a small team evaluate an open source tool before adopting it?' }, ...over,
  });
  return r;
}
