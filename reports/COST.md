# Actual cost report (staging run)
**Additional (incremental) spend this month: ₹0.00 of ₹0.00 cap. Reserved: ₹0.00.** The cap is a database constraint (cap_inr = 0) and every ledger row is constrained to reserved_inr = 0.

## Ledger by provider
| Provider | State | Calls | INR |
| --- | --- | --- | --- |
| llm:fixture | denied | 2 | 0.00 |
| paid-api.example | denied | 1 | 0.00 |
| smtp | settled | 1 | 0.00 |
| web_fetch | settled | 6 | 0.00 |

## Denied in the last 30 days: 3

## Existing (non-incremental) costs — reported separately, NOT zero
Server/VPS, any existing mailbox plan, electricity and the owner's time are real costs of running the network. They are recorded in the dashboard (Budget → existing costs) when the owner enters them; none were entered in staging.

## Software used (all free / open source)
Node.js 22, PostgreSQL 16, pg (MIT), nodemailer 10.6.5 (MIT-0), @resvg/resvg-js (MPL-2.0, local PNG rendering), smtp-server (dev/test only), Caddy + Let's Encrypt (deploy), DuckDNS (free DNS).
