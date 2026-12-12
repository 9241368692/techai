// Read-only: lists the blogs this token's account can manage, with post/page counts and post states. Publishes nothing.
import { BloggerClient } from '../src/publish/blogger.ts';
const c = new BloggerClient({ clientId: process.env.GOOGLE_CLIENT_ID ?? '', clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '', refreshToken: process.env.BLOGGER_REFRESH_TOKEN ?? '' });
const me = await c.call('GET', '/users/self/blogs?status=LIVE&status=DELETED');
for (const b of me?.items ?? []) {
  const row: Record<string, unknown> = { id: b.id, name: b.name, url: b.url, status: b.status, description: (b.description ?? '').slice(0, 80) };
  for (const st of ['live', 'draft']) {
    try { const r = await c.call('GET', `/blogs/${b.id}/posts?fetchBodies=false&status=${st}&view=ADMIN&maxResults=500`); row[`posts_${st}`] = (r?.items ?? []).map((p: any) => ({ title: p.title, url: p.url, published: p.published })); } catch (e) { row[`posts_${st}`] = `ERR ${(e as Error).message}`; }
  }
  try { const r = await c.call('GET', `/blogs/${b.id}/pages?fetchBodies=false&status=live&status=draft&view=ADMIN`); row.pages = (r?.items ?? []).map((p: any) => ({ title: p.title, status: p.status, url: p.url })); } catch (e) { row.pages = `ERR ${(e as Error).message}`; }
  console.log(JSON.stringify(row));
}
