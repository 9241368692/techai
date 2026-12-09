# Deploy, preview and rollback
Requires Node ≥ 22.6 and PostgreSQL 16. Not deployed anywhere; nothing here activates production.

## Local/staging preview
```
bash scripts/pg-local.sh start            # prints the database URL
export PUBOS_DATABASE_URL=...  PUBOS_SITE_DATABASE_URL=postgres://pubos_site@HOST/DB \
       PUBOS_MEDIA_DIR=/var/lib/pubos/media PUBOS_MASTER_KEY_FILE=/var/lib/pubos/master.key APP_ENV=staging
npm run migrate && node scripts/seed-demo.ts   # demo content via the real gate; staging owner creds → /tmp/pubos-staging-owner.txt (0600)
npm run site        # http://127.0.0.1:8081
npm run dashboard   # http://127.0.0.1:8082 (private; bind publicly only behind HTTPS)
npm run worker      # scheduler + pipeline + outbox (kill switch is ENGAGED by default)
```
## Go-live checklist (owner-driven)
Set `APP_ENV=production`, a real domain on `sites.domain`, publisher identity, TLS reverse proxy (`PUBOS_TRUST_PROXY=1`), then release the kill switch from the dashboard. Do not seed demo content in production (the script refuses).
## Rollback
- Content: dashboard → Articles → take down, or `rollbackTo(article, revision)` (previous approved revision, audited).
- Emergency: dashboard → Safety → engage kill switch (blocks releases and paid calls, pauses monetization).
- Schema: `npm run migrate:down` steps migrations back (each has a tested `.down.sql`); restore from encrypted backup with `restoreTest` first.
- Full removal: drop the `publishing` schema and the `pubos_site` role.
