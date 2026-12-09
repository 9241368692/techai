import dns from 'node:dns/promises';
import dnsCb from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}
export interface FetchOpts { timeoutMs?: number; maxBytes?: number; allowLoopbackForTests?: boolean; allowHttp?: boolean; maxRedirects?: number; headers?: Record<string, string>; }
export async function assertPublicUrl(raw: string, o: FetchOpts = {}): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('SSRF:invalid_url'); }
  if (u.username || u.password) throw new Error('SSRF:credentials_in_url');
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && (o.allowHttp || o.allowLoopbackForTests)))) throw new Error('SSRF:scheme_not_allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((r) => r.address);
  if (!ips.length) throw new Error('SSRF:unresolvable');
  for (const ip of ips) if (isPrivateIp(ip) && !(o.allowLoopbackForTests && (ip === '127.0.0.1' || ip === '::1'))) throw new Error('SSRF:private_address');
  return u;
}
/** DNS-rebinding-safe lookup: the address actually connected to is re-validated at connect time (not only before the request). */
function pinnedLookup(o: FetchOpts) {
  return (host: string, opts: any, cb: any) => {
    dnsCb.lookup(host, { ...opts, all: true }, (err, addrs: any) => {
      if (err) return cb(err);
      const list = (Array.isArray(addrs) ? addrs : [{ address: addrs, family: opts?.family ?? 4 }]) as { address: string; family: number }[];
      const bad = list.find((a) => isPrivateIp(a.address) && !(o.allowLoopbackForTests && (a.address === '127.0.0.1' || a.address === '::1')));
      if (bad) return cb(new Error('SSRF:private_address_at_connect'));
      if (opts?.all) return cb(null, list);
      cb(null, list[0].address, list[0].family);
    });
  };
}
function request(u: URL, o: FetchOpts): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http, max = o.maxBytes ?? 1_000_000;
    const req = mod.request(u, { method: 'GET', lookup: pinnedLookup(o) as any, timeout: o.timeoutMs ?? 8000,
      headers: { 'user-agent': 'PublishingOS/5.0 (+owner-authorised research; respects source terms)', accept: 'text/html,application/xhtml+xml,application/xml,application/rss+xml,application/json;q=0.9,*/*;q=0.5', ...(o.headers ?? {}) } }, (res) => {
      const chunks: Buffer[] = []; let n = 0;
      res.on('data', (d: Buffer) => { n += d.length; if (n > max) { req.destroy(new Error('SSRF:response_too_large')); return; } chunks.push(d); });
      res.on('end', () => { const h: Record<string, string> = {}; for (const [k, v] of Object.entries(res.headers)) h[k] = Array.isArray(v) ? v.join(', ') : String(v ?? ''); resolve({ status: res.statusCode ?? 0, headers: h, body: Buffer.concat(chunks) }); });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('SSRF:timeout'))); req.on('error', reject); req.end();
  });
}
/** Fetch untrusted content: validated URL, connect-time IP pinning, manual redirect revalidation, size cap, timeout. */
export async function safeFetch(raw: string, o: FetchOpts = {}): Promise<{ status: number; headers: Headers; text: string; finalUrl: string }> {
  let url = raw;
  for (let hop = 0; hop <= (o.maxRedirects ?? 3); hop++) {
    const u = await assertPublicUrl(url, o);
    const r = await request(u, o);
    if (r.status >= 300 && r.status < 400 && r.headers.location) { url = new URL(r.headers.location, u).toString(); continue; }
    return { status: r.status, headers: new Headers(r.headers), text: r.body.toString('utf8'), finalUrl: u.toString() };
  }
  throw new Error('SSRF:too_many_redirects');
}
