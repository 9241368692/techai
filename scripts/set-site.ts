// Usage: node scripts/set-site.ts --name TechAI --domain techai.duckdns.org [--slug techai]
// Creates or updates the single production site. Does not release the kill switch.
import { pool, one } from '../src/db.ts';
import { audit } from '../src/core/audit.ts';
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const name = arg('name') ?? 'TechAI', slug = arg('slug') ?? 'techai', domain = arg('domain') ?? null;
if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) throw new Error('invalid domain');
const s = await one(pool, `INSERT INTO sites(slug, name, domain) VALUES ($1,$2,$3) ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, domain=EXCLUDED.domain RETURNING id, paused`, [slug, name, domain]);
await audit(pool, 'cli', 'site.configured', { slug, name, domain }, s.id);
console.log(`site ${slug} → name=${name} domain=${domain ?? '(none)'} paused=${s.paused}`);
await pool.end();
