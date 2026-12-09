# V5 requirement-by-requirement verification (traceability matrix)
Status: **VERIFIED** = implemented and proven by an automated test and/or the staging run · **PARTIAL** = works, with a stated limit · **BLOCKED** = needs an owner credential, approval or legal input · **MISSING** = not built.
Evidence: `reports/TEST_LOG.txt` (126/126 tests, 95.4% lines / 75.6% branches; `npm audit`: 0 vulnerabilities), `reports/staging-run.json` (end-to-end run), `reports/AGENTS.md`, `reports/ENGINES.md`, `reports/MONETIZATION.md`, `reports/COST.md`. Commands: `npm test`; `node scripts/staging-demo.ts`; `node scripts/reports.ts`.
All staging sources are **labelled local fixtures** (this build environment has no internet access). No real Google, ad, affiliate, social or employer system was contacted.

## Audit closure (V5_AUDIT_CLOSURE.md)
| ID | Requirement | Status | Code | Evidence |
|---|---|---|---|---|
| A01 | Authorised fetcher, SSRF defences | VERIFIED (fixtures) / BLOCKED (live) | src/agents/fetcher.ts, src/lib/ssrf.ts | pipeline.test "A01 authorised fetcher", "SSRF…connect time"; live sources need owner to authorise domains + terms on the real server |
| A02 | Free LLM or explicit blocker | VERIFIED blocker + router; BLOCKED real draft | src/agents/llm.ts (FreeGemini, FreeOpenAiCompatible, LlmRouter) | pipeline.test "A02 free LLM router"; staging `llm_blocked_without_credentials`; real draft needs owner's free-tier key |
| A03 | Legal identity / grievance | BLOCKED (owner + counsel) | dashboard Sites → identity; activation check `grievance_contact` | factory test: activation refused without identity |
| A04 | Off-site backup, key recovery | VERIFIED mechanism / BLOCKED destination | src/core/offsite.ts, scripts/key-escrow.ts | ops.test "off-site copy…restore-tested FROM the off-site copy"; staging `backup_restore` |
| A05 | Site selector, per-tenant controls | VERIFIED | src/dashboard/app.ts, v5.ts | dashboard.test "V5 site selector" |
| A06 | SMTP send, retry, opt-out | VERIFIED (local SMTP) / BLOCKED (owner mailbox) | src/core/mailer.ts | ops.test A06 ×2; staging `smtp_inbox` |
| A07 | Alerts: outage, backup failure | VERIFIED | src/core/alerts.ts | ops.test A07 ×2 (simulated outage, staleness, off-site failure) |
| A08 | RSS, meta, structured data, PNG previews | VERIFIED | src/site/app.ts, agents/creative.ts | network.test hubs (RSS), staging preview; PNG via resvg |
| A09 | Remove demo/fixtures from public | VERIFIED | migration 005 `public_hide_demo` | network.test A09 |
| A10 | QC rejects filler & unsupported claims | VERIFIED | src/qc/engine.ts, v5_release_checks() | gate.test A10 ×3; staging `rejected_low_value` |
| A11 | Heading order regression | VERIFIED | site cards h2 | axe run: heading-order resolved |
| A12 | Rate limits / lockout | VERIFIED + ACCEPTED risk | docs/THREAT_MODEL.md | restart.test |
| A13 | Hindi | BLOCKED (native reviewer) | locale_approvals gate | site.test unapproved locale 404 |
| A14 | Own domain | BLOCKED (paid; not bought) | DuckDNS + on-demand TLS | — |
| A15 | V4 scope traceability | VERIFIED | this file | — |

## V3–V5 scope
| Requirement | Status | Code | Evidence |
|---|---|---|---|
| 51 seed industries + dynamic discovery, synonym dedupe | VERIFIED | src/network/industries.ts | network.test ×2; staging `new_industry_discovered` (Quantum Networking) |
| Opportunity scoring, nulls never fabricated, RPM ≥1000 pv sample | VERIFIED | industries.ts scoreOpportunity/measuredRpm | network.test scoring |
| 20% exploration, capacity-aware planner (2–3/week) | VERIFIED | engines/index.ts planFromOpportunities | engines.test planner; staging `b01_plan` |
| Industry hubs, noindex until useful, RSS per hub | VERIFIED | industries.ts provisionHub/refreshHubStates | network.test hubs |
| Website factory: private tenants, preview token, activation checks, no new domain | VERIFIED | src/network/factory.ts, migration 005 trigger | network.test factory; staging `isolation` |
| Corporate (Karmyug) data/brand isolation | VERIFIED | factory rejects corporate names; separate DB/repo | network.test |
| High-stakes verticals need qualified expert + owner | VERIFIED | v5_release_checks(), release.ts | network.test high-stakes; staging `high_stakes_held` |
| Original-value evidence required for release | VERIFIED | QC + DB gate | gate.test forged review |
| Autonomous pipeline B01–B12, ≤3 retries, dead-letter, suspension | VERIFIED | agents/pipeline.ts | pipeline.test; staging `task_trace`; AGENTS.md (B05 suspended after 3 bad drafts) |
| Automatic release of routine eligible articles | VERIFIED | release_revision() + v5 checks | staging `pipeline_run` → published, QC 100 by B07 |
| 10 growth engines | VERIFIED (fixtures) | src/engines/* | engines.test ×7; ENGINES.md |
| Job intelligence (employer JSON-LD, dedupe, fee/scam block, expiry, 48 h stale hide, owner publish) | VERIFIED | engines/jobs.ts | engines.test jobs; staging `engine_jobs` |
| Distribution state machine, revision-bound, ambiguity-safe | VERIFIED | engines/distribution.ts | engines.test distribution |
| LinkedIn / WhatsApp / Instagram / Reddit / Facebook / Pinterest / X sending | BLOCKED by design | manual drafts | no supported endpoint or account authorisation |
| Telegram / email sending | VERIFIED (fake sender / local SMTP) / BLOCKED (accounts) | distribution.ts, mailer.ts | engines.test, ops.test |
| 25 monetization workflows | VERIFIED (workflows) / BLOCKED (activation) | src/monetization/* | monetization.test; MONETIZATION.md |
| Central dashboard (sites, industries, engines, agents, queue, approvals, alerts, earnings, free resources) | VERIFIED | src/dashboard/* | dashboard.test ×14; reports/screens/* |
| Analytics: actual data only, missing = unavailable | VERIFIED | revenueSummary, organic/retention engines | staging `revenue_live_vs_demo`; dashboard test |
| GA4 / Search Console / AdSense API import | BLOCKED (credentials) — CSV import works | service.ts importRevenue | monetization.test |
| ₹0 cost guard: positive/unknown cost, expired evidence, billing evidence, per-site fair share, quota, pressure, no paid fallback | VERIFIED | core/costguard.ts | costguard.test ×10; staging `cost_denials`; COST.md |
| Resource monitoring; non-essential work stops under pressure | VERIFIED | core/alerts.ts sampleResources | ops.test, costguard.test |
| Tenant isolation | VERIFIED | site DB role + views | network.test isolation; staging `isolation` |
| Backup + restore test, encrypted | VERIFIED | core/backup.ts | backup.test, staging |
| Migrations reconciled, rollback tested | VERIFIED | db/migrations/005, 006 (+down) | up→down→up chain run |
| Staging URL | PARTIAL | static snapshot artifact + dashboard screenshots | no internet-reachable host in this environment |
| External penetration test, production load test | NOT PERFORMED | — | — |
