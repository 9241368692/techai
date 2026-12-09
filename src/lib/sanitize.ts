// Allow-list HTML sanitizer for article bodies. Anything not listed is dropped (text is kept escaped).
const TAGS: Record<string, string[]> = {
  p: [], h2: [], h3: [], h4: [], ul: [], ol: [], li: [], strong: [], em: [], b: [], i: [], br: [], hr: [], blockquote: [], code: [], pre: [],
  table: [], thead: [], tbody: [], tr: [], th: ['scope'], td: [], figure: [], figcaption: [],
  a: ['href', 'rel'], img: ['src', 'alt', 'width', 'height'],
};
const DROP_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form']);
const esc = (s: string) => s.replace(/&(?!(amp|lt|gt|quot|#39);)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeUrl = (u: string, img = false) => {
  const v = u.trim().replace(/[\u0000-\u001f\u007f\s]+/g, '');
  if (/^https:\/\//i.test(v) || (v.startsWith('/') && !v.startsWith('//')) || (!img && /^#/.test(v))) return v;
  return null;
};
export function sanitizeHtml(input: string): string {
  let out = '', i = 0, skipUntil: string | null = null;
  const open: string[] = [];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*\/?>|<!--[\s\S]*?-->|<[^>]*$/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    const text = input.slice(i, m.index);
    i = m.index + m[0].length;
    if (!skipUntil && text) out += esc(text);
    if (m[0].startsWith('<!--') || !m[1]) continue;           // comments / broken tags dropped
    const name = m[1].toLowerCase(), closing = m[0].startsWith('</');
    if (skipUntil) { if (closing && name === skipUntil) skipUntil = null; continue; }
    if (DROP_CONTENT.has(name)) { if (!closing && !m[0].endsWith('/>')) skipUntil = name; continue; }
    if (!(name in TAGS)) continue;
    if (closing) { const k = open.lastIndexOf(name); if (k >= 0) { while (open.length > k) out += `</${open.pop()}>`; } continue; }
    const attrs: string[] = [];
    const ar = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let a: RegExpExecArray | null;
    let hasAlt = false, href: string | null = null;
    while ((a = ar.exec(m[2] ?? ''))) {
      const an = a[1].toLowerCase(), av = a[2] ?? a[3] ?? a[4] ?? '';
      if (!TAGS[name].includes(an)) continue;
      if (an === 'href') { href = safeUrl(av); if (href) attrs.push(`href="${esc(href)}"`); }
      else if (an === 'src') { const s = safeUrl(av, true); if (s) attrs.push(`src="${esc(s)}"`); }
      else if (an === 'alt') { hasAlt = true; attrs.push(`alt="${esc(av)}"`); }
      else if (an === 'rel') { /* forced below */ }
      else attrs.push(`${an}="${esc(av)}"`);
    }
    if (name === 'a') { if (!href) continue; attrs.push('rel="noopener noreferrer nofollow"'); }
    if (name === 'img') { if (!attrs.some((x) => x.startsWith('src='))) continue; if (!hasAlt) attrs.push('alt=""'); attrs.push('loading="lazy"'); out += `<img ${attrs.join(' ')}>`; continue; }
    if (['br', 'hr'].includes(name)) { out += `<${name}>`; continue; }
    open.push(name);
    out += `<${name}${attrs.length ? ' ' + attrs.join(' ') : ''}>`;
  }
  if (!skipUntil) out += esc(input.slice(i));
  while (open.length) out += `</${open.pop()}>`;
  return out;
}
export const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();
