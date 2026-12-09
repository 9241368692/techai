# V3 precedence notice
Read MULTI_INDUSTRY.md and industry_registry.json first. V3 replaces earlier category/locale scope; all other V2 requirements remain unless explicitly superseded.

# Website requirements
Public: homepage, category, article, author/editorial desk, search, locale switcher, about, contact, editorial standards, corrections, privacy, cookies, terms, affiliate disclosure. Independent brand and publisher identity; no fake authors or credentials. Mobile-first accessible design, keyboard navigation, responsive typography, optimized images, no intrusive interstitials. Target p75 LCP <=2.5s, INP <=200ms, CLS <=0.1 when measurable. Article: title, author, dates, sources, hero rights, content, related links, disclosures, reserved ad slots. Use separate locale URLs and canonical/hreflang; no automatic indexing of unreviewed translations. Drafts/private pages noindex and authenticated. Sitemap only published canonical pages.
Private dashboard: founder MFA, role-scoped agent service accounts, audit log, queues, revision viewer, evidence and QC, budget ledger, locale settings, monetization and analytics, pause/rollback. APIs: POST /tasks, GET /tasks/:id, POST /revisions/:id/review, POST /revisions/:id/publish (service only), POST /site/pause (owner), GET /metrics, GET /budget. Validate payloads, rate-limit, use CSRF protection where applicable, sanitize HTML, prevent SSRF on source fetching, isolate secrets, enforce tenant/site access. Webhooks signed and replay-protected. Backups encrypted; restore test. Use existing KIOS stack where feasible; CMS adapter abstracts publishing. No live domain or credentials supplied.

## V2 additions
Add labeled ad inventory, newsletter opt-in/unsubscribe, sponsor inquiry, verified jobs, product catalog, membership and licensing pages; hide inactive offers and payment controls.


## V4 extension
Retain prior requirements; GROWTH_ENGINES.md, DISTRIBUTION.md, JOB_INTELLIGENCE.md and MASTER_PROMPT.md define the additional V4 scope. All 25 revenue methods, all industries and zero additional spend remain mandatory. Use growth_migration.sql after V3 only after staging validation.
