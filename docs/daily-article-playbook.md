# TechAI daily article playbook (read fully before every run)

Blog: TechAI, techailatest.blogspot.com — AI models explained simply for readers in India. Repo: 9241368692/techai (this repo). Images repo: 9241368692/techai-assets (public, folder img/).
Two scheduled runs share this playbook:
* **NIGHT run (23:12 IST)** researches and writes tomorrow's article as a DRAFT in `posts/drafts/`. It never publishes.
* **MORNING run (09:00 IST)** re-checks the draft and publishes it (move to `posts/`, push). One article per day, never more.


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

## HOW TO RE-OPEN OFFICIAL PAGES IN AN UNATTENDED RUN (27 Dec 2026, mandatory)
From 24 to 26 Dec many finished drafts were not published because "official pages could not be opened". Cause: WebFetch opens a URL freely only when that URL came from a WebSearch or WebFetch result in the SAME run. A URL read from a draft file needs the owner's approval, and nobody is there to give it.
1. For each source in the draft, run WebSearch FIRST (page title or claim plus the site name, with `allowed_domains` set to that official domain). Then WebFetch the URL exactly as the search returned it, or a link found on a page you already fetched.
2. Never start with WebFetch on a URL copied from the draft. If a fetch answers PROVENANCE_REQUIRED or waits for approval, do not repeat it: go back to step 1.
3. Official-domain text returned by the search itself also counts as a re-check when it clearly states the fact.
4. If one claim still cannot be re-checked, remove that claim (text, FAQ and JSON-LD) and publish the rest. Keep the whole draft back only when its main answer, a price, a fee or a deadline cannot be confirmed.
5. If the draft is kept back, write one fresh article for the slot, as the "Pre-written drafts" section says. In the commit message name the page and the exact error.
6. Older unpublished drafts of your blog (last 7 days, still true, not covered by a published post) come before writing a fresh article when today's draft is missing or fails.

