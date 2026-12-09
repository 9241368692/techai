# Go live and start earning (owner checklist)
Everything below needs YOUR action or approval. Nothing is bought or activated automatically.

## 1. Decide two things (cost decisions)
- **Domain** (~a few hundred ₹/year; only unavoidable cost). AdSense and most networks expect your own domain with HTTPS. Choose the site name first.
- **Hosting (free option):** Oracle Cloud Always Free VM (needs a Visa/Mastercard for a temporary verification hold, no charge on Always Free resources) or a server you already pay for. Free DNS + TLS via Cloudflare.

## 2. Deploy (≈1 hour once you have server + domain)
```
git clone <this repo> && cd publishing-os && npm ci
# Postgres 16 on the VM; then:
APP_ENV=production PUBOS_DATABASE_URL=... PUBOS_SITE_DATABASE_URL=... npm run migrate
# systemd units for: npm run site (8081), npm run dashboard (8082, localhost only), npm run worker
# Reverse proxy (Caddy/nginx) with HTTPS: domain → :8081; dashboard only via SSH tunnel or a protected subdomain
```
Then in SQL/dashboard: set `sites.domain`, `sites.name`, `sites.publisher_identity` (legal name, address, contact email). Create the owner (`createOwner`), scan the TOTP QR, log in.

## 3. Content first (weeks 1–8)
- Add a free LLM key + zero-cost evidence (B05 drafting), or write/edit articles yourself.
- Release the kill switch, un-pause the site. Every article still needs QC ≥ 95.
- Add real value AI can't: your own analysis, India-specific angle, tested how-tos. Google penalises scaled, low-value AI content; AdSense wants original content.
- Submit sitemap in Google Search Console (free). Share on your socials.

## 4. Earning, in the order it realistically starts
| When | Method | What you do |
|---|---|---|
| Once ~20–30 solid articles + legal pages + some organic traffic | **M01 AdSense** | Apply with your domain. On approval: record terms + evidence, activate M01 in dashboard, paste client id → ads.txt + consent-gated ads go live automatically. |
| Any time with relevant articles | **M09–M14 Affiliate** (hosting, AI tools, SaaS, courses) | Apply to each program; add approved links. Disclosure + rel="sponsored" are automatic. |
| After traffic is visible (media kit is auto-built from real numbers) | **M15–M18 Sponsored posts / PR** | Brands contact via /advertise; you sign the agreement; paid label is enforced. |
| Later | M19 leads, M20 jobs, M21–M25 membership/reports/courses/licensing | Each has its own gate; payments need a gateway (fees disclosed first). |

Revenue appears in the dashboard only from imported provider reports (CSV) or connected accounts. No estimates.

## Realistic expectations
New sites usually take months to get meaningful search traffic; ad approval is not guaranteed; first earnings are typically small. Affiliate + sponsorship often beat display ads for a tech/AI niche in India.
