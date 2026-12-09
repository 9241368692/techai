# Acceptance and test checklist
- Existing KIOS agents unaffected; feature flag off by default; migration and rollback tested on staging.
- All 12 roles registered, permissions isolated, no secrets in logs; external content prompt injection tests.
- All positive-cost reservations must be rejected; parallel budget reservations cannot exceed cap; unknown costs blocked; actual overrun pauses; monthly rollover and invoice reconciliation tested.
- Reject QC 94, hard block at 100, stale hash, self-review, missing evidence, paused site and sensitive topic. Approve valid 95+ release only.
- Duplicate queue messages and CMS timeout do not duplicate posts; recovery and rollback tested.
- Locale canonical/hreflang, sitemap, accessibility, mobile performance and structured data checked.
- Ads disabled before account approval; consent and affiliate disclosure tested; no artificial traffic.
- Missing analytics remain null; revenue calculations and currency conversion tested; demo clearly labeled.
- Owner approves domain, identity, legal policies, credentials, infrastructure and production activation. Report blocked items explicitly.

## V2 additions
Test all 25 method workflows and approval gates, positive/unknown cost denial, quota exhaustion, no paid fallback, revenue deduplication and refund reconciliation.
