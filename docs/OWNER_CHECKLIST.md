# Owner setup checklist (only what genuinely needs you)
Nothing below is bought. Never paste secrets into chat — enter them only in Dashboard → Setup on your own server.

## Before going live (blocking)
1. **Server**: Oracle Cloud Always Free VM (or a server you already pay for). Follow docs/GO_LIVE.md.
2. **Hostnames**: DuckDNS subdomains `techai` and `workfromhomejobai` pointed at the VM (wildcard sub-hosts serve factory sites).
3. **Owner login**: create it on the server; scan the TOTP QR. Keep the dashboard on SSH tunnel only.
4. **Master key custody**: `node scripts/key-escrow.ts export /media/usb/pubos-master.key`; store offline.
5. **Off-site backup**: a directory on another machine/medium → Setup → Off-site backups. Production readiness stays blocked until one restore-tested copy exists.
6. **Publisher identity** per site (legal name, address, contact email) → Sites.
7. **Grievance officer** (name + email) for WorkFromHomeJobAI → Sites. Have a lawyer confirm grievance, privacy and terms text (IT Rules 2021; DPDP Rules 2025 phased obligations).
8. **Owner alert email** → Setup.

## To let the system produce content
9. **Free model key** (e.g. Gemini API or Groq free tier): on the provider's site, confirm free-tier terms allow commercial use and no billing account is attached; then Setup → Models (key, free model ids, terms URL, billing-disabled note). Until then drafting stays "blocked".
10. **Authorise the web fetcher** and **each source domain** you allow (official RSS, regulators, employer career pages) with the terms URL you checked → Setup.
11. **Feeds** per site (trends, competitor, jobs) → Setup.
12. **Enable engines** you want → Engines.
13. **Weekly capacity** per site (default 3) → Sites.

## Optional / when ready
14. **Email sending**: your existing mailbox SMTP (not an OTP-only box) → Setup → Email; tick bulk only if your plan allows newsletters.
15. **Telegram channel** bot token → Distribution (other social channels remain manual drafts).
16. **Hindi**: name a native reviewer → Locales.
17. **Monetization**: apply to AdSense/affiliates yourself; record terms, evidence and fee disclosures → Monetization. Own domain recommended before AdSense.
18. **Expert reviewers** for finance/health/law content → Reviews (record their qualification).
19. **Reinstate B05** after reviewing the staging RCA (Agents) — it was suspended by the deliberate bad drafts in the staging run.
