// Tiny router for the wfhjob.in static sites on Cloudflare Workers (static assets, html_handling = "none").
// Files that exist (e.g. /2026/12/post.html, /feed.xml) are served by the asset layer without running this.
// This only runs for paths with no exact file: folder indexes, old Blogger paths, apex redirect and 404.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'wfhjob.in' || url.protocol === 'http:') {
      if (url.hostname === 'wfhjob.in') url.hostname = 'www.wfhjob.in';
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    const p = url.pathname;
    if (p === '/feeds' || p.startsWith('/feeds/')) return Response.redirect(url.origin + '/feed.xml', 301);
    if (p === '/search') return Response.redirect(url.origin + '/archive/', 302);

    const asset = (path) => env.ASSETS.fetch(new Request(url.origin + path, { method: 'GET', headers: request.headers }));

    if (p.endsWith('/')) {
      const r = await asset(p + 'index.html');
      if (r.status === 200) return r;
    } else if (!p.split('/').pop().includes('.')) {
      const r = await asset(p + '/index.html');
      if (r.status === 200) return Response.redirect(url.origin + p + '/' + url.search, 301);
    }
    const nf = await asset('/404.html');
    return new Response(nf.body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
  },
};
