# Threat model (A12) — what is defended, what is accepted

| Threat | Defence | Survives restart | Residual risk / decision |
|---|---|---|---|
| Password guessing on the dashboard | scrypt hashes, TOTP MFA with replay protection, DB-backed account lockout (5 tries / 15 min), per-IP throttle (20 / 15 min), uniform error message | Lockout: yes (DB). IP throttle: no (memory) | **Accepted**: an attacker who can reach the dashboard can lock the owner out for 15 min. Mitigation: dashboard binds to 127.0.0.1 and is reached only via SSH tunnel. Do not expose it publicly. |
| Form spam / flooding on public sites | per-IP per-minute limit, HMAC form tokens with minimum fill time, honeypot, column-restricted DB inserts | No (memory, per process) | **Accepted for one server**. Add Cloudflare free-plan rate-limiting rules on `POST /*` at launch. |
| SSRF via fetched sources | source registry allowlist, https only, private/link-local/CGNAT ranges denied, IP re-validated at connect time (DNS rebinding), redirects re-validated, 1 MB / 8 s caps | n/a | Low. |
| Prompt injection in sources | sources wrapped as untrusted data, injection scan, flagged items never used as signals, QC hard block if article repeats payload | n/a | Low; model output is never trusted to publish — DB gate decides. |
| Unauthorised publishing | release only via `release_revision()` in Postgres: QC ≥ 95, no hard blocks, independent auditor, hash match, original-value evidence, expert sign-off for high-stakes industries, kill switch, site/hub pause | yes | Low. |
| Cross-tenant data access | every query scoped by `site_id`; public site uses `pubos_site` DB role with read-only views and column-restricted inserts | yes | Low (tests cover). |
| Secret leakage | AES-256-GCM vault keyed from master key file, secrets never rendered or logged (test), service/backup keys derived via HKDF from master key bytes | yes | Master key loss = unrecoverable data: keep an offline copy (`scripts/key-escrow.ts`). |
| Data loss | nightly encrypted backup, restore-tested; off-site copy restore-tested from the copy; staleness alerts | yes | Production readiness blocked until an off-site destination exists. |
| Paid-service creep | cost guard: allowlist, ₹0 cap in DB, billing-disabled evidence for model/email/social providers, quotas, per-site fair share, no paid fallback | yes | Provider-side terms can change: evidence expires and must be re-confirmed. |

Not performed: external penetration test, production load test.
