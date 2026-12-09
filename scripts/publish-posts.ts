// Publishes owner-approved hand-written posts from posts/*.html to Blogger (LIVE). Idempotent: a post whose exact title
// already exists on the target blog (live or draft) is skipped. Header line: <!--{"blog":"techai"|"jobs","title":"...","labels":[...]}-->
import { readFileSync, readdirSync } from 'node:fs';
import { BloggerClient } from '../src/publish/blogger.ts';

const cfg = JSON.parse(readFileSync(new URL('../blogger/config.json', import.meta.url), 'utf8'));
const blogs: Record<string, string> = { techai: cfg.techai?.blog_id, jobs: cfg.jobs?.blog_id };
const client = new BloggerClient({ clientId: process.env.GOOGLE_CLIENT_ID ?? '', clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: process.env.BLOGGER_REFRESH_TOKEN ?? '' });
const dir = new URL('../posts/', import.meta.url);
const files = [...readdirSync(new URL('pages/', dir)).filter((x) => x.endsWith('.html')).sort().map((x) => 'pages/' + x), ...readdirSync(dir).filter((x) => x.endsWith('.html')).sort()];
let failed = 0;
try {   // diagnostics (no secrets): which blogs can this token's Google account manage?
  const u = await client.call('GET', '/users/self'); console.log('token account display name:', u?.displayName ?? '?');
  const me = await client.call('GET', '/users/self/blogs');
  console.log('token account blogs:', JSON.stringify((me?.items ?? []).map((b: any) => ({ id: b.id, name: b.name, url: b.url }))));
} catch (e) { console.log('diagnostic users/self/blogs failed:', (e as Error).message); }
for (const f of files) {
  const raw = readFileSync(new URL(f, dir), 'utf8'); const m = raw.match(/^<!--(\{.*?\})-->\s*/s);
  if (!m) { console.log(`skip ${f}: no header`); continue; }
  const h = JSON.parse(m[1]); const blogId = blogs[h.blog];
  if (!/^\d{5,25}$/.test(blogId ?? '')) { console.log(`skip ${f}: no blog_id for "${h.blog}"`); continue; }
  try {
    const titles = new Set<string>();
    if (h.type === 'page') {
      for (const q of ['status=live', 'status=draft&view=ADMIN']) { const r = await client.call('GET', `/blogs/${blogId}/pages?fetchBodies=false&${q}`); for (const p of r?.items ?? []) titles.add(String(p.title).trim()); }
      if (titles.has(h.title.trim())) { console.log(`exists page ${f} (${h.blog})`); continue; }
      const pg = await client.call('POST', `/blogs/${blogId}/pages?isDraft=false`, { kind: 'blogger#page', title: h.title, content: raw.slice(m[0].length) });
      console.log(`PUBLISHED PAGE ${f} -> ${pg.url}`); continue;
    }
    for (const q of ['status=live', 'status=draft&view=AUTHOR']) {
      let page: string | undefined;
      try { do { const r = await client.call('GET', `/blogs/${blogId}/posts?fetchBodies=false&maxResults=500&${q}${page ? `&pageToken=${page}` : ''}`); for (const p of r?.items ?? []) titles.add(String(p.title).trim()); page = r?.nextPageToken; } while (page); }
      catch (e) { console.log(`list ${q} on ${h.blog}: ${(e as Error).message}`); if (q.startsWith('status=live')) throw e; }
    }
    if (titles.has(h.title.trim())) { console.log(`exists ${f} (${h.blog})`); continue; }
    const p = await client.insert(blogId, { title: h.title, content: raw.slice(m[0].length), labels: h.labels ?? [] }, false);
    console.log(`PUBLISHED ${f} -> ${p.url}`);
  } catch (e) { failed++; console.log(`FAILED ${f}: ${(e as Error).message}`); }
}
process.exitCode = failed ? 1 : 0;
