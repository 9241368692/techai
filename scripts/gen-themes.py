# Generates one Blogger theme per blog in blogger/network.json -> themes/<key>.xml (same design, own colour, network links).
import json, html
net = json.load(open('blogger/network.json'))
CSS = """
:root{--bg:#fff;--fg:#14181f;--muted:#4a5568;--line:#d9dee7;--brand:BRAND;--brand-fg:#fff;--soft:#f3f6fb;--focus:#d97706}
@media(prefers-color-scheme:dark){:root{--bg:#0e1116;--fg:#e8ecf3;--muted:#a3adbd;--line:#2a3140;--soft:#161b24}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font:clamp(1rem,.95rem + .25vw,1.1rem)/1.65 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans Devanagari",sans-serif;color:var(--fg);background:var(--bg)}
a{color:var(--brand);text-underline-offset:.18em}
@media(prefers-color-scheme:dark){a{color:#8fb8ff}}
a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.wrap{max-width:68rem;margin:0 auto;padding:0 1rem}
header.site{border-bottom:3px solid var(--brand);background:var(--bg)}
.bar{display:flex;flex-wrap:wrap;gap:.75rem 1.25rem;align-items:center;justify-content:space-between;padding:.8rem 0}
.brand{font-weight:800;font-size:1.35rem;color:var(--fg);text-decoration:none}.brand span{color:var(--brand)}
.tagline{color:var(--muted);font-size:.9rem;margin:0}
form.search{display:flex;gap:.4rem}form.search input{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:.4rem;padding:.45rem .7rem;min-height:42px;width:12rem}
button,.btn{font:inherit;background:var(--brand);color:var(--brand-fg);border:0;border-radius:.4rem;padding:.5rem 1rem;min-height:42px;cursor:pointer;text-decoration:none;display:inline-block}
nav.net ul,footer ul{list-style:none;display:flex;flex-wrap:wrap;gap:.2rem 1rem;margin:0;padding:0 0 .6rem}
nav.net a{display:inline-block;padding:.35rem .2rem;font-size:.95rem;text-decoration:none;color:var(--muted)}nav.net a.here{color:var(--brand);font-weight:700;border-bottom:2px solid var(--brand)}
main{padding:1.5rem 0 3rem;min-height:60vh}
h1{font-size:clamp(1.6rem,1.3rem + 1.6vw,2.4rem);line-height:1.2;margin:.2rem 0 .8rem}
h2{font-size:clamp(1.25rem,1.1rem + .8vw,1.6rem);line-height:1.3;margin:2rem 0 .6rem}
.grid{display:grid;gap:1.25rem;grid-template-columns:repeat(auto-fill,minmax(17rem,1fr))}
.card{border:1px solid var(--line);border-radius:.6rem;overflow:hidden;background:var(--soft);display:flex;flex-direction:column}
.card img{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover}
.card .pad{padding:.9rem 1rem 1.1rem}.card h2{margin:.3rem 0 .4rem;font-size:1.15rem;line-height:1.35}.card h2 a{color:var(--fg);text-decoration:none}.card h2 a:hover{color:var(--brand)}
.card p{margin:.4rem 0 0;color:var(--muted);font-size:.95rem}
.meta{color:var(--muted);font-size:.9rem}.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:.05rem .65rem;font-size:.8rem;color:var(--muted);text-decoration:none;margin:0 .3rem .3rem 0}

.hero{background:var(--brand);color:#fff;border-radius:.8rem;padding:clamp(1.4rem,4vw,2.6rem);margin:0 0 1.5rem}
.hero h1{color:#fff;font-size:clamp(1.9rem,1.4rem + 2.4vw,3rem);margin:0 0 .6rem;letter-spacing:-.02em}
.hero p{max-width:44rem;margin:0 0 1.1rem;opacity:.95}
.chips{display:flex;flex-wrap:wrap;gap:.45rem}.chip{background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:.2rem .75rem;font-size:.88rem}
.secs{display:grid;gap:.8rem;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));margin:0 0 2rem}
.sec-card{display:block;border:1px solid var(--line);border-radius:.6rem;padding:.9rem 1rem;text-decoration:none;color:var(--fg);background:var(--bg)}
.sec-card:hover{border-color:var(--brand)}.sec-card b{display:block;color:var(--brand);font-size:1.05rem}.sec-card span{color:var(--muted);font-size:.92rem}
h2.sec{font-size:1.4rem;margin:0 0 1rem}.empty{background:var(--soft);border:1px dashed var(--line);border-radius:.6rem;padding:1rem 1.1rem;color:var(--muted)}
.intro{background:var(--soft);border-left:4px solid var(--brand);padding:.9rem 1.1rem;border-radius:.3rem;margin:0 0 1.5rem}
article.post{max-width:44rem;margin:0 auto}article.post img{max-width:100%;height:auto}
article.post p,article.post li{max-width:70ch}
article.post table{border-collapse:collapse;width:100%;overflow-x:auto;display:block}article.post td,article.post th{border:1px solid var(--line);padding:.4rem .6rem}
.crumbs{font-size:.9rem;color:var(--muted)}.crumbs a{color:inherit}
.pager{display:flex;justify-content:space-between;margin:2rem 0 0}
.related{margin:2.5rem 0 0;padding:1rem 1.1rem;border:1px solid var(--line);border-radius:.6rem;background:var(--soft)}.related h2{margin:0 0 .5rem;font-size:1.1rem}
footer.site{border-top:1px solid var(--line);background:var(--soft);padding:1.5rem 0;color:var(--muted);font-size:.92rem}
footer h3{font-size:1rem;color:var(--fg);margin:1rem 0 .4rem}
.ContactForm{max-width:30rem}.contact-form-name,.contact-form-email,.contact-form-email-message{width:100%;font:inherit;padding:.45rem .6rem;border:1px solid var(--line);border-radius:.4rem;background:var(--bg);color:var(--fg);margin:.2rem 0 .6rem}
.contact-form-button-submit{font:inherit;background:var(--brand);color:#fff;border:0;border-radius:.4rem;padding:.5rem 1rem;cursor:pointer}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
"""
def x(s): return html.escape(s, quote=True)
for b in net['blogs']:
    others = net['blogs']
    netlinks = ''.join(
        f"<li><a class='{'here' if o['key']==b['key'] else ''}' href='{x(o['url'])}'>{x(o['short'])}</a></li>" for o in others)
    related = ''.join(f"<li><a href='{x(o['url'])}'>{x(o['name'])}</a> — {x(o['topic'])}</li>" for o in others if o['key'] != b['key'])
    hub = next(o for o in others if o['key'] == net['hub'])
    if b['key'] == 'techai':
        secs = [('New Releases','Models that just launched, and what changed'),('Model Guides','One clear page per model'),('Comparisons','Two or three models side by side'),('Best For','The right model for writing, coding, study'),('Free &amp; Pricing','Free tiers, limits and plans'),('How To','Step-by-step: keys, apps, setup')]
        fams = ['OpenAI GPT','Google Gemini','Anthropic Claude','Meta Llama','Mistral','DeepSeek','Alibaba Qwen','xAI Grok','Sarvam (India)']
        cards = ''.join(f"<a class='sec-card' expr:href='data:blog.homepageUrl + &quot;search/label/{t.replace('&amp;','%26').replace(' ','%20')}&quot;'><b>{t}</b><span>{d}</span></a>" for t,d in secs)
        chips = ''.join(f"<span class='chip'>{f}</span>" for f in fams)
        HERO = f"<section class='hero'><h1>AI models, explained simply.</h1><p>Which new model just launched, what each one is good at, what it costs, and which one you should use. Every fact checked on the maker's official page.</p><div class='chips'>{chips}</div></section><div class='secs'>{cards}</div>"
    else:
        HERO = f"<div class='intro'><b><data:blog.title/></b>: {x(b['topic'])}. Sourced facts, plain language. Part of the <a href='{x(hub['url'])}p/our-network.html'>TechAI network</a>.</div>"

    xml = f"""<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE html>
<html b:css='false' b:defaultwidgetversion='2' b:layoutsVersion='3' b:responsive='true' b:templateVersion='1.0.0' expr:dir='data:blog.languageDirection' lang='en' xmlns='http://www.w3.org/1999/xhtml' xmlns:b='http://www.google.com/2005/gml/b' xmlns:data='http://www.google.com/2005/gml/data' xmlns:expr='http://www.google.com/2005/gml/expr'>
<head>
<meta content='width=device-width, initial-scale=1' name='viewport'/>
<b:include data='blog' name='all-head-content'/>
<title><b:if cond='data:view.isHomepage'><data:blog.title.escaped/><b:else/><data:view.title.escaped/> | <data:blog.title.escaped/></b:if></title>
<b:skin><![CDATA[{CSS.replace('BRAND', b['color'])}]]></b:skin>
</head>
<body>
<header class='site'><div class='wrap'>
<div class='bar'>
<div>
<b:section id='header' maxwidgets='1' showaddelement='false'>
<b:widget id='Header1' locked='true' title='{x(b['name'])}' type='Header' version='2' visible='true'>
<b:includable id='main'><a class='brand' expr:href='data:blog.homepageUrl'><data:blog.title/></a></b:includable>
</b:widget>
</b:section>
<p class='tagline'>{x(b['topic'][0].upper() + b['topic'][1:])}</p>
</div>
<form class='search' expr:action='data:blog.searchUrl' method='get' role='search'><input aria-label='Search this site' name='q' placeholder='Search…' type='search'/><button type='submit'>Search</button></form>
</div>
<nav aria-label='Network' class='net'><ul>{netlinks}</ul></nav>
</div></header>
<main id='main'><div class='wrap'>
<b:section id='content' showaddelement='false'>
<b:widget id='Blog1' locked='true' title='Blog Posts' type='Blog' version='2' visible='true'>
<b:includable id='main'>
<b:if cond='data:view.isMultipleItems'>
<b:if cond='data:view.isHomepage'>{HERO}</b:if>
<b:if cond='data:view.isHomepage'><h2 class='sec'>Latest articles</h2></b:if>
<b:if cond='data:posts.size == 0'><p class='empty'>The first articles are on the way. Meanwhile, read <a expr:href='data:blog.homepageUrl + &quot;p/about.html&quot;'>what TechAI covers</a>.</p></b:if>
<div class='grid'>
<b:loop values='data:posts' var='post'>
<article class='card'>
<b:if cond='data:post.featuredImage'><a expr:href='data:post.url'><img expr:alt='data:post.title' expr:src='resizeImage(data:post.featuredImage, 640, &quot;16:9&quot;)' loading='lazy'/></a></b:if>
<div class='pad'>
<b:loop values='data:post.labels' var='label'><a class='pill' expr:href='data:label.url'><data:label.name/></a></b:loop>
<h2><a expr:href='data:post.url'><data:post.title/></a></h2>
<div class='meta'><data:post.date/></div>
<p><data:post.snippets.short/></p>
</div>
</article>
</b:loop>
</div>
<div class='pager'>
<b:if cond='data:newerPageUrl'><a class='btn' expr:href='data:newerPageUrl'>← Newer</a><b:else/><span/></b:if>
<b:if cond='data:olderPageUrl'><a class='btn' expr:href='data:olderPageUrl'>Older →</a></b:if>
</div>
<b:else/>
<b:loop values='data:posts' var='post'>
<article class='post'>
<p class='crumbs'><a expr:href='data:blog.homepageUrl'>Home</a></p>
<h1><data:post.title/></h1>
<b:if cond='data:view.isPost'><p class='meta'><data:post.date/> <b:loop values='data:post.labels' var='label'><a class='pill' expr:href='data:label.url'><data:label.name/></a></b:loop></p></b:if>
<div class='post-body'><data:post.body/></div>
<b:if cond='data:view.isPost'><aside class='related'><h2>More from our network</h2><ul>{related}</ul></aside></b:if>
</article>
</b:loop>
</b:if>
</b:includable>
</b:widget>
</b:section>
</div></main>
<footer class='site'><div class='wrap'>
<ul>
<li><a expr:href='data:blog.homepageUrl + &quot;p/about.html&quot;'>About</a></li>
<li><a expr:href='data:blog.homepageUrl + &quot;p/contact.html&quot;'>Contact</a></li>
<li><a expr:href='data:blog.homepageUrl + &quot;p/privacy-policy.html&quot;'>Privacy Policy</a></li>
<li><a expr:href='data:blog.homepageUrl + &quot;p/disclaimer.html&quot;'>Disclaimer</a></li>
<li><a expr:href='data:blog.homepageUrl + &quot;p/terms-of-use.html&quot;'>Terms of Use</a></li>
<li><a href='{x(hub['url'])}p/our-network.html'>Our Network</a></li>
</ul>
<h3>Our network</h3>
<ul>{''.join(f"<li><a href='{x(o['url'])}'>{x(o['name'])}</a></li>" for o in others)}</ul>
<b:section id='footer' showaddelement='true'>
<b:widget id='ContactForm1' locked='false' title='Contact us' type='ContactForm' version='2' visible='true'/>
</b:section>
<p>© 2026 {x(b['name'])}. Hosted on Blogger.</p>
</div></footer>
</body>
</html>
"""
    open(f"themes/{b['key']}.xml", 'w').write(xml)
print('ok')
