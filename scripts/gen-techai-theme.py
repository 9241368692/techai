# TechAI's own theme: builds themes/techai.xml (Blogger) and themes/techai-preview.html (static preview) from one design.
import json, math, html
css = open('themes/techai.css').read()
net = json.load(open('blogger/network.json'))
X = lambda s: html.escape(s, quote=True)
LOGO = "<svg viewBox='0 0 40 40' aria-hidden='true'><rect width='40' height='40' rx='10' fill='#1240e0'/><g stroke='#fff' stroke-width='2' fill='none' opacity='.55'><path d='M12 13 20 20 28 13M12 27 20 20 28 27'/></g><g fill='#fff'><circle cx='12' cy='13' r='3'/><circle cx='28' cy='13' r='3'/><circle cx='12' cy='27' r='3'/><circle cx='28' cy='27' r='3'/><circle cx='20' cy='20' r='4.2'/></g></svg>"
FAMS = [('GPT','OpenAI','#10a37f'),('Gemini','Google','#4285f4'),('Claude','Anthropic','#c96442'),('Llama','Meta','#0866ff'),('Mistral','Mistral AI','#f97316'),('DeepSeek','DeepSeek','#4d6bfe'),('Qwen','Alibaba','#7c3aed'),('Grok','xAI','#334155'),('Sarvam','India','#e11d48')]
# hero "model map": hub in the middle, families on a ring
cx, cy, R = 210, 170, 128
nodes, lines = [], []
for i,(n,m,c) in enumerate(FAMS):
    a = -math.pi/2 + i*2*math.pi/len(FAMS)
    x, y = cx + R*math.cos(a), cy + R*math.sin(a)
    lines.append(f"<line x1='{cx}' y1='{cy}' x2='{x:.0f}' y2='{y:.0f}'/>")
    anchor = 'middle'; ty = y+34 if math.sin(a) > .3 else y-24
    nodes.append(f"<g><circle cx='{x:.0f}' cy='{y:.0f}' r='17' fill='{c}'/><text x='{x:.0f}' y='{y+4:.0f}' text-anchor='middle' font-size='11' font-weight='700' fill='#fff'>{n[:2]}</text><text x='{x:.0f}' y='{ty:.0f}' text-anchor='{anchor}' font-size='12' class='nl'>{n}</text></g>")
MAP = (f"<svg class='map' viewBox='0 0 420 340' role='img' aria-label='AI model families covered by TechAI'>"
       f"<circle cx='{cx}' cy='{cy}' r='{R}' class='ring'/><circle cx='{cx}' cy='{cy}' r='70' class='ring2'/>"
       f"<g class='spokes'>{''.join(lines)}</g>"
       f"<circle cx='{cx}' cy='{cy}' r='34' fill='#1240e0'/><text x='{cx}' y='{cy+5}' text-anchor='middle' font-family='Space Grotesk,Inter,sans-serif' font-size='15' font-weight='700' fill='#fff'>TechAI</text>"
       f"{''.join(nodes)}</svg>")
SECS = [('New','New Releases','Models that just launched, and what changed'),('Gd','Model Guides','One clear page per model, kept current'),('vs','Comparisons','Two or three models, side by side'),('★','Best For','The right model for writing, coding, study'),('₹','Free & Pricing','Free tiers, limits and paid plans'),('→','How To','Step by step: keys, apps and setup')]
def lab_url(t, blogger):
    q = t.replace('&','%26').replace(' ','%20')
    return f"expr:href='data:blog.homepageUrl + &quot;search/label/{q}&quot;'" if blogger else f"href='#'"
def sec_cards(blogger): return ''.join(f"<a class='sec' {lab_url(t,blogger)}><i>{X(g)}</i><div><b>{X(t)}</b><span>{X(d)}</span></div></a>" for g,t,d in SECS)
FAMHTML = ''.join(f"<span class='fam'><b style='background:{c}'>{n[:2]}</b>{X(n)} <small style='color:var(--mut)'>· {X(m)}</small></span>" for n,m,c in FAMS)
MENU = [('New Releases',1),('Model Guides',1),('Comparisons',1),('Free & Pricing',1),('About',0)]
def menu(blogger):
    out=[]
    for t,is_label in MENU:
        if blogger: href = f"expr:href='data:blog.homepageUrl + &quot;{'search/label/'+t.replace('&','%26').replace(' ','%20') if is_label else 'p/about.html'}&quot;'"
        else: href = "href='#'"
        out.append(f"<li><a {href}>{X(t)}</a></li>")
    return ''.join(out)
