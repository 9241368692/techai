"""Poster kit for queued articles (1280x720 JPG).
Use from an empty work folder OUTSIDE the repo:
  npm i @fontsource/<font-slug>      # a headline font NOT yet in docs/poster-style-register.md
  pip install playwright (and `playwright install chromium` if no browser is found)
  python3 my_posters.py              # starts with: exec(open('<repo>/scripts/queue-poster.py').read()), then P(...) calls, then render()
P(slug, *BRAND, font, small_font, css_background, text_colour, accent, headline_html, sub, source_line, (x,y,width,align), headline_px, svg)
Files land in ./poster-out/<slug>-poster.jpg. Open every one with the Read tool: no overlap, no cut text.
"""
import os,sys,asyncio
from playwright.sync_api import sync_playwright
OUT=os.path.abspath('poster-out')+'/'; os.makedirs(OUT,exist_ok=True)
F=os.path.abspath('node_modules/@fontsource')+'/'
S={}
def P(slug,brand,url,font,small,bg,col,acc,head,sub,src,box,size,svg,subcol=None,lh=1.05,foot=None):
    x,y,w,al=box; fid=font.lower().replace(' ','-')
    S[slug]=f'''<html><style>@font-face{{font-family:H;src:url(file://{F}{fid}/files/{fid}-latin-{'700' if font=='Quantico' else '400'}-normal.woff2)}}
*{{margin:0;box-sizing:border-box}}body{{width:1280px;height:720px;overflow:hidden;position:relative;background:{bg};color:{col};font-family:'{small}',sans-serif}}
svg{{position:absolute;inset:0}}.t{{position:absolute;left:{x}px;top:{y}px;width:{w}px;text-align:{al}}}.b{{font-weight:700;font-size:23px;letter-spacing:.06em;margin-bottom:14px;color:{acc}}}
h1{{font:400 {size}px/{lh} H}}h1 i{{font-style:normal;color:{acc}}}.s{{font-size:27px;line-height:1.38;margin-top:20px;color:{subcol or col};font-weight:600}}.f{{position:absolute;font-size:18px;bottom:22px;color:{foot or col};font-weight:600}}</style>
<body><svg width="1280" height="720" viewBox="0 0 1280 720" font-family="'{small}',sans-serif">{svg}</svg><div class="t"><div class="b">{brand}</div><h1>{head}</h1><div class="s">{sub}</div></div><div class="f" style="left:44px">{src}</div><div class="f" style="right:44px">{url}</div></body></html>'''
W=('WORK FROM HOME JOBS','www.wfhjob.in');SH=('SHOP SMART INDIA','shop.wfhjob.in');ED=('SKILL UP INDIA','learn.wfhjob.in');TE=('TECHAI','tech.wfhjob.in');GR=('GROW ONLINE','grow.wfhjob.in');SA=('SAFE ONLINE','safe.wfhjob.in');HO=('HOST SMART','host.wfhjob.in')
def tx(x,y,t,s=24,c='#111',a='middle',w=700,e=''): return f'<text x="{x}" y="{y}" font-size="{s}" fill="{c}" text-anchor="{a}" font-weight="{w}" {e}>{t}</text>'
def rep(f,r): return ''.join(f(i) for i in r)


def render():
    with sync_playwright() as p:
        b=p.chromium.launch(); pg=b.new_page(viewport={'width':1280,'height':720})
        for k,h in S.items():
            open('t.html','w').write(h); pg.goto('file://'+os.path.abspath('t.html')); pg.evaluate('document.fonts.ready'); pg.wait_for_timeout(150)
            assert pg.evaluate("document.fonts.check('40px H')"), 'font missing: '+k
            pg.screenshot(path=OUT+k+'-poster.jpg',type='jpeg',quality=88)
        b.close()
