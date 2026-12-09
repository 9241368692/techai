// Usage: node scripts/set-site.ts --name TechAI --domain techaihub.duckdns.org [--slug techai] [--kind blog|jobs]
//        node scripts/set-site.ts --name WorkFromHomeJobAI --slug workfromhomejobai --domain workfromhomejobai.duckdns.org --kind jobs
// Creates or updates the single production site. Does not release the kill switch.
import { pool, one } from '../src/db.ts';
import { audit } from '../src/core/audit.ts';
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const name = arg('name') ?? 'TechAI', slug = arg('slug') ?? 'techai', domain = arg('domain') ?? null, kind = arg('kind') ?? 'blog';
if (!['blog', 'jobs'].includes(kind)) throw new Error('--kind must be blog or jobs');
if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) throw new Error('invalid domain');
const s = await one(pool, `INSERT INTO sites(slug, name, domain, site_kind) VALUES ($1,$2,$3,$4) ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name, domain=EXCLUDED.domain, site_kind=EXCLUDED.site_kind RETURNING id, paused`, [slug, name, domain, kind]);
await audit(pool, 'cli', 'site.configured', { slug, name, domain, kind }, s.id);
console.log(`site ${slug} → name=${name} domain=${domain ?? '(none)'} paused=${s.paused}`);
await pool.end();
