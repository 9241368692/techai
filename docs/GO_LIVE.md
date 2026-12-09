# Go live and start earning (owner checklist)
Everything below needs YOUR action or approval. Nothing is bought or activated automatically.

## 1. Free domain now: techaihub.duckdns.org (₹0)
1. Sign in at duckdns.org (Google/GitHub login), create subdomain **techai**, copy the token.
2. Optional, in parallel: request **techai.eu.org** at nic.eu.org (free, but approval can take months). Switch to it later by changing one line in the Caddyfile and `--domain`.
3. Later, when you approve a paid domain (e.g. techai.in), only the domain changes — no code change.

## 2. Free server and deploy (≈1 hour)
1. Create an Oracle Cloud **Always Free** account (Visa/Mastercard needed for a temporary verification hold; RuPay usually fails). Create an Ubuntu VM (Ampere A1 or E2.1.Micro), open ports 80 and 443 in the security list and in the VM firewall.
2. Point DuckDNS `techai` to the VM public IP (DuckDNS page or `deploy/duckdns-update.sh`).
3. On the VM:
```
sudo apt update && sudo apt install -y postgresql caddy git    # Node 22: install from nodesource
sudo useradd -r -m pubos && sudo mkdir -p /opt/publishing-os /var/lib/pubos && sudo chown pubos /opt/publishing-os /var/lib/pubos
sudo -u postgres createuser pubos && sudo -u postgres createdb -O pubos pubos
# copy this repo to /opt/publishing-os, then:
cd /opt/publishing-os && npm ci
sudo cp deploy/pubos.env.example /etc/pubos.env && sudo nano /etc/pubos.env      # set the two random secrets
set -a; . /etc/pubos.env; set +a
npm run migrate && node scripts/set-site.ts --name TechAI --domain techaihub.duckdns.org
sudo cp deploy/pubos-*.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now pubos-site pubos-dashboard pubos-worker
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy       # HTTPS certificate is automatic
```
   Jobs site on its own domain (create subdomain `workfromhomejobai` on DuckDNS too, pointed at the same VM):
   `node scripts/set-site.ts --name WorkFromHomeJobAI --slug workfromhomejobai --domain workfromhomejobai.duckdns.org --kind jobs`
   TechAI's "Jobs" menu then links to that domain automatically. Job listings go live only after Verify + your Publish in the dashboard (Jobs page), and expire after 30 days by default.
4. Create your owner login (scan the TOTP QR in an authenticator app):
`node -e "import('./src/core/auth.ts').then(async a=>console.log(await a.createOwner('you@example.com', process.argv[1])))" 'a-long-password'`
5. Dashboard via SSH tunnel: `ssh -L 8082:127.0.0.1:8082 ubuntu@<vm-ip>` → http://localhost:8082. Set publisher identity, release the kill switch, un-pause the site.

Note: AdSense approval is usually harder on a free subdomain than on your own domain. Build content on DuckDNS now; move to a real domain before applying if AdSense is refused.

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
