// Moves the posts listed in blogger/trash-requests.json to Blogger's Trash (useTrash=true: recoverable). Matches exact titles.
// An entry with "draft_only": true and an empty title trashes untitled DRAFTS only (never live posts).
import { readFileSync } from 'node:fs';
import { BloggerClient } from '../src/publish/blogger.ts';
const net = JSON.parse(readFileSync(new URL('../blogger/network.json', import.meta.url), 'utf8'));
const ids: Record<string, string> = Object.fromEntries(net.blogs.map((b: any) => [b.key, b.blog_id]));
const req = JSON.parse(readFileSync(new URL('../blogger/trash-requests.json', import.meta.url), 'utf8'));
const c = new BloggerClient({ clientId: process.env.GOOGLE_CLIENT_ID ?? '', clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: process.env.BLOGGER_REFRESH_TOKEN ?? '' });
for (const t of req.trash ?? []) {
  const blogId = ids[t.blog]; if (!blogId) { console.log(`skip: unknown blog ${t.blog}`); continue; }
  const statuses = t.draft_only ? ['draft'] : ['live', 'draft'];
  for (const st of statuses) {
    const r = await c.call('GET', `/blogs/${blogId}/posts?fetchBodies=false&status=${st}&view=ADMIN&maxResults=100`);
    for (const p of r?.items ?? []) {
      if (String(p.title ?? '').trim() !== String(t.title ?? '').trim()) continue;
      await c.call('DELETE', `/blogs/${blogId}/posts/${p.id}?useTrash=true`);
      console.log(`TRASHED ${t.blog} [${st}] "${p.title || '(untitled)'}"`);
    }
  }
}