hub = next(b for b in net['blogs'] if b['key']=='techai')
others = [b for b in net['blogs'] if b['key']!='techai']
SHORT = {'techai':'TechAI','jobs':'WFHJobs','ecommerce':'ShopSmart','education':'SkillUp','marketing':'GrowOnline','cyber':'SafeOnline','cloud':'HostSmart'}
NETLIST = ''.join(f"<li><a href='{X(b['url'])}'>{X(SHORT[b['key']])}</a></li>" for b in others)
HERO_TEXT = ("<h1>AI models, <span>explained simply.</span></h1>"
             "<p>Which new model just launched, what each one is good at, what it costs, and which one you should use. Every fact is checked on the maker&#8217;s official page.</p>")
def page_links(blogger):
    items=[('About','about'),('Contact','contact'),('Privacy Policy','privacy-policy'),('Disclaimer','disclaimer'),('Terms of Use','terms-of-use')]
    return ''.join(f"<li><a {('expr:href=' + chr(39) + 'data:blog.homepageUrl + &quot;p/'+s+'.html&quot;' + chr(39)) if blogger else 'href=#'}>{t}</a></li>" for t,s in items)

# ---------- Blogger theme ----------
xml = f"""<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE html>
<html b:css='false' b:defaultwidgetversion='2' b:layoutsVersion='3' b:responsive='true' b:templateVersion='2.0.0' expr:dir='data:blog.languageDirection' lang='en' xmlns='http://www.w3.org/1999/xhtml' xmlns:b='http://www.google.com/2005/gml/b' xmlns:data='http://www.google.com/2005/gml/data' xmlns:expr='http://www.google.com/2005/gml/expr'>
<head>
<meta content='width=device-width, initial-scale=1' name='viewport'/>
<meta content='fx-v1' name='theme-build'/>
<b:include data='blog' name='all-head-content'/>
<title><b:if cond='data:view.isHomepage'><data:blog.title.escaped/> | AI models explained simply<b:else/><data:view.title.escaped/> | <data:blog.title.escaped/></b:if></title>
<link href='https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&amp;family=Inter:wght@400;500;600&amp;display=swap' rel='stylesheet'/>
<b:skin><![CDATA[{css}]]></b:skin>
<script>//<![CDATA[
(function(){{var K='techai-theme',d=document.documentElement;function set(m){{if(m==='dark')d.setAttribute('data-theme','dark');else d.removeAttribute('data-theme');}}
try{{set(localStorage.getItem(K));}}catch(e){{}}
document.addEventListener('click',function(e){{var h=document.querySelector('header.top');if(!h)return;var b=e.target.closest&&e.target.closest('.burger');if(b){{var o=h.classList.toggle('nav-open');b.setAttribute('aria-expanded',o?'true':'false');b.setAttribute('aria-label',o?'Close menu':'Open menu');return;}}if(h.classList.contains('nav-open')&&e.target.closest&&(e.target.closest('.menu a')||!e.target.closest('header.top'))){{h.classList.remove('nav-open');var x=h.querySelector('.burger');if(x){{x.setAttribute('aria-expanded','false');x.setAttribute('aria-label','Open menu');}}}}}});
document.addEventListener('keydown',function(e){{if(e.key==='Escape'){{var h=document.querySelector('header.top');if(h)h.classList.remove('nav-open');}}}});
(function(){{var rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;function init(){{var bar=document.createElement('div');bar.className='fxbar';document.body.appendChild(bar);var tk=0;function sp(){{tk=0;var d=document.documentElement,m=d.scrollHeight-d.clientHeight;bar.style.transform='scaleX('+(m>0?d.scrollTop/m:0)+')'}}addEventListener('scroll',function(){{if(!tk){{tk=1;requestAnimationFrame(sp)}}}},{{passive:true}});sp();document.addEventListener('pointermove',function(e){{var c=e.target.closest&&e.target.closest('.card,.sec');if(c){{var r=c.getBoundingClientRect();c.style.setProperty('--mx',(e.clientX-r.left)+'px');c.style.setProperty('--my',(e.clientY-r.top)+'px')}}}},{{passive:true}});document.addEventListener('pointerdown',function(e){{var b=e.target.closest&&e.target.closest('.btn');if(!b||rm)return;var r=b.getBoundingClientRect(),s=Math.max(r.width,r.height),x=document.createElement('span');x.className='rip';x.style.cssText='width:'+s+'px;height:'+s+'px;left:'+(e.clientX-r.left-s/2)+'px;top:'+(e.clientY-r.top-s/2)+'px';b.appendChild(x);setTimeout(function(){{x.remove()}},650)}});var hs=document.querySelectorAll('.head');if('IntersectionObserver' in window){{var o=new IntersectionObserver(function(es){{es.forEach(function(e){{if(e.isIntersecting){{e.target.classList.add('on');o.unobserve(e.target)}}}})}});for(var i=0;i<hs.length;i++)o.observe(hs[i])}}else for(var k=0;k<hs.length;k++)hs[k].classList.add('on');if(rm)return;var h=document.querySelector('.hero');if(!h||!h.getContext&&!document.createElement('canvas').getContext)return;var cv=document.createElement('canvas');cv.className='fxc';cv.setAttribute('aria-hidden','true');h.insertBefore(cv,h.firstChild);var cx=cv.getContext('2d'),W,H,dpr=Math.min(window.devicePixelRatio||1,2),ps=[],col=getComputedStyle(h).getPropertyValue('--co').trim()||'#888',vis=true,mx=-999,my=-999;function rs(){{W=h.clientWidth;H=h.clientHeight;cv.width=W*dpr;cv.height=H*dpr;cx.setTransform(dpr,0,0,dpr,0,0);var n=Math.round(Math.min(70,W*H/16000));ps=[];for(var i=0;i<n;i++)ps.push({{x:Math.random()*W,y:Math.random()*H,vx:(Math.random()-.5)*.35,vy:(Math.random()-.5)*.35,r:Math.random()*1.8+.6}})}}rs();addEventListener('resize',rs);h.addEventListener('pointermove',function(e){{var r=h.getBoundingClientRect();mx=e.clientX-r.left;my=e.clientY-r.top}});h.addEventListener('pointerleave',function(){{mx=my=-999}});if('IntersectionObserver' in window)new IntersectionObserver(function(es){{vis=es[0].isIntersecting}}).observe(h);function fr(){{requestAnimationFrame(fr);if(!vis||document.hidden)return;cx.clearRect(0,0,W,H);cx.fillStyle=col;cx.strokeStyle=col;for(var i=0;i<ps.length;i++){{var p=ps[i];p.x+=p.vx;p.y+=p.vy;if(p.x<0||p.x>W)p.vx*=-1;if(p.y<0||p.y>H)p.vy*=-1;var dx=p.x-mx,dy=p.y-my,dd=dx*dx+dy*dy;if(dd<12000){{p.x+=dx/90;p.y+=dy/90}}cx.globalAlpha=.8;cx.beginPath();cx.arc(p.x,p.y,p.r,0,6.283);cx.fill();for(var j=i+1;j<ps.length;j++){{var q=ps[j],a=p.x-q.x,b=p.y-q.y,d=a*a+b*b;if(d<11000){{cx.globalAlpha=(1-d/11000)*.35;cx.lineWidth=.8;cx.beginPath();cx.moveTo(p.x,p.y);cx.lineTo(q.x,q.y);cx.stroke()}}}}}}}}fr()}}if(document.readyState!=='loading')init();else document.addEventListener('DOMContentLoaded',init)}})();
(function(){{var mm=function(q){{return window.matchMedia&&matchMedia(q).matches}},rm=mm('(prefers-reduced-motion: reduce)'),fine=mm('(hover: hover) and (pointer: fine)');function init(){{if(rm)return;if('IntersectionObserver' in window){{var io=new IntersectionObserver(function(es){{es.forEach(function(e){{if(e.isIntersecting){{var t=e.target;t.classList.add('in');io.unobserve(t);setTimeout(function(){{t.classList.remove('rv','in');t.style.transitionDelay=''}},800)}}}})}},{{rootMargin:'0px 0px -8% 0px'}});var els=document.querySelectorAll('.card,.sec,.fam');for(var i=0;i<els.length;i++){{var el=els[i];if(el.getBoundingClientRect().top<window.innerHeight)continue;el.classList.add('rv');el.style.transitionDelay=(i%3)*90+'ms';io.observe(el)}}}}if(!fine)return;var ts=document.querySelectorAll('.card,.sec');for(var j=0;j<ts.length;j++){{(function(el){{el.addEventListener('pointermove',function(e){{var r=el.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;el.style.transform='perspective(800px) rotateX('+(-y*9)+'deg) rotateY('+(x*11)+'deg) translateY(-4px)'}});el.addEventListener('pointerleave',function(){{el.style.transform=''}})}})(ts[j])}}var m=document.querySelector('.hero .map'),h=document.querySelector('.hero');if(m&&h){{h.addEventListener('pointermove',function(e){{var r=h.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;m.classList.add('t3d');m.style.transform='rotateX('+(-y*18)+'deg) rotateY('+(x*24)+'deg)'}});h.addEventListener('pointerleave',function(){{m.style.transform='';m.classList.remove('t3d')}})}}}}if(document.readyState!=='loading')init();else document.addEventListener('DOMContentLoaded',init)}})();
(function(){{function t(){{var n=document.querySelectorAll('time.ago[datetime]');for(var i=0;i<n.length;i++){{var e=n[i],d=new Date(e.getAttribute('datetime'));if(isNaN(d))continue;var s=Math.floor((Date.now()-d.getTime())/1000),o=null,k;if(s<0)s=0;if(s<60)o='Posted just now';else if(s<3600)o='Posted '+Math.floor(s/60)+' min ago';else if(s<86400)o='Posted '+Math.floor(s/3600)+' hr ago';else if(s<2592000){{k=Math.floor(s/86400);o='Posted '+k+(k===1?' day':' days')+' ago';}}if(o){{e.textContent=o;e.title=d.toLocaleString();}}}}}}document.addEventListener('DOMContentLoaded',function(){{t();setInterval(t,60000);}});}})();
document.addEventListener('click',function(e){{var t=e.target.closest&&e.target.closest('.foot .ContactForm h3');if(t){{var f=t.closest('.foot');if(f)f.classList.toggle('cf-open');t.parentNode.classList.toggle('open');}}}});if(/\/p\/contact/.test(location.pathname)){{document.addEventListener('DOMContentLoaded',function(){{var c=document.querySelector('.foot .ContactForm'),b=document.querySelector('.post-body');if(c&&b){{c.classList.add('cf-page');b.appendChild(c);}}else if(c){{c.classList.add('open');var f=document.querySelector('.foot');if(f)f.classList.add('cf-open');}}}});}}
document.addEventListener('click',function(e){{var b=e.target.closest&&e.target.closest('.mode');if(!b)return;var m=d.getAttribute('data-theme')==='dark'?'light':'dark';set(m);try{{localStorage.setItem(K,m);}}catch(x){{}}b.setAttribute('aria-label',m==='dark'?'Switch to light mode':'Switch to dark mode');}});}})();
//]]></script>

</head>
<body>
<header class='top'><div class='wrap'>
<b:section id='header' maxwidgets='1' showaddelement='false'>
<b:widget id='Header1' locked='true' title='TechAI' type='Header' version='2' visible='true'>
<b:includable id='main'><a class='brand' expr:href='data:blog.homepageUrl'>{LOGO}<span>Tech<em>AI</em></span></a></b:includable>
</b:widget>
</b:section>
<ul class='menu'>{menu(True)}</ul>
<form class='search' expr:action='data:blog.searchUrl' method='get' role='search'><input aria-label='Search TechAI' name='q' placeholder='Search models…' type='search'/></form><button aria-expanded='false' aria-label='Open menu' class='burger' type='button'><span></span><span></span><span></span></button><button aria-label='Switch to dark mode' class='mode' type='button'><svg aria-hidden='true' class='moon' fill='none' stroke='currentColor' stroke-linecap='round' stroke-linejoin='round' stroke-width='2' viewBox='0 0 24 24'><path d='M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'/></svg><svg aria-hidden='true' class='sun' fill='none' stroke='currentColor' stroke-linecap='round' stroke-width='2' viewBox='0 0 24 24'><circle cx='12' cy='12' r='4'/><path d='M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4'/></svg></button>
</div></header>
<b:if cond='data:view.isHomepage'>
<section class='hero'><div class='wrap'><div>{HERO_TEXT}<div class='cta'><a class='btn' expr:href='data:blog.homepageUrl + &quot;search/label/Model%20Guides&quot;'>Browse model guides</a><a class='btn ghost' expr:href='data:blog.homepageUrl + &quot;search/label/New%20Releases&quot;'>What&#8217;s new</a></div></div>{MAP}</div></section>
<section class='band'><div class='wrap'><div class='head'><h2>Find what you need</h2></div><div class='secs'>{sec_cards(True)}</div></div></section>
</b:if>
<main id='main'>
<b:section id='content' showaddelement='false'>
<b:widget id='Blog1' locked='true' title='Blog Posts' type='Blog' version='2' visible='true'>
<b:includable id='main'>
<b:if cond='data:view.isMultipleItems'>
<section class='band zone'><div class='wrap'>
<div class='head'><h2><b:if cond='data:view.isHomepage'>Latest articles<b:else/><data:view.title/></b:if></h2></div>
<b:if cond='data:posts.size == 0'><p class='empty'>The first articles are on the way. Meanwhile, read <a expr:href='data:blog.homepageUrl + &quot;p/about.html&quot;'>what TechAI covers</a>.</p></b:if>
<div class='grid'>
<b:loop values='data:posts' var='post'>
<article class='card'>
<a class='thumb' expr:href='data:post.url'><b:if cond='data:post.featuredImage'><img expr:alt='data:post.title' expr:src='resizeImage(data:post.featuredImage, 640, &quot;16:9&quot;)' loading='lazy'/><b:else/><span>TechAI</span></b:if></a>
<div class='pad'>
<b:if cond='data:post.labels'><a class='lab' expr:href='data:post.labels.first.url'><data:post.labels.first.name/></a></b:if>
<h3><a expr:href='data:post.url'><data:post.title/></a></h3>
<p><data:post.snippets.short/></p>
<time class='ago' expr:datetime='data:post.timestampValue'><data:post.date/></time>
</div>
</article>
</b:loop>
</div>
<div class='pager'><b:if cond='data:newerPageUrl'><a expr:href='data:newerPageUrl'>&#8592; Newer</a><b:else/><span/></b:if><b:if cond='data:olderPageUrl'><a expr:href='data:olderPageUrl'>Older &#8594;</a></b:if></div>
</div></section>
<b:else/>
<div class='wrap'>
<b:loop values='data:posts' var='post'>
<article class='post'>
<p class='crumbs'><a expr:href='data:blog.homepageUrl'>TechAI</a><b:if cond='data:post.labels'> / <a expr:href='data:post.labels.first.url'><data:post.labels.first.name/></a></b:if></p>
<h1><data:post.title/></h1>
<b:if cond='data:view.isPost'><p class='meta'>By <data:post.author.name/> · <time class='ago' expr:datetime='data:post.timestampValue'><data:post.date/></time></p></b:if>
<div class='post-body'><data:post.body/></div>
<b:if cond='data:view.isPost'><aside class='related'><h2>Keep reading</h2><ul><li><a expr:href='data:blog.homepageUrl + &quot;search/label/Model%20Guides&quot;'>All model guides</a></li><li><a expr:href='data:blog.homepageUrl + &quot;search/label/Comparisons&quot;'>Model comparisons</a></li><li><a expr:href='data:blog.homepageUrl + &quot;search/label/Free%20%26%20Pricing&quot;'>Free tiers and pricing</a></li></ul></aside></b:if>
</article>
</b:loop>
</div>
</b:if>
</b:includable>
</b:widget>
</b:section>
<b:if cond='data:view.isHomepage'>
<section class='band'><div class='wrap'><div class='head'><h2>Models we cover</h2></div><div class='fams'>{FAMHTML}</div></div></section>
</b:if>
</main>
<footer class='foot'><div class='wrap'>
<div class='cols'>
<div><a class='brand' expr:href='data:blog.homepageUrl'>{LOGO}<span>Tech<em>AI</em></span></a><p>AI models explained in plain language: new releases, what each model is good at, prices and free options.</p>
<b:section id='footer' showaddelement='true'><b:widget id='ContactForm1' locked='false' title='Contact us' type='ContactForm' version='2' visible='true'/></b:section></div>
<div><h3>TechAI</h3><ul>{page_links(True)}</ul></div>
<div><h3>Our network</h3><ul>{NETLIST}</ul></div>
</div>
<small>&#169; 2026 TechAI. Facts are checked on official sources; prices and limits change, so always confirm on the maker&#8217;s site.</small>
</div></footer>
</body>
</html>
"""
open('themes/techai.xml','w').write(xml)

