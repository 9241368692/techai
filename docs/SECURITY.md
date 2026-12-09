# Security and compliance report
**Auth**: scrypt passwords, TOTP MFA with replay protection and lockout, HttpOnly/SameSite=Strict sessions, CSRF on every dashboard POST, agent service tokens (HMAC, 15 min, strict hex, permission-scoped). Releasing the kill switch is owner-only.
**Data isolation**: public site connects as `pubos_site`, which can read only public views and make column-restricted inserts; tests prove it cannot read users, sessions, vault, revenue, reviews or revisions, or update sites.
**Content safety**: HTML allow-list sanitizer, SSRF guard (private IPs, redirects revalidated, size cap), prompt-injection scan with untrusted wrapping, secret redaction, CSV-injection-safe export.
**Integrity**: immutable revisions, append-only reviews, SHA-256 hash-chained audit log with verification and tamper test.
**Resilience**: outbox with bounded retries and dead letters, idempotent publishing with CMS-ambiguity reconciliation, encrypted backups with restore test, global kill switch + per-site pause.
**Privacy**: cookieless first-party analytics with no IP/UA stored; consent before ad code; double opt-in newsletter; consented B2B leads only.
**Known limits**: no external penetration test; rate limiting is in-memory (single process); TLS/HSTS must be terminated by the reverse proxy; fact check is mechanical, not a substitute for human review on sensitive topics; no WAF.
