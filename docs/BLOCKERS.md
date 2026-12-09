# Genuine blockers and decisions needed from the owner

1. **Standalone by decision.** This system is fully separate from KIOS and Karmyug: own database, agents, site, dashboard and repo. No registry fragment, no shared credentials, no KIOS calls.
2. **Domain and publisher identity.** No domain bought (policy). Fill `sites.publisher_identity` (legal name, address, contact) — legal pages show a placeholder until then. The working site title is a placeholder.
3. **Free LLM key + evidence.** Needed for real drafting. Provide a key for a provider with a documented permanent free tier; record evidence via `registerZeroCostProvider`. Without it the pipeline queues.
4. **Ad / affiliate / sponsor accounts.** Each needs your own application and approval. Approval by any network is not guaranteed; there is no minimum article count that guarantees it.
5. **Payments.** Gateways charge processing fees. Membership/products stay waitlist-only until you accept a fee disclosure.
6. **Email sending.** No free SMTP is configured; mail queues for manual send.
7. **Native Hindi reviewer.** Required before `hi` goes live.
8. **Off-site backup target** you control.
9. **Staging URL.** Not possible from this environment; run the local preview commands in `docs/DEPLOY.md`.
