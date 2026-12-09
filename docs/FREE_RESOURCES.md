# Free-resource usage report
Additional monthly spending limit: **INR 0**. Enforced by `budget_month.cap_inr = 0` (DB CHECK), `reserved_inr = 0` on every ledger row, and provider allowlist with owner-approved zero-cost evidence (with expiry).

Used (all free): Node 22, PostgreSQL 16, the `pg` npm package (MIT), system `pg_dump`. No paid API, plugin, hosting, domain, trial or subscription has been used, bought or activated. Any existing infrastructure costs (e.g. a server you already pay for) are recorded in `existing_costs` and shown separately from additional spend.

Free-quota behaviour: when a provider quota is exhausted the task is deferred (not failed, attempts not burned) until the period resets. The system never falls back to a paid provider.

Fees to disclose before activation (not yet incurred): payment gateways (per-transaction), ad-network revenue share (e.g. publishers receive a share of ad revenue), affiliate-network fees, withholding taxes on foreign payouts. The activation gate refuses to go live until you acknowledge the fee text.
