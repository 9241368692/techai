import { pool, one, type Q } from '../db.ts';
import { safeFetch, type FetchOpts } from '../lib/ssrf.ts';
import { withZeroCost } from '../core/costguard.ts';
import { scanInjection, wrapUntrusted } from '../lib/inject.ts';
import { upsertSource } from '../content.ts';
import { textOf } from '../lib/sanitize.ts';

export const WEB_PROVIDER = 'web_fetch';     // allowlisted, zero-cost, quota-limited public fetching
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
export interface FeedItem { title: string; url: string; publishedAt: Date | null; summary: string; }
/** Minimal RSS 2.0 / Atom parser (no external deps). Content is untrusted data. */
export function parseFeed(xml: string, allowHttp = false): FeedItem[] {
  const items: FeedItem[] = [];
  for (const m of xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/g)) {
    const b = m[0], tag = (t: string) => { const r = b.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`, 'i')); return r ? decode(r[1]).trim() : ''; };
    const link = tag('link') || (b.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? '');
    const d = tag('pubDate') || tag('published') || tag('updated');
    const url = decode(link);
    if (!(allowHttp ? /^https?:\/\//.test(url) : /^https:\/\//.test(url))) continue;
    items.push({ title: textOf(tag('title')), url, publishedAt: d && !isNaN(Date.parse(d)) ? new Date(d) : null, summary: textOf(tag('description') || tag('summary')).slice(0, 500) });
  }
  return items;
}
/** B02: fetch an approved feed under the zero-cost guard; flag injection payloads; store dated source rows. */
export async function discoverFromFeed(feedUrl: string, taskId: string | null, o: FetchOpts = {}) {
  const r = await withZeroCost(WEB_PROVIDER, taskId, () => safeFetch(feedUrl, o));
  if (r.status !== 200) throw new Error(`feed http ${r.status}`);
  const out: { title: string; url: string; sourceId: string; flagged: string[] }[] = [];
  for (const it of parseFeed(r.text, !!o.allowLoopbackForTests).slice(0, 25)) {
    const scan = scanInjection(`${it.title}\n${it.summary}`);
    const sourceId = await upsertSource(pool, { url: it.url, title: it.title, publishedAt: it.publishedAt, excerpt: wrapUntrusted(it.summary, feedUrl), flags: scan.findings });
    out.push({ title: it.title, url: it.url, sourceId, flagged: scan.findings });
  }
  return out;
}
/** Fetch a source page for fact-checking / plagiarism checks (untrusted; capped; stored as an excerpt). */
export async function fetchSourceText(q: Q, url: string, taskId: string | null, o: FetchOpts = {}) {
  const r = await withZeroCost(WEB_PROVIDER, taskId, () => safeFetch(url, o));
  if (r.status !== 200) throw new Error(`source http ${r.status}`);
  const text = textOf(r.text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')).slice(0, 40000);
  const scan = scanInjection(text);
  const title = r.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? null;
  const pub = r.text.match(/(?:article:published_time|datePublished)["'\s:=content]+(\d{4}-\d{2}-\d{2}[^"'<\s]*)/i)?.[1];
  const id = await upsertSource(q, { url, title: title ?? undefined, publishedAt: pub ? new Date(pub) : null, excerpt: text, flags: scan.findings });
  return { id, text, flagged: scan.findings };
}
void one;