# ---------- static preview (same CSS, sample cards) ----------
samples = [('Model Guides','Gemini explained: features, limits and free access'),('Comparisons','GPT vs Claude vs Gemini: which is best for coding?'),('Free & Pricing','Every AI model you can use for free, and the limits')]
cards = ''.join(f"<article class='card'><a class='thumb' href='#'><span>TechAI</span></a><div class='pad'><a class='lab' href='#'>{X(l)}</a><h3><a href='#'>{X(t)}</a></h3><p>Sample card: real articles will appear here once published.</p><time>Coming soon</time></div></article>" for l,t in samples)
pv = f"""<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>
<title>TechAI theme preview</title>
<meta name="claude:search" content="A preview of the TechAI blog's homepage design: a dark hero with a map of AI model families, section cards, sample article cards and a dark footer. It shows how the custom Blogger theme will look before it is uploaded.">
<link href='https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&amp;family=Inter:wght@400;500;600&amp;display=swap' rel='stylesheet'>
<style>{css}.note{{background:#fff7e0;color:#5a4300;text-align:center;font-size:.9rem;padding:.4rem}}</style><script>
(function(){{var K='techai-theme',d=document.documentElement;function set(m){{if(m==='dark')d.setAttribute('data-theme','dark');else d.removeAttribute('data-theme');}}
try{{set(localStorage.getItem(K));}}catch(e){{}}
document.addEventListener('click',function(e){{var h=document.querySelector('header.top');if(!h)return;var b=e.target.closest&&e.target.closest('.burger');if(b){{var o=h.classList.toggle('nav-open');b.setAttribute('aria-expanded',o?'true':'false');b.setAttribute('aria-label',o?'Close menu':'Open menu');return;}}if(h.classList.contains('nav-open')&&e.target.closest&&(e.target.closest('.menu a')||!e.target.closest('header.top'))){{h.classList.remove('nav-open');var x=h.querySelector('.burger');if(x){{x.setAttribute('aria-expanded','false');x.setAttribute('aria-label','Open menu');}}}}}});
document.addEventListener('keydown',function(e){{if(e.key==='Escape'){{var h=document.querySelector('header.top');if(h)h.classList.remove('nav-open');}}}});
(function(){{var rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;function init(){{var bar=document.createElement('div');bar.className='fxbar';document.body.appendChild(bar);var tk=0;function sp(){{tk=0;var d=document.documentElement,m=d.scrollHeight-d.clientHeight;bar.style.transform='scaleX('+(m>0?d.scrollTop/m:0)+')'}}addEventListener('scroll',function(){{if(!tk){{tk=1;requestAnimationFrame(sp)}}}},{{passive:true}});sp();document.addEventListener('pointermove',function(e){{var c=e.target.closest&&e.target.closest('.card,.sec');if(c){{var r=c.getBoundingClientRect();c.style.setProperty('--mx',(e.clientX-r.left)+'px');c.style.setProperty('--my',(e.clientY-r.top)+'px')}}}},{{passive:true}});document.addEventListener('pointerdown',function(e){{var b=e.target.closest&&e.target.closest('.btn');if(!b||rm)return;var r=b.getBoundingClientRect(),s=Math.max(r.width,r.height),x=document.createElement('span');x.className='rip';x.style.cssText='width:'+s+'px;height:'+s+'px;left:'+(e.clientX-r.left-s/2)+'px;top:'+(e.clientY-r.top-s/2)+'px';b.appendChild(x);setTimeout(function(){{x.remove()}},650)}});var hs=document.querySelectorAll('.head');if('IntersectionObserver' in window){{var o=new IntersectionObserver(function(es){{es.forEach(function(e){{if(e.isIntersecting){{e.target.classList.add('on');o.unobserve(e.target)}}}})}});for(var i=0;i<hs.length;i++)o.observe(hs[i])}}else for(var k=0;k<hs.length;k++)hs[k].classList.add('on');if(rm)return;var h=document.querySelector('.hero');if(!h||!h.getContext&&!document.createElement('canvas').getContext)return;var cv=document.createElement('canvas');cv.className='fxc';cv.setAttribute('aria-hidden','true');h.insertBefore(cv,h.firstChild);var cx=cv.getContext('2d'),W,H,dpr=Math.min(window.devicePixelRatio||1,2),ps=[],col=getComputedStyle(h).getPropertyValue('--co').trim()||'#888',vis=true,mx=-999,my=-999;function rs(){{W=h.clientWidth;H=h.clientHeight;cv.width=W*dpr;cv.height=H*dpr;cx.setTransform(dpr,0,0,dpr,0,0);var n=Math.round(Math.min(70,W*H/16000));ps=[];for(var i=0;i<n;i++)ps.push({{x:Math.random()*W,y:Math.random()*H,vx:(Math.random()-.5)*.35,vy:(Math.random()-.5)*.35,r:Math.random()*1.8+.6}})}}rs();addEventListener('resize',rs);h.addEventListener('pointermove',function(e){{var r=h.getBoundingClientRect();mx=e.clientX-r.left;my=e.clientY-r.top}});h.addEventListener('pointerleave',function(){{mx=my=-999}});if('IntersectionObserver' in window)new IntersectionObserver(function(es){{vis=es[0].isIntersecting}}).observe(h);function fr(){{requestAnimationFrame(fr);if(!vis||document.hidden)return;cx.clearRect(0,0,W,H);cx.fillStyle=col;cx.strokeStyle=col;for(var i=0;i<ps.length;i++){{var p=ps[i];p.x+=p.vx;p.y+=p.vy;if(p.x<0||p.x>W)p.vx*=-1;if(p.y<0||p.y>H)p.vy*=-1;var dx=p.x-mx,dy=p.y-my,dd=dx*dx+dy*dy;if(dd<12000){{p.x+=dx/90;p.y+=dy/90}}cx.globalAlpha=.8;cx.beginPath();cx.arc(p.x,p.y,p.r,0,6.283);cx.fill();for(var j=i+1;j<ps.length;j++){{var q=ps[j],a=p.x-q.x,b=p.y-q.y,d=a*a+b*b;if(d<11000){{cx.globalAlpha=(1-d/11000)*.35;cx.lineWidth=.8;cx.beginPath();cx.moveTo(p.x,p.y);cx.lineTo(q.x,q.y);cx.stroke()}}}}}}}}fr()}}if(document.readyState!=='loading')init();else document.addEventListener('DOMContentLoaded',init)}})();
(function(){{var mm=function(q){{return window.matchMedia&&matchMedia(q).matches}},rm=mm('(prefers-reduced-motion: reduce)'),fine=mm('(hover: hover) and (pointer: fine)');function init(){{if(rm)return;if('IntersectionObserver' in window){{var io=new IntersectionObserver(function(es){{es.forEach(function(e){{if(e.isIntersecting){{var t=e.target;t.classList.add('in');io.unobserve(t);setTimeout(function(){{t.classList.remove('rv','in');t.style.transitionDelay=''}},800)}}}})}},{{rootMargin:'0px 0px -8% 0px'}});var els=document.querySelectorAll('.card,.sec,.fam');for(var i=0;i<els.length;i++){{var el=els[i];if(el.getBoundingClientRect().top<window.innerHeight)continue;el.classList.add('rv');el.style.transitionDelay=(i%3)*90+'ms';io.observe(el)}}}}if(!fine)return;var ts=document.querySelectorAll('.card,.sec');for(var j=0;j<ts.length;j++){{(function(el){{el.addEventListener('pointermove',function(e){{var r=el.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;el.style.transform='perspective(800px) rotateX('+(-y*9)+'deg) rotateY('+(x*11)+'deg) translateY(-4px)'}});el.addEventListener('pointerleave',function(){{el.style.transform=''}})}})(ts[j])}}var m=document.querySelector('.hero .map'),h=document.querySelector('.hero');if(m&&h){{h.addEventListener('pointermove',function(e){{var r=h.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;m.classList.add('t3d');m.style.transform='rotateX('+(-y*18)+'deg) rotateY('+(x*24)+'deg)'}});h.addEventListener('pointerleave',function(){{m.style.transform='';m.classList.remove('t3d')}})}}}}if(document.readyState!=='loading')init();else document.addEventListener('DOMContentLoaded',init)}})();
(function(){{function t(){{var n=document.querySelectorAll('time.ago[datetime]');for(var i=0;i<n.length;i++){{var e=n[i],d=new Date(e.getAttribute('datetime'));if(isNaN(d))continue;var s=Math.floor((Date.now()-d.getTime())/1000),o=null,k;if(s<0)s=0;if(s<60)o='Posted just now';else if(s<3600)o='Posted '+Math.floor(s/60)+' min ago';else if(s<86400)o='Posted '+Math.floor(s/3600)+' hr ago';else if(s<2592000){{k=Math.floor(s/86400);o='Posted '+k+(k===1?' day':' days')+' ago';}}if(o){{e.textContent=o;e.title=d.toLocaleString();}}}}}}document.addEventListener('DOMContentLoaded',function(){{t();setInterval(t,60000);}});}})();
document.addEventListener('click',function(e){{var t=e.target.closest&&e.target.closest('.foot .ContactForm h3');if(t){{var f=t.closest('.foot');if(f)f.classList.toggle('cf-open');t.parentNode.classList.toggle('open');}}}});if(/\/p\/contact/.test(location.pathname)){{document.addEventListener('DOMContentLoaded',function(){{var c=document.querySelector('.foot .ContactForm'),b=document.querySelector('.post-body');if(c&&b){{c.classList.add('cf-page');b.appendChild(c);}}else if(c){{c.classList.add('open');var f=document.querySelector('.foot');if(f)f.classList.add('cf-open');}}}});}}
document.addEventListener('click',function(e){{var b=e.target.closest&&e.target.closest('.mode');if(!b)return;var m=d.getAttribute('data-theme')==='dark'?'light':'dark';set(m);try{{localStorage.setItem(K,m);}}catch(x){{}}b.setAttribute('aria-label',m==='dark'?'Switch to light mode':'Switch to dark mode');}});}})();
</script></head><body>
<div class='note'>Preview of the TechAI homepage. Article cards below are samples.</div>
<header class='top'><div class='wrap'><a class='brand' href='#'>{LOGO}<span>Tech<em>AI</em></span></a><ul class='menu'>{menu(False)}</ul><form class='search' onsubmit='return false'><input aria-label='Search' placeholder='Search models…' type='search'></form><button aria-expanded='false' aria-label='Open menu' class='burger' type='button'><span></span><span></span><span></span></button><button aria-label='Switch to dark mode' class='mode' type='button'><svg aria-hidden='true' class='moon' fill='none' stroke='currentColor' stroke-linecap='round' stroke-linejoin='round' stroke-width='2' viewBox='0 0 24 24'><path d='M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'/></svg><svg aria-hidden='true' class='sun' fill='none' stroke='currentColor' stroke-linecap='round' stroke-width='2' viewBox='0 0 24 24'><circle cx='12' cy='12' r='4'/><path d='M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4'/></svg></button></div></header>
<section class='hero'><div class='wrap'><div>{HERO_TEXT}<div class='cta'><a class='btn' href='#'>Browse model guides</a><a class='btn ghost' href='#'>What&#8217;s new</a></div></div>{MAP}</div></section>
<section class='band'><div class='wrap'><div class='head'><h2>Find what you need</h2></div><div class='secs'>{sec_cards(False)}</div></div></section>
<section class='band zone'><div class='wrap'><div class='head'><h2>Latest articles</h2></div><div class='grid'>{cards}</div></div></section>
<section class='band'><div class='wrap'><div class='head'><h2>Models we cover</h2></div><div class='fams'>{FAMHTML}</div></div></section>
<footer class='foot'><div class='wrap'><div class='cols'><div><a class='brand' href='#'>{LOGO}<span>Tech<em>AI</em></span></a><p>AI models explained in plain language: new releases, what each model is good at, prices and free options.</p></div><div><h3>TechAI</h3><ul>{page_links(False)}</ul></div><div><h3>Our network</h3><ul>{NETLIST}</ul></div></div><small>&#169; 2026 TechAI. Facts are checked on official sources; prices and limits change.</small></div></footer>
</body></html>"""
open('themes/techai-preview.html','w').write(pv)
print('ok')
