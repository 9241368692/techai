// Publishes owner-approved hand-written posts from posts/*.html to Blogger (LIVE). Idempotent: a post whose exact title
// already exists on the target blog (live or draft) is skipped. Header line: <!--{"blog":"techai"|"jobs","title":"...","labels":[...]}-->
import { readFileSync, readdirSync } from 'node:fs';
import { BloggerClient } from '../src/publish/blogger.ts';

const cfg = JSON.parse(readFileSync(new URL('../blogger/config.json', import.meta.url), 'utf8'));
const net = JSON.parse(readFileSync(new URL('../blogger/network.json', import.meta.url), 'utf8'));
const blogs: Record<string, string> = Object.fromEntries(net.blogs.map((b: any) => [b.key, b.blog_id]));
// Spam safety: Blogger blocks new blogs that receive many items at once. Publish at most MAX_ITEMS per blog per run (default 1), so 7 blogs move in parallel.
const MAX_ITEMS = Math.max(1, Number(process.env.MAX_ITEMS ?? 1)); let done = 0; const perBlog: Record<string, number> = {};   // at most MAX_ITEMS new items per blog per run
const ORDER = ['about', 'privacy-policy', 'contact', 'disclaimer', 'terms-of-use', 'our-network'];
const rank = (f: string) => { const m = f.match(/^pages\/[a-z]+-(.+)\.html$/); const i = m ? ORDER.indexOf(m[1]) : 99; return i < 0 ? 50 : i; };
const client = new BloggerClient({ clientId: process.env.GOOGLE_CLIENT_ID ?? '', clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: process.env.BLOGGER_REFRESH_TOKEN ?? '' });
const dir = new URL('../posts/', import.meta.url);
const files = [...readdirSync(dir).filter((x) => x.endsWith('.html')).sort(), ...readdirSync(new URL('pages/', dir)).filter((x) => x.endsWith('.html')).map((x) => 'pages/' + x).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))];   // articles first, then setup pages
let failed = 0;
try {   // diagnostics (no secrets): which blogs can this token's Google account manage?
  const u = await client.call('GET', '/users/self'); console.log('token account display name:', u?.displayName ?? '?');
  const me = await client.call('GET', '/users/self/blogs');
  console.log('token account blogs:', JSON.stringify((me?.items ?? []).map((b: any) => ({ id: b.id, name: b.name, url: b.url }))));
} catch (e) { console.log('diagnostic users/self/blogs failed:', (e as Error).message); }
const blocked = new Set<string>(); let fails403 = 0;
for (const f of files) {
  const raw = readFileSync(new URL(f, dir), 'utf8'); const m = raw.match(/^<!--(\{.*?\})-->\s*/s);
  if (!m) { console.log(`skip ${f}: no header`); continue; }
  const h = JSON.parse(m[1]); const blogId = blogs[h.blog];
  if (!/^\d{5,25}$/.test(blogId ?? '')) { console.log(`skip ${f}: no blog_id for "${h.blog}"`); continue; }
  if (blocked.has(h.blog)) continue;
  if ((perBlog[h.blog] ?? 0) >= MAX_ITEMS) continue;   // this blog already got its item this run; the rest go in the next run
  if (Array.isArray(net.active) && !net.active.includes(h.blog)) continue;
  try {
    const titles = new Set<string>();
    if (h.type === 'page') {
      for (const q of ['status=live', 'status=draft&view=ADMIN']) { const r = await client.call('GET', `/blogs/${blogId}/pages?fetchBodies=false&${q}`); for (const p of r?.items ?? []) titles.add(String(p.title).trim()); }
      if (titles.has(h.title.trim())) { console.log(`exists page ${f} (${h.blog})`); continue; }
      const pg = await client.call('POST', `/blogs/${blogId}/pages?isDraft=false`, { kind: 'blogger#page', title: h.title, content: raw.slice(m[0].length) });
      console.log(`PUBLISHED PAGE ${f} -> ${pg.url}`); done++; perBlog[h.blog] = (perBlog[h.blog] ?? 0) + 1; await new Promise((r) => setTimeout(r, 12000)); continue;
    }
    for (const q of ['status=live', 'status=draft&view=AUTHOR']) {
      let page: string | undefined;
      try { do { const r = await client.call('GET', `/blogs/${blogId}/posts?fetchBodies=false&maxResults=500&${q}${page ? `&pageToken=${page}` : ''}`); for (const p of r?.items ?? []) titles.add(String(p.title).trim()); page = r?.nextPageToken; } while (page); }
      catch (e) { console.log(`list ${q} on ${h.blog}: ${(e as Error).message}`); if (q.startsWith('status=live')) throw e; }
    }
    if (titles.has(h.title.trim())) { console.log(`exists ${f} (${h.blog})`); continue; }
    const p = await client.insert(blogId, { title: h.title, content: raw.slice(m[0].length), labels: h.labels ?? [] }, false);
    console.log(`PUBLISHED ${f} -> ${p.url}`); done++; perBlog[h.blog] = (perBlog[h.blog] ?? 0) + 1; await new Promise((r) => setTimeout(r, 12000));   // pause: avoids Blogger 429 quota errors
  } catch (e) { failed++; console.log(`FAILED ${f}: ${(e as Error).message}`); if (/\b403\b/.test((e as Error).message)) { blocked.add(h.blog); fails403++; console.log(`403 on ${h.blog}: skipping that blog this run`); if (fails403 >= 3) { console.log('3 blogs refused: stopping this run'); break; } } }
}
process.exitCode = failed ? 1 : 0;
