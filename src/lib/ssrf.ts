import dns from 'node:dns/promises';
import net from 'node:net';

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb');
}
export interface FetchOpts { timeoutMs?: number; maxBytes?: number; allowLoopbackForTests?: boolean; allowHttp?: boolean; maxRedirects?: number; }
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
/** Fetch untrusted content: validated URL, manual redirect revalidation, size cap, timeout. */
export async function safeFetch(raw: string, o: FetchOpts = {}): Promise<{ status: number; headers: Headers; text: string; finalUrl: string }> {
  let url = raw;
  for (let hop = 0; hop <= (o.maxRedirects ?? 3); hop++) {
    const u = await assertPublicUrl(url, o);
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(o.timeoutMs ?? 8000), headers: { 'user-agent': 'PublishingOS/2.0 (+owner-authorised research)' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location')!, u).toString(); continue; }
    const max = o.maxBytes ?? 1_000_000;
    const reader = r.body?.getReader(); const chunks: Uint8Array[] = []; let n = 0;
    if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.length; if (n > max) { await reader.cancel(); throw new Error('SSRF:response_too_large'); } chunks.push(value); }
    return { status: r.status, headers: r.headers, text: Buffer.concat(chunks).toString('utf8'), finalUrl: u.toString() };
  }
  throw new Error('SSRF:too_many_redirects');
}
