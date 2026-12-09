# V3 precedence notice
Read MULTI_INDUSTRY.md and industry_registry.json first. V3 replaces earlier category/locale scope; all other V2 requirements remain unless explicitly superseded.

# Revenue dashboard specification
Live data adapters: GA4 pageviews, Search Console clicks/impressions and Discover report if available, AdSense earnings and page RPM, affiliate network reports, KIOS cost ledger. Use authorized read-only credentials; store import time, currency, source, reporting timezone, estimated/final status. Missing metrics display unavailable. Never sum duplicate dimensions or mix incompatible date ranges. Ad RPM = ad revenue / matching pageviews * 1000; use AdSense pageviews for official AdSense RPM, label GA4-based proxy separately. Net before tax = ad + affiliate + other recognized revenue minus operating cost; show incremental and fully allocated costs separately. Filters date/site/locale/category/channel where attribution is supported. Cards: revenue, RPM, views, net, budget remaining, approvals, QC, failures, indexed pages. Charts: traffic/revenue trend, locale mix, top articles only where source supports attribution. Alerts: invalid traffic, stale imports, cost cap, QC failures. Dashboard preview uses scenarios only.

## V2 additions
Add 25-method lifecycle, gross/fees/refunds/net, payout reconciliation, quota health, media kit and CRM. Show zero incremental cap and separately allocated costs.


## V4 dashboard additions
Engine health, source freshness, verified/expired jobs, channel capability and delivery status, organic acquisition by source, returning reader cohorts, content variants, competitor observations, experiments and RPM confidence. Separate measured revenue, forecast and unavailable values. Filters: site, industry, locale, country, channel, date. Controls: pause engine, pause channel, export draft, inspect evidence, retry eligible task. All controls require server authorization and audit. Existing dashboard.html is a V3 offline preview; implement live V4 screens.
