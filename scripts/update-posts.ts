// Replaces the body of existing posts listed in blogger/update-requests.json with the body of the given posts/*.html file
// (header comment stripped). Matches exact titles; never creates or deletes anything.
import { readFileSync } from 'node:fs';
import { BloggerClient } from '../src/publish/blogger.ts';
const net = JSON.parse(readFileSync(new URL('../blogger/network.json', import.meta.url), 'utf8'));
const ids: Record<string, string> = Object.fromEntries(net.blogs.map((b: any) => [b.key, b.blog_id]));
const req = JSON.parse(readFileSync(new URL('../blogger/update-requests.json', import.meta.url), 'utf8'));
const c = new BloggerClient({ clientId: process.env.GOOGLE_CLIENT_ID ?? '', clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: process.env.BLOGGER_REFRESH_TOKEN ?? '' });
for (const u of req.updates ?? []) {
  const blogId = ids[u.blog]; if (!blogId) { console.log(`skip: unknown blog ${u.blog}`); continue; }
  const raw = readFileSync(new URL('../posts/' + u.file, import.meta.url), 'utf8');
  const m = raw.match(/^<!--(\{.*?\})-->\n?/s); const head = m ? JSON.parse(m[1]) : {}; const body = m ? raw.slice(m[0].length) : raw;
  const r = await c.call('GET', `/blogs/${blogId}/posts?fetchBodies=false&status=live&view=ADMIN&maxResults=100`);
  const p = (r?.items ?? []).find((x: any) => String(x.title).trim() === String(head.title ?? u.title).trim());
  if (!p) { console.log(`NOT FOUND "${head.title}"`); continue; }
  const out = await c.update(blogId, p.id, { title: p.title, content: body, labels: head.labels ?? p.labels });
  const back = await c.call('GET', `/blogs/${blogId}/posts/${p.id}?view=ADMIN&fetchImages=true`);
  console.log(`UPDATED "${out.title}" -> ${out.url} | img in body: ${String(back.content).includes('<img')} | images: ${JSON.stringify(back.images ?? []).slice(0, 120)}`);
}
