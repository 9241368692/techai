# V3 precedence notice
Read MULTI_INDUSTRY.md and industry_registry.json first. V3 replaces earlier category/locale scope; all other V2 requirements remain unless explicitly superseded.

# Operating plan
## Scope and rollout
Independent domain and brand (owner to select). English/Hindi initial pilot proposed; additional locales enabled only with native-quality review, demand and budget. Categories AI, technology, software, business, startups and verified jobs. Avoid general news aggregation. Start 1–2 substantial articles/day only if budget and QC permit; no quota overrides quality. Content mix: 35% evergreen, 30% timely news, 20% comparisons, 10% jobs, 5% original research; adjust by evidence.
## Workflow
B02 discovers → B03 briefs → B01 prioritizes/reserves → B04 verifies → B05 drafts → B06 assets → B07 independent audit → B08 publishes → B09 audits visibility → B10/B11 monetization → B12 measures. B04 rechecks final claims before B07. States: queued, researching, drafting, review, approved, publishing, published, blocked, failed, archived. Any edit invalidates approval. Use revision hashes, transactional outbox, idempotency keys, bounded retries and dead-letter queue. Reconcile ambiguous CMS responses before retry. Scheduled jobs: trends every 6h, editorial queue daily, analytics daily, link audit weekly, content refresh monthly. Use IST for reports and UTC for storage. No continuous paid polling.
## Budget
Monthly incremental cap INR 0: every incremental expense is prohibited. Existing hosting/subscriptions tracked separately; domain purchase is blocked under this edition; use an existing authorized domain or free staging hostname. Reserve maximum estimated cost atomically before each paid call; account for FX/tax and provider billing delay; settle actual cost, release unused reservation. Block if spent+reserved+requested exceeds cap. Unknown cost means no call. No automatic top-ups. Use cached research, deterministic checks, free permitted feeds, reusable assets. Never assume free tier availability. Alerts at 50/80/95%; pause paid work at cap. Reconcile provider invoices; external provider overruns may still occur, so configure provider-side caps where available.
## Release gate
Score 100: factual accuracy 30, originality/usefulness 25, sources/rights 20, language/accessibility 15, SEO/technical 10. Minimum 95, no hard blocks. Hard blocks: unsupported material claims, plagiarism, unlicensed assets, deceptive headlines, fake reviews, personal data leakage, confidential info, unverified job offers, sensitive advice, missing disclosure, invalid links, unauthorized actions. Sensitive topics route to owner review; automatic publishing otherwise. Three retries max; RCA and suspension after three consecutive failures. Record reviewer identity, revision hash, policy version and evidence. Corrections preserve history and timestamps; emergency takedown and rollback supported.
## Monetization and traffic
Apply for AdSense only when site is useful, navigable, compliant and owner account is ready; no fixed article count or guaranteed approval. Add ads.txt from actual account, consent management where required, privacy policy, responsive ads with reserved layout space. No deceptive placement, click encouragement, paid bot traffic or auto-refresh abuse. Affiliate links require clear proximate disclosure and rel=sponsored; only approved programs, truthful comparisons. Sponsored content labeled. Discover: indexed eligible content, accurate headlines, relevant 1200px+ images and max-image-preview:large; no guaranteed inclusion. Search: canonical URLs, hreflang for equivalent locales, XML sitemap, robots, Article/Breadcrumb structured data matching visible content, no scaled low-value content. Social distribution only through authorized channels; no spam.
## Roadmap
Days 1–14 audit, brand/domain decision, staging, workflow and tests. Days 15–30 pilot content and indexing; month 2 measure and apply for ads when ready; months 3–6 optimize proven topics and add locales only if sustainable. Stop or revise if no useful traffic signal or quality is unsustainable. Revenue is uncertain and may remain zero for months.
## Official policy references (verify current versions before launch)
https://developers.google.com/search/docs/appearance/google-discover
https://developers.google.com/search/docs/essentials/spam-policies
https://support.google.com/adsense/answer/48182
https://support.google.com/adsense/answer/1348688
https://developers.google.com/search/docs/specialty/international/localized-versions


## V4 extension
Retain prior requirements; GROWTH_ENGINES.md, DISTRIBUTION.md, JOB_INTELLIGENCE.md and MASTER_PROMPT.md define the additional V4 scope. All 25 revenue methods, all industries and zero additional spend remain mandatory. Use growth_migration.sql after V3 only after staging validation.
