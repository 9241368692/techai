#!/usr/bin/env python3
"""TechAI article thumbnail (1280x720 JPG), light design.
Usage: python3 scripts/make-thumbnail.py OUT.jpg --kicker "NEW RELEASE · DEC 2026" --title "Gemini 4 Argon" --sub "What it is, what it costs" \
         --fact "Context|1M tokens" --fact "Input price|$4 / 1M" --fact "Free tier|No" [--fact ...]   (2 to 4 facts, values short)
Use only facts you verified on the maker's official page."""
import argparse, html, sys, tempfile, os
ap = argparse.ArgumentParser(); ap.add_argument('out'); ap.add_argument('--kicker', default='MODEL GUIDE'); ap.add_argument('--title', required=True)
ap.add_argument('--brand', default='TechAI'); ap.add_argument('--mark', default='T'); ap.add_argument('--url', default='techailatest.blogspot.com'); ap.add_argument('--cta', default='Facts, prices, who it is for →'); ap.add_argument('--accent', default='#1240e0'); ap.add_argument('--sub', default=''); ap.add_argument('--fact', action='append', default=[]); a = ap.parse_args()
e = html.escape
words = a.title.split(); hi = e(words[0]); rest = e(' '.join(words[1:]))
cols = ['#18b48f', a.accent, '#0b2fae', '#0b1020'] if a.accent=='#1240e0' else [a.accent, '#18b48f', '#0a5a47', '#0b1020']
cards = ''.join(f"<div class='k' style='border-left-color:{cols[i%4]}'><small>{e(f.split('|')[0])}</small><b>{e('|'.join(f.split('|')[1:]))}</b></div>" for i, f in enumerate(a.fact[:4]))
size = 98 if len(a.title) < 16 else 80 if len(a.title) < 30 else 64
page = f"""<!doctype html><html><head><meta charset='utf-8'><style>
*{{margin:0;box-sizing:border-box}}body{{width:1280px;height:720px;background:#f3f0e8;font-family:"DejaVu Sans",Arial,sans-serif;color:#0b1020;position:relative;overflow:hidden}}
.blob{{position:absolute;left:-140px;bottom:-200px;width:620px;height:620px;border-radius:50%;background:#e3ddcc}}
.brand{{position:absolute;left:72px;top:58px;display:flex;align-items:center;gap:12px;font-weight:700;font-size:28px}}.brand b{{display:grid;place-items:center;width:42px;height:42px;border-radius:11px;background:#0b1020;color:#fff;font-size:20px}}
.kick{{position:absolute;left:72px;top:168px;font-size:22px;letter-spacing:4px;font-weight:700;color:{a.accent}}}
h1{{position:absolute;left:72px;top:206px;font-size:{size}px;line-height:1.04;font-weight:800;letter-spacing:-2.5px;width:640px}}h1 u{{text-decoration:none;background:linear-gradient(transparent 62%,#ffd45c 62%)}}
.sub{{position:absolute;left:72px;top:500px;font-size:28px;color:#4a5368;width:560px;line-height:1.35}}
.cta{{position:absolute;left:72px;top:604px;background:#0b1020;color:#fff;font-size:24px;font-weight:700;padding:14px 26px;border-radius:12px}}
.facts{{position:absolute;right:70px;top:120px;width:500px;display:grid;gap:18px}}
.k{{background:#fff;border-radius:16px;border-left:12px solid;padding:18px 24px}}.k small{{display:block;font-size:20px;color:#7b8399;font-weight:700;margin-bottom:4px}}.k b{{font-size:38px;letter-spacing:-1px}}
.url{{position:absolute;right:72px;bottom:30px;font-size:20px;color:#7b8399}}</style></head><body><div class='blob'></div>
<div class='brand'><b>{e(a.mark)}</b>{e(a.brand)}</div><div class='kick'>{e(a.kicker)}</div><h1><u>{hi}</u> {rest}</h1><div class='sub'>{e(a.sub)}</div><div class='cta'>{e(a.cta)}</div>
<div class='facts'>{cards}</div><div class='url'>{e(a.url)}</div></body></html>"""
from playwright.sync_api import sync_playwright
from PIL import Image
d = tempfile.mkdtemp(); f = os.path.join(d, 't.html'); open(f, 'w').write(page)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1280, 'height': 720}); pg.goto('file://' + f); pg.screenshot(path=os.path.join(d, 't.png')); b.close()
Image.open(os.path.join(d, 't.png')).convert('RGB').save(a.out, quality=86, optimize=True, progressive=True); print('wrote', a.out)
