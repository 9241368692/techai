# SEO + AEO + GEO playbook (every article, every blog)

Goal: each article should rank for one clear search query on Google/Bing (SEO), be the short answer Google AI Overviews, ChatGPT, Perplexity and Gemini quote (AEO/GEO), and stay honest. Nobody can guarantee position 1; we give each post the best chance and measure. Never invent facts, numbers or reviews to rank.

Deeper reading when needed: `docs/skills/ai-seo/SKILL.md` (AEO/GEO), `docs/skills/seo-audit/SKILL.md` (on-page), `docs/skills/schema/SKILL.md` (structured data).

> Two tracks (India vs Global): see docs/seo-split-and-blogger-plan.md. The `"audience"` field in blogger/network.json decides which one applies.

## 1. Keyword research (before writing)
1. Read today's file in `docs/keyword-plan/` (written each night by the SEO agent) and prefer a topic listed there for your blog, if it is still unused.
2. Otherwise: web-search the topic like the blog's reader would. Check `"audience"` in `blogger/network.json`: "india" blogs search like an Indian reader (English plus Hinglish words such as "kaise", "free", "online", "apply", "fees", "2026"); "global" blogs search like a US reader (US English only, no Hinglish, topics with high advertiser value for the US, UK, Canada and Australia). Note: the exact phrases in the top results' titles, "People also ask" style questions, related searches.
3. Pick ONE primary keyword: a specific long-tail phrase with clear intent that big sites answer badly or too generally (example: "ncs portal registration free" beats "government jobs"). Pick 3-8 secondary keywords / question variants.
4. Check what already ranks: open the top 3 results, list what they miss (Indian context, official steps, fees, dates, scam warnings). Your article must cover those gaps.
5. Check our own blog (posts/ and posts/archive/) so you do not target a keyword we already target (no cannibalisation).

## 2. Header fields (add to the post's JSON header line)
`"keyword":"<primary>"`, `"keywords":["<secondary>",...]`, `"meta":"<120-160 character description with the primary keyword, written for a human>"`.

## 3. On-page rules
- Title 40-70 characters, primary keyword near the start (Blogger builds the URL from the title, so the keyword lands in the URL). Add the year only if the content is time-bound.
- First paragraph = the answer (AEO): `<p><b>In one line:</b> ...</p>`, 40-60 words, contains the primary keyword, answers the query fully on its own.
- Use `<h2>` for sections (never `<h1>`; the theme prints the title). At least 4 H2; at least one H2 contains the primary keyword or a close variant. Write H2s as the questions people search where natural.
- 700-1600 words. Short paragraphs, one table or numbered list, plain words.
- GEO: name the official bodies/products exactly (entities), give specific numbers with their source and date, quote nothing you cannot link. Statistics and citations make AI engines cite us.
- "Questions people ask" (an H2): 3-5 questions ending with `?`, each as `<p><b>Question?</b><br/>answer</p>`, each answered in 2-3 sentences, matching real searches.
- Add FAQ structured data at the very end of the body, same questions and answers as the visible FAQ:
  `<script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage","mainEntity":[{"@type":"Question","name":"...","acceptedAnswer":{"@type":"Answer","text":"..."}}]}</script>`
- Links: at least 2 links to official sources; at least 1 internal link to a related post or trust page on the same blog (and, when relevant, 1 to a sister blog in the network). Descriptive anchor text, never "click here".
- Image: file name and alt text contain the primary keyword in natural words.
- E-E-A-T: "Facts checked on <date>" line, Sources list, no exaggerated claims, no keyword stuffing (primary keyword density under 2.5%).

## 3b. Human voice
Run the Humanizer pass (`docs/network-daily-playbook.md`, skill in `docs/skills/humanizer/`) before the check. People-first writing is also what Google's core updates reward.

## 4. Check before publishing
Run `python3 scripts/seo-check.py posts/<file>.html` (or the drafts path). Fix every FAIL. Fix WARNs when it does not make the article worse for readers. Mention remaining WARNs in the final message.

## 5. After publishing
The SEO agent (nightly) re-checks today's posts, improves text only (never images, never titles of published posts), and writes tomorrow's keyword plan. Owner tasks for ranking that Claude cannot do: verify each blog in Google Search Console and Bing Webmaster Tools and submit `<blog>/sitemap.xml`.
