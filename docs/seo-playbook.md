# SEO + AEO + GEO playbook (every article, every blog)

Goal: each article should rank for one clear search query on Google/Bing (SEO), be the short answer Google AI Overviews, ChatGPT, Perplexity and Gemini quote (AEO/GEO), and stay honest. Nobody can guarantee position 1; we give each post the best chance and measure. Never invent facts, numbers or reviews to rank.

Deeper reading when needed: `docs/skills/ai-seo/SKILL.md` (AEO/GEO), `docs/skills/seo-audit/SKILL.md` (on-page), `docs/skills/schema/SKILL.md` (structured data).

> Two tracks (India vs Global): see docs/seo-split-and-blogger-plan.md. The `"audience"` field in blogger/network.json decides which one applies.


## QUEUE RULE (owner, 30 Dec 2026, afternoon) - overrides the SLOW-DOWN RULE, the FOCUS RULE and every slot table
The owner replaced all blog runs with ONE scheduled run. It wakes daily but publishes only on the dates in the Sheet (31 Dec 2026, then 2, 4, 6 Jan 2027 and every 2 days). On such a day it publishes at most ONE article on EACH of the 7 blogs, taken from the owner's Sheet (https://claude.ai/artifact/GT6R9ZXj4TjgurmewXdd19, sheet `Queue`).
- Sheet `Queue` columns: No | Publish date | Blog key | Blog | Title | Primary keyword | Why now | Official sources | Draft file | Poster | Status | Live link | Notes. Status is one of `Planned`, `Draft ready`, `Published`, `Hold`.
- Draft files: `posts/drafts/queue/<No>-<blog key>-<slug>.html`, complete (humanized, SEO done, FAQ, poster already uploaded). The queue folder is never built into the sites.
- A run publishes only rows with status `Draft ready` and Publish date <= today, oldest first, never more than one per blog, and never on a blog whose last `Published` row in the Queue is less than 2 days old (articles published outside the Queue, up to 30 Dec 2026, do not count). No due row for a blog = publish nothing there. Never publish an unqueued replacement article and never catch up with extra articles.
- Before publishing, re-check the facts that can change (price, fee, date, rule, open or closed) on official pages, using the "HOW TO RE-OPEN OFFICIAL PAGES" steps. Correct or remove what changed; if the main answer no longer holds, set the row to `Hold` with the reason and leave that blog empty for this run.
- To publish: `git mv` the draft to `posts/<today IST>-<slug>.html` (the date in the file name is the publish date), update "Facts checked on", run `scripts/seo-check.py` (zero FAIL), push once for all blogs, wait for the deploy, then set Status `Published` and the Live link.
- **DRAFTING (owner said yes, 30 Dec 2026):** the same scheduled run also writes the `Planned` rows, so the queue never runs dry. After publishing (or on a day with nothing due) it finishes up to 4 drafts, up to 2 on a publishing day, never more. Fewer good ones beat four weak ones.
  - Order: the nearest Publish date first; among equal dates the blog with the fewest `Draft ready` rows.
  - Only write what is already official. If the event has not happened or no official page confirms the main answer, leave the row `Planned` with a short Note and take the next row. If its date has passed and the topic is dead, set `Hold` with the reason. Never predict a result, date, price or Budget announcement.
  - Every draft: official pages opened in this run, a different main question from all published posts and queued drafts, Article format, Humanizer pass, SEO/AEO/GEO section, 700-1,100 useful words, `"slot":"Queue"`, FAQ with matching FAQPage JSON-LD, zero FAIL in `scripts/seo-check.py`. Use a finished file in `posts/drafts/queue/` as the pattern. No search volumes unless a source gives them.
  - Poster: a new design per article with `scripts/queue-poster.py`, checked against `docs/poster-style-register.md`, pushed to techai-assets `img/<slug>-poster.jpg`, one register line added. Then file it as `posts/drafts/queue/<No>-<blog key>-<slug>.html`.
  - Then update that Sheet row (E Title, F keyword, H sources, I draft file, J poster, K `Draft ready`, M notes, N-Q SEO keywords, questions, one-line answer, full text). A row whose date has passed gets that blog's next free publishing date.

## SLOW-DOWN RULE (owner, 30 Dec 2026) - overrides every other rule on how many articles to write
Google dropped most of our pages from its index ("Crawled - currently not indexed", 9 pages left on 25 Dec 2026) after we published many articles a day. Until the owner says otherwise:
- PAUSED, publish and draft nothing: techai, ecommerce, education, marketing, cyber, cloud. If a run starts for one of them, stop and say "paused".
- jobs: ONE article on Monday, Wednesday and Friday, Morning slot only. The night run writes only the `am` draft. No Evening draft, no catch-up publishing of old drafts.
- Each jobs article must add something other pages lack. Never invent experience, screenshots or quotes: use the owner's own material only when he has supplied it.
- SEO agent: plan ONE jobs idea for each publishing day, none for the paused blogs. Do not rewrite older articles just to change wording or dates.

## 0. What our own data says (Search Console + GA, 13–20 Dec 2026) — follow this first
- New domain (wfhjob.in, live since 13 Dec): Google trusts it very little yet. Broad, competitive keywords ("best VPN", "web hosting", "work from home jobs") get **zero** impressions for months. Only narrow questions get shown.
- What already got impressions at position 4–9: **"<name> real or fake"**, "is this legit", "<name> official website", "<name> work from home", "fake data entry jobs", "online task job whatsapp", "video interview fraud". Verification intent works for us. Global blogs: specific, new events (a named settlement, a named scam, a named price change) beat evergreen topics.
- 12 of 137 visits came from ChatGPT, more than from Google (10). Answer-first paragraphs, named sources and FAQ blocks are working; keep them in every post.

### Keyword rules until the domain is 3 months old (replace "pick a topic" with these)
1. **Long-tail only:** the primary keyword has 4+ words and names something specific (a company, scheme, app, scam, price, date). No head terms.
2. **SERP test (open Google in an incognito window or a web search, top 10):** choose the topic only if at least ONE of these is true: a forum (Reddit, Quora, Team-BHP, community threads) is in the top 5; the top results are older than 6 months for a topic that changed; no result answers the exact question in its first paragraph. If the top 5 are all big brands or government pages that fully answer it, pick another topic.
3. **Intent first:** prefer "real or fake / legit / scam", "how to check", "last date / status / eligibility", "what to do if", "X vs Y for <specific use>", "price in <month year>".
4. **Clusters, not random posts:** each blog keeps 2–3 clusters (one hub article + 5–10 posts that link to it and to each other). WFH Jobs cluster 1: "Is <company> work from home real?" (Amazon, Flipkart, Meesho, TCS, Concentrix, Teleperformance, Appen, TELUS, ...). Every new post links to its hub and to 2 posts of the same cluster with descriptive anchors.
5. **Freshness wins on a new site:** one post per day per blog may be news-led (a scam, scheme or price that changed in the last 7 days), the other evergreen-long-tail.
6. **Title = the exact question people type** (keep 40–70 characters), the answer in the first 50 words, the year only if the content is time-bound.
7. Never target the same keyword twice; never edit a published post's title, URL or images.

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
