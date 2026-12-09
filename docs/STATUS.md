# Publishing OS V2.0 — Implementation Status (standalone)

Legend: **Implemented+Tested** = code exists and automated tests pass against real PostgreSQL 16. **Blocked** = internal workflow is built; the external integration needs a credential, approval or access that only the owner can provide. **Proposed** = design only.

Test suite: `npm test` → 126 tests, 126 passing (V5). See docs/V5_VERIFICATION.md for the current traceability matrix.

## Core
| Area | Status | Notes |
|---|---|---|
| Release gate (QC ≥ 95, no hard block, independent B07 reviewer, stale-hash protection, kill switch, site pause) | Implemented+Tested | Enforced **in the database** (`release_revision()`), not only in app code. 94 rejected / 95 accepted boundary tested. |
| Immutable revisions, append-only reviews, hash-chained audit log | Implemented+Tested | Tamper detection tested. |
| Zero-cost guard (INR 0 cap) | Implemented+Tested | Unknown/positive cost, non-allowlisted provider, expired evidence, exhausted quota, open circuit → denied and logged. Quota exhaustion defers work; it never switches to a paid service. |
| 12 agents B01–B12 (own agents of this system) | Implemented+Tested (as seeded roles with scoped permissions) | Pipeline B03→B04→B06→B05→B04→B07→B01→B08 runs end-to-end with a fixture LLM. 3 consecutive QC failures suspend the author agent. |
| Real LLM drafting | **Blocked** | Needs an owner-provided key for a provider with documented free quota + zero-cost evidence row. Until then a fixture adapter is used in tests and the pipeline queues. |
| Research / fetch | Implemented+Tested | SSRF-guarded fetch, size cap, robots-agnostic permitted sources only, injection scan, untrusted wrapping. |
| Fact check | Implemented+Tested | Mechanical support-ratio check against stored source excerpts (threshold 0.75). It cannot catch every subtle misstatement — hence independent QC plus owner review for sensitive topics. |
| Sensitive topics (financial/medical/legal, allegations) | Implemented+Tested | Never auto-released: owner review required. Unverified jobs never releasable. |
| Localization (Hindi) | Implemented+Tested (gate) / **Blocked** (native reviewer) | A non-default locale cannot be enabled without a native-reviewer + owner approval row. Machine translation alone cannot go live. |
| Backups | Implemented+Tested | Encrypted pg_dump + automatic restore test into a scratch DB. Off-site copy is **Blocked** (needs storage you control). |

## Public site (independent process, own DB role)
| Feature | Status |
|---|---|
| en/hi routing, categories, search, article pages | Implemented+Tested |
| canonical, reciprocal hreflang + x-default, sitemap with alternates, NewsArticle + Breadcrumb JSON-LD, `max-image-preview:large` | Implemented+Tested |
| Legal pages (about, contact, standards, corrections, privacy, cookies, terms, affiliate disclosure) | Implemented. Publisher legal identity is a **placeholder the owner must fill**. |
| Consent banner; ad code only loads after consent and only from an approved account | Implemented+Tested (no ad code before approval) |
| ads.txt | Served only from an approved ad account; 404 otherwise. Tested. |
| Cookieless first-party analytics, bot-filtered | Implemented+Tested |
| Newsletter (double opt-in, no enumeration) | Implemented+Tested. **Sending is Blocked**: no SMTP on the free stack; mails queue for manual send. |
| Contact/advertise/partner/job forms (CSRF-style token, honeypot, rate limit, column-restricted DB grants) | Implemented+Tested |
| Products / membership / jobs pages | Hidden until the method is active. Tested. |
| Responsive/accessible (skip link, focus, 44px targets, reduced motion) | Implemented; manually checked at 390px and 1280px (no horizontal overflow). Automated Lighthouse/axe run **not done**. |
| og:image PNG | Hero is SVG; PNG conversion **not done** (warning, not a gate failure). |

## Founder dashboard (private, owner-only)
Password + TOTP (replay-protected, lockout), HttpOnly SameSite=Strict session, CSRF on every POST, strict CSP, binds to 127.0.0.1 by default. Pages: overview, queue, articles/QC/owner review/takedown, agents, budget & quotas, monetization (all 25), revenue/payouts/CSV import+export, traffic, locales, CRM, safety (kill switch, site pause, backup), audit verify. Demo and live data are separated everywhere. **Implemented+Tested** (10 tests). JSON API for agents (scoped HMAC service tokens): tasks, budget, metrics, review, publish (service only), site pause (owner only).

## 25 monetization methods
Every method M01–M25 is seeded with an owning agent, and has a trigger-enforced lifecycle (disabled → evaluating → eligible → approved → active/paused/rejected). Activation is refused without: terms URL/version/date, eligibility evidence, owner approval, fee disclosure acknowledged, credentials reference (external accounts), signed contract where required. Kill switch pauses all active methods.

| Family | Methods | Internal workflow | External integration |
|---|---|---|---|
| Ads | M01–M08 | Placements with reserved height, consent gating, creatives, ads.txt | **Blocked**: AdSense/Ad Manager/video/newsletter networks need your approved accounts. Revenue enters by CSV import. |
| Affiliate | M09–M14 | Programs, links, rel="sponsored", disclosure, link checker | **Blocked** per program: each needs an approved partner account. |
| Sponsored / PR / partnerships | M15–M18 | CRM, contracts, orders, labels, independent review | Needs your signed agreements. |
| B2B leads | M19 | Consented leads, approved recipient only | Needs recipient agreements. |
| Jobs | M20 | Submission, verification workflow, no fee-charging listings | Employer verification is human. |
| Membership/products/courses | M21–M24 | Plans, products, orders, downloads, waitlist | **Blocked**: no payment gateway (would carry processing fees — disclosure + your approval required first). |
| Licensing | M25 | Rights ledger, license grants | Needs contracts. |

No revenue figure in the system is estimated or invented. Totals are zero until a real report is imported.

## Not done / proposed
Playwright full-flow screenshots in CI; axe/Lighthouse; GA4 & Search Console API connectors (CSV import works); B09 Discover audit report page; translation-group editor UI; og PNG conversion.
