// B06: original local SVG artwork only (no third-party images). Rights: original work generated locally; zero cost.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../lib/crypto.ts';
import { esc } from '../lib/html.ts';
import { mediaDir } from '../config.ts';
import { Resvg } from '@resvg/resvg-js';

const PALETTE: Record<string, [string, string]> = { ai: ['#0b3d91', '#7b2cbf'], technology: ['#0f4c5c', '#2a9d8f'], software: ['#1b4332', '#52b788'], business: ['#7f4f24', '#e09f3e'], startups: ['#6a040f', '#e85d04'], jobs: ['#2b2d42', '#4361ee'] };
const hue = (k: string) => parseInt(sha256(k).slice(0, 4), 16) % 360;
export const paletteFor = (category: string): [string, string] => PALETTE[category] ?? [`hsl(${hue(category)},55%,24%)`, `hsl(${(hue(category) + 40) % 360},60%,42%)`];
/** PNG for social previews (WhatsApp/Facebook/X ignore SVG). Rendered locally with resvg (MPL-2.0), no network, no cost. */
export function renderPng(svg: string, width = 1200): Buffer {
  return new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' } }).render().asPng();
}
export function heroSvg(title: string, category: string) {
  const [a, b] = paletteFor(category);
  const lines: string[] = []; let cur = '';
  for (const w of title.split(/\s+/)) { if ((cur + ' ' + w).trim().length > 28) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
  if (cur) lines.push(cur);
  const text = lines.slice(0, 4).map((l, i) => `<text x="100" y="${360 + i * 96}" font-family="DejaVu Sans, Open Sans, Inter, sans-serif" font-size="80" font-weight="700" fill="#fff">${esc(l)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" role="img" aria-label="${esc(title)}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1600" height="900" fill="url(#g)"/><circle cx="1350" cy="200" r="260" fill="#fff" fill-opacity=".08"/><circle cx="1500" cy="700" r="180" fill="#fff" fill-opacity=".06"/><text x="100" y="200" font-family="DejaVu Sans, Open Sans, Inter, sans-serif" font-size="36" letter-spacing="6" fill="#fff" fill-opacity=".8">${esc(category.toUpperCase())}</text>${text}</svg>`;
}
export function makeHeroAsset(title: string, category: string) {
  const svg = heroSvg(title, category), name = `hero-${sha256(svg).slice(0, 16)}.svg`;
  mkdirSync(mediaDir, { recursive: true }); writeFileSync(join(mediaDir, name), svg);
  writeFileSync(join(mediaDir, name.replace(/\.svg$/, '.png')), renderPng(svg, 1600));      // same artwork as PNG for og:image (>=1200px for Discover)
  return { uri: `/media/${name}`, width: 1600, height: 900, isHero: true,
    rightsNote: 'Original vector artwork generated locally by B06 from the article title; contains no third-party images, photographs or licensed assets.',
    altText: `Decorative illustration for the article "${title}"` };
}

/** Site-level share card (homepage/hub og:image). */
export function siteCardPng(name: string, tagline: string, key: string) {
  const [a, b] = paletteFor(key);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1200" height="630" fill="url(#g)"/><text x="80" y="300" font-family="DejaVu Sans, sans-serif" font-size="96" font-weight="700" fill="#fff">${esc(name)}</text><text x="80" y="380" font-family="DejaVu Sans, sans-serif" font-size="40" fill="#fff" opacity="0.9">${esc(tagline.slice(0, 60))}</text></svg>`;
  const file = `site-${sha256(svg).slice(0, 16)}.png`; mkdirSync(mediaDir, { recursive: true }); writeFileSync(join(mediaDir, file), renderPng(svg, 1200));
  return `/media/${file}`;
}