## FOCUS RULE (owner, 21 Dec 2026, until 21 Jan 2027) — check before anything else
Search Console shows the new domain gets impressions only for Indian, narrow-question topics so far. For one month the effort moves to the India blogs:
* **Global blogs (techai, marketing, cyber, cloud): ONE article a day, the Morning slot only.** NIGHT runs of these blogs write only the `am` draft. An **Evening** run of a global blog (or TechAI's 16:00 run and any extra TechAI slot) writes nothing, publishes nothing, and ends with the message "Evening skipped (focus rule until 21 Jan 2027)". The Morning article must be a narrow, new-event or exact-question topic (seo-playbook section 0); no evergreen head topics.
* **India blogs (jobs, ecommerce, education): both slots as usual**, every topic chosen by seo-playbook section 0 (long-tail, verification intent, clusters).
* **WFH Jobs cluster (both slots until the list is done):** "Is <company> work from home real or fake?" for companies Indians actually search (Amazon, Flipkart, Meesho, TCS, Infosys BPM, Concentrix, Teleperformance, Tech Mahindra, Appen, TELUS International, Swiggy, Zomato, Paytm, Byju's/tutoring apps). Each post: the company's official careers page (opened this run), how its real hiring works, the fake offers seen in its name with an official warning if one exists, 6 checks, and links to the other cluster posts and to the hub `fake-work-from-home-jobs-in-india-7.html`. Skip a company if you cannot find its official careers page.
* **Higher-value India topics (better ad rates, still no advice and no income promises):** PF/EPFO for freelancers and part-timers, ITR and tax for freelancers and gig workers, foreign payments and GST for freelancers, education loans and scholarships (official schemes only), online selling fees and GST for sellers. Prefer these when the SEO agent's plan offers one.

## Hard rules
1. Facts only from the maker's official pages (docs, pricing, blog, model card) opened in THIS run. No rumours, leaks, "reportedly", benchmark claims you did not see on an official page, or numbers from memory. Third-party sites may only help you find what is new; every figure in the article must be confirmed on an official page.
2. Every price, limit, date, model ID and plan needs the official source link and "Facts checked on <date>" in the article. Prices: say what currency the page shows; do not convert.
3. Free-only: ₹0 spend, no paid tools or APIs, no purchases, no sign-ups. Never print, commit or ask for secrets. Never edit workflows or secrets. Never delete posts.
4. No filler and no fake news. If nothing genuinely new happened, write a useful evergreen Model Guide for a family not yet covered (OpenAI/ChatGPT, xAI Grok, Meta Llama, Mistral, DeepSeek, Qwen, Sarvam, others) — never pad a thin story.
5. Do not repeat a topic: list `posts/*.html`, `posts/drafts/*.html` and the live blog titles first. A big update to an already covered model may get a short "What changed" post, not a copy.
6. Audience is "global" (owner rule 13 Dec 2026): plain US English for a non-technical reader in the US, UK, Canada and Australia, no Hinglish, USD as shown on the official page. See "AUDIENCE RULE" in docs/network-daily-playbook.md. Short sentences, short sentences, no hype. Say limits and downsides too. Medical/legal/money advice: no.
7. When the article is about Anthropic/Claude, end with the disclosure line used in `posts/2026-12-09-claude-models-explained.html`.
8. Copyright: write in your own words; at most one short quote (under 15 words) per source.
9. Blogger API pause: read `blogger/network.json` first. If `techai` is NOT in `"active"` (Google restricted API access on 9 Dec 2026, appeal pending), keep today's article in `posts/drafts/` with "Facts checked on" updated, push the draft, and report "API paused, draft ready". Do not move it to `posts/`, do not edit `network.json`, do not trigger workflows.

## Picking the topic (NIGHT run)
Search the web for the last 7 days: new model releases/updates from Google, OpenAI, Anthropic, Meta, xAI, Mistral, DeepSeek, Alibaba Qwen, Sarvam, Microsoft, Amazon, NVIDIA and others. Confirm each candidate on the maker's own announcement/docs page. Prefer: (1) a brand-new model, (2) a big change in price or free access, (3) a new feature that changes which model to pick. Choose the one most useful to English-speaking readers worldwide, especially the US, UK, Canada and Australia. Note in the draft's JSON a `"topic_why"` field (one line) and `"sources"` list.

## Article format (Model Guide / New Release)
File `posts/drafts/<YYYY-MM-DD of publish day>-<slug>.html`, first line is the header comment, then HTML like `posts/2026-12-09-claude-models-explained.html`:
`<!--{"blog":"techai","title":"…","labels":["New Releases","<Family name>"],"topic_why":"…","sources":["url"]}-->`
Allowed labels: New Releases, Model Guides, Comparisons, Best For, Free & Pricing, How To (+ one family label). Title: plain, includes the model name and month/year, under 70 characters if possible.
Structure: thumbnail image, one-line answer in bold, Quick facts table, what's new/what it does well, limits, price and free access (with date checked), who should use it, how to try it, compared with (link to our earlier posts where relevant), Sources list, small note "Facts checked on <date>…". 600–900 words. Add 3–4 "Questions people ask" with short direct answers (good for search and AI answer engines).
Poster: make a NEW-STYLE illustrated poster, that matches NO earlier poster (read and update `docs/poster-style-register.md`), as described in `docs/network-daily-playbook.md` section "Poster" (HTML + Playwright, drawn illustration of the topic, file `<slug>-poster.jpg`). Do NOT use `scripts/make-thumbnail.py` (old style). Upload to `techai-assets/img/`, use the raw.githubusercontent URL in the article, width 1280 height 720. Never overwrite an old filename for a published post.

## MORNING run steps
1. Find the draft dated today in `posts/drafts/`. If none: do the NIGHT steps now (research + write), then continue.
2. Re-open the official pages for every price/limit/date in the draft. If anything changed, fix the text; if you cannot verify something, remove the claim; if the whole article cannot be verified, do NOT publish — report why.
3. Update "Facts checked on" to today's date. `git mv posts/drafts/<file> posts/<file>`, remove `topic_why`/`sources` from the header comment only if the publisher rejects extra keys (it ignores them), commit, push to main (`git -c push.negotiate=true push origin HEAD:main`).
4. Blogger posting is OFF (owner, 13 Dec 2026): the article goes live only on tech.wfhjob.in. Wait for the `Build and deploy websites (Cloudflare)` run from your push to succeed (`gh run list --workflow site.yml -L 3`; recheck up to 3 times, 5 minutes apart). Live link = output of `python3 scripts/post-url.py posts/<file>.html`. Do not read `techai-posts-log`.
5. Final message (Hinglish, short): title, live link, one line why this topic, anything that could not be verified.

## NIGHT run steps
Research, pick topic, write the draft + thumbnail, push assets and push the draft to main (drafts folder is ignored by the publisher). Final message: draft title, why, sources used, open doubts.

## EVENING run (16:00 IST) and Sheet log
TechAI also gets a second article every day. The 16:00 run is the EVENING slot: do the NIGHT research + write steps for a topic different from today's morning article, file `posts/drafts/<today>-pm-<slug>.html`, then follow the same publish / API-pause rules as the MORNING run. Every TechAI run (night, morning, evening) that finishes an article adds one row to the owner's Sheet as described in `docs/network-daily-playbook.md`, section "Sheet log" (Slot = Morning for the 09:00 article, Evening for the 16:00 one; the night run logs nothing).


## SEO, AEO and GEO (mandatory for every article)
Before choosing the topic, read `docs/seo-playbook.md` completely and follow it: keyword research first (use today's `docs/keyword-plan/` file if present), header fields `keyword`, `keywords`, `meta`, answer-first opening, H2 structure, FAQ with FAQPage JSON-LD, internal + official links, keyword in image alt. Run `python3 scripts/seo-check.py <file>` and fix every FAIL before publishing or committing the draft.



## Pre-written drafts (EVENING run)
Before researching, look in `posts/drafts/` for `<today IST>-pm-*.html` with blog `techai`. If present, follow the "Pre-written drafts" section of `docs/network-daily-playbook.md` instead of writing a new article.

TechAI NIGHT run (23:12) writes TWO drafts for the next day: the Morning one as `posts/drafts/<tomorrow>-<slug>.html` (as before) and the Evening one as `posts/drafts/<tomorrow>-pm-<slug>.html` with `"slot":"Evening"`, `"poster":"pending"` and the `POSTER_URL` image placeholder (the 16:00 run makes its poster). The MORNING run must ignore any `-pm-` file.

Humanizer: every TechAI article (night, morning, evening) gets the "Humanizer pass" from `docs/network-daily-playbook.md` (read `docs/skills/humanizer/SKILL.md`) after fact-checking and before `scripts/seo-check.py`.
