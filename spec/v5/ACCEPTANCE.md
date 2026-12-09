# V3 precedence notice
Read MULTI_INDUSTRY.md and industry_registry.json first. V3 replaces earlier category/locale scope; all other V2 requirements remain unless explicitly superseded.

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


## V4 mandatory tests
- Duplicate and expired jobs blocked; missing salary omitted; stale jobs hidden; valid job links retained.
- Unsupported LinkedIn newsletter endpoint produces manual draft; disabled account cannot send.
- Retry after ambiguous send reconciles external receipt; duplicate delivery prevented.
- Changed article revision invalidates old variant approval; withdrawn content stops queued delivery.
- Cross-site access denied; malicious source instructions ignored; unsubscribe prevents newsletter send.
- No paid call even when free quota exhausted; queue resumes only with available authorized quota.
- Competitor comments never represented as earnings; forecasts clearly distinct from measured RPM.
- Dashboard displays missing integrations as unavailable, not zero; all ten engine statuses visible.
- Test staging with synthetic fixtures clearly labeled; report actual test commands and results.
