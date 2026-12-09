#!/usr/bin/env bash
# TechAI / WorkFromHomeJobAI installer for an EXISTING Oracle Linux 9 server that already runs other things (e.g. n8n).
# Usage (on the server, from the unzipped project folder):   sudo bash deploy/install-ol9.sh
# Rules this script follows:
#   - Never changes the system Node.js (uses its own copy in /opt/pubos-node), never touches n8n or Docker.
#   - Never overwrites an existing web server config; stops and explains if ports 80/443 are taken by something else.
#   - Only ADDS its own lines to PostgreSQL access rules; never rewrites them.
#   - Everything is free. Kill switch stays ENGAGED: nothing publishes until you release it in the dashboard.
# Safe to re-run.
set -euo pipefail

BLOG_HOST="${BLOG_HOST:-techaihub.duckdns.org}"
JOBS_HOST="${JOBS_HOST:-workfromhomejobai.duckdns.org}"
ADMIN_HOST="${ADMIN_HOST:-admin.techaihub.duckdns.org}"
APP_DIR=/opt/publishing-os
NODE_DIR=/opt/pubos-node
DATA_DIR=/var/lib/pubos
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"; case "$ARCH" in x86_64) NARCH=x64; CARCH=amd64;; aarch64) NARCH=arm64; CARCH=arm64;; *) echo "unsupported CPU $ARCH"; exit 1;; esac

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mSTOPPED: %s\033[0m\n' "$*" >&2; exit 1; }
listener() { ss -Htlnp "sport = :$1" 2>/dev/null | head -1; }

[ "$(id -u)" -eq 0 ] || die "Run with sudo:  sudo bash deploy/install-ol9.sh"
. /etc/os-release
case "${ID:-}" in ol|rhel|almalinux|rocky) ;; *) die "This script is for Oracle Linux 9 (found ${PRETTY_NAME:-unknown}). On Ubuntu use deploy/install.sh";; esac
[ "${VERSION_ID%%.*}" = 9 ] || die "Needs version 9 (found ${VERSION_ID})."
[ -f "$SRC_DIR/package.json" ] || die "Run this from the unzipped project folder."

say "0/10 Pre-flight checks (nothing changed yet)"
P80="$(listener 80)"; P443="$(listener 443)"; P5432="$(listener 5432)"
for p in "$P80" "$P443"; do
  if [ -n "$p" ] && ! grep -q '"caddy"' <<<"$p"; then
    die "Port 80/443 is already used by another program:
  $p
Nothing was changed. Send this line to Claude so the script can share the port safely."
  fi
done
if [ -n "$P5432" ] && ! rpm -q postgresql-server >/dev/null 2>&1; then
  die "Port 5432 is used by a database this script did not install (maybe n8n's Docker database):
  $P5432
Nothing was changed. Send this line to Claude."
fi
echo "  ports OK; existing services will not be touched"

say "1/10 Memory: add 2 GB swap if none (server has $(free -m | awk '/Mem:/{print $2}') MB RAM)"
if [ -z "$(swapon --show --noheadings)" ]; then
  dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  chmod 600 /swapfile; mkswap -q /swapfile
  if selinuxenabled 2>/dev/null; then dnf install -y -q policycoreutils-python-utils
    semanage fcontext -a -t swapfile_t '/swapfile' 2>/dev/null || true; restorecon /swapfile; fi
  swapon /swapfile; grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
swapon --show

say "2/10 System packages"
dnf install -y -q curl tar xz rsync openssl ca-certificates

say "3/10 Private Node.js 22 in $NODE_DIR (system Node, if any, is left alone)"
if ! "$NODE_DIR/bin/node" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a===22&&b>=18?0:1)' 2>/dev/null; then
  SUMS="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)"
  LINE="$(grep "linux-${NARCH}.tar.xz\$" <<<"$SUMS")"; FILE="${LINE##* }"; SHA="${LINE%% *}"
  curl -fsSLo "/tmp/$FILE" "https://nodejs.org/dist/latest-v22.x/$FILE"
  echo "$SHA  /tmp/$FILE" | sha256sum -c - >/dev/null || die "Node.js download checksum mismatch"
  rm -rf "$NODE_DIR"; mkdir -p "$NODE_DIR"; tar -xJf "/tmp/$FILE" -C "$NODE_DIR" --strip-components=1; rm -f "/tmp/$FILE"
fi
NODE="$NODE_DIR/bin/node"; echo "  $($NODE -v)"

say "4/10 Caddy (free HTTPS)"
if ! command -v caddy >/dev/null; then
  TAG="$(curl -fsSL https://api.github.com/repos/caddyserver/caddy/releases/latest | grep -m1 '"tag_name"' | cut -d'"' -f4)"; V="${TAG#v}"
  BASE="https://github.com/caddyserver/caddy/releases/download/$TAG"
  curl -fsSLo /tmp/caddy.tgz "$BASE/caddy_${V}_linux_${CARCH}.tar.gz"
  curl -fsSLo /tmp/caddy.sums "$BASE/caddy_${V}_checksums.txt"
  WANT="$(grep " caddy_${V}_linux_${CARCH}.tar.gz\$" /tmp/caddy.sums | cut -d' ' -f1)"
  [ -n "$WANT" ] && [ "$(sha512sum /tmp/caddy.tgz | cut -d' ' -f1)" = "$WANT" ] || die "Caddy download checksum mismatch"
  tar -xzf /tmp/caddy.tgz -C /usr/local/bin caddy; rm -f /tmp/caddy.tgz /tmp/caddy.sums
  restorecon /usr/local/bin/caddy 2>/dev/null || true
  id caddy >/dev/null 2>&1 || useradd --system --home /var/lib/caddy --create-home --shell /sbin/nologin caddy
  mkdir -p /etc/caddy; [ -f /etc/caddy/Caddyfile ] || : > /etc/caddy/Caddyfile
  cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
Description=Caddy web server
After=network-online.target
Wants=network-online.target
[Service]
User=caddy
Group=caddy
ExecStart=/usr/local/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/local/bin/caddy reload --config /etc/caddy/Caddyfile --force
AmbientCapabilities=CAP_NET_BIND_SERVICE
LimitNOFILE=1048576
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOF
fi
CADDY="$(command -v caddy)"

say "5/10 App user and files"
id pubos >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /sbin/nologin pubos
install -d -o pubos -g pubos -m 750 "$DATA_DIR" "$DATA_DIR/media" "$DATA_DIR/backups"
rsync -a --delete --exclude node_modules --exclude reports --exclude .git "$SRC_DIR/" "$APP_DIR/"
chown -R root:root "$APP_DIR"
(cd "$APP_DIR" && PATH="$NODE_DIR/bin:$PATH" npm ci --omit=dev --no-audit --no-fund)

say "6/10 Secrets (generated here, never leave this server)"
[ -f "$DATA_DIR/master.key" ] || openssl rand -hex 32 > "$DATA_DIR/master.key"
chown pubos:pubos "$DATA_DIR/master.key"; chmod 600 "$DATA_DIR/master.key"
if [ ! -f /etc/pubos.env ]; then
  PW_APP="$(openssl rand -hex 24)"; PW_SITE="$(openssl rand -hex 24)"
  cat > /etc/pubos.env <<EOF
APP_ENV=production
PUBOS_DATABASE_URL=postgres://pubos:${PW_APP}@127.0.0.1:5432/pubos
PUBOS_SITE_DATABASE_URL=postgres://pubos_site:${PW_SITE}@127.0.0.1:5432/pubos
PUBOS_SITE_SLUG=techai
PUBOS_SITE_ORIGIN=https://${BLOG_HOST}
PUBOS_TRUST_PROXY=1
PUBOS_MEDIA_DIR=${DATA_DIR}/media
PUBOS_BACKUP_DIR=${DATA_DIR}/backups
PUBOS_MASTER_KEY_FILE=${DATA_DIR}/master.key
PUBOS_FORM_SECRET=$(openssl rand -hex 32)
PUBOS_SERVICE_SECRET=$(openssl rand -hex 32)
NODE_OPTIONS=--max-old-space-size=256
EOF
fi
chown root:pubos /etc/pubos.env; chmod 640 /etc/pubos.env
pw_of() { grep "^$1=" /etc/pubos.env | cut -d= -f2- | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#'; }
PW_APP="$(pw_of PUBOS_DATABASE_URL)"; PW_SITE="$(pw_of PUBOS_SITE_DATABASE_URL)"

say "7/10 PostgreSQL 16"
if ! rpm -q postgresql-server >/dev/null 2>&1; then
  dnf module reset -y -q postgresql; dnf module enable -y -q postgresql:16
  dnf install -y -q postgresql-server postgresql-contrib
  postgresql-setup --initdb
  sed -i 's/^#\?shared_buffers.*/shared_buffers = 64MB/; s/^#\?max_connections.*/max_connections = 40/' /var/lib/pgsql/data/postgresql.conf
fi
PGV="$(rpm -q --qf '%{VERSION}' postgresql-server | cut -d. -f1)"; [ "$PGV" -ge 15 ] || die "Existing PostgreSQL $PGV is too old (needs 15+). Nothing else changed; send this to Claude."
HBA=/var/lib/pgsql/data/pg_hba.conf
if ! grep -q '# pubos-begin' "$HBA"; then
  { echo '# pubos-begin'; echo 'host pubos pubos,pubos_site 127.0.0.1/32 scram-sha-256'; echo 'host pubos pubos,pubos_site ::1/128 scram-sha-256'; echo '# pubos-end'; cat "$HBA"; } > "$HBA.new"
  chown postgres:postgres "$HBA.new"; chmod 600 "$HBA.new"; mv "$HBA.new" "$HBA"; restorecon "$HBA" 2>/dev/null || true
fi
systemctl enable -q --now postgresql; systemctl reload postgresql
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<EOF
SET password_encryption = 'scram-sha-256';
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pubos') THEN CREATE ROLE pubos LOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pubos_site') THEN CREATE ROLE pubos_site LOGIN; END IF;
END \$\$;
ALTER ROLE pubos WITH LOGIN PASSWORD '${PW_APP}';
ALTER ROLE pubos_site WITH LOGIN PASSWORD '${PW_SITE}';
EOF
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='pubos'" | grep -q 1 || sudo -u postgres createdb -O pubos pubos
runapp() { (cd "$APP_DIR" && sudo -u pubos env $(grep -v '^#' /etc/pubos.env | xargs) "$NODE" "$@"); }
runapp src/migrate.ts up
runapp scripts/seed-registries.ts
runapp scripts/set-site.ts --name TechAI --slug techai --domain "$BLOG_HOST" --kind blog
runapp scripts/set-site.ts --name WorkFromHomeJobAI --slug workfromhomejobai --domain "$JOBS_HOST" --kind jobs

say "8/10 Services"
for s in site dashboard worker; do
  sed "s#/usr/bin/node#$NODE#; s#After=network-online.target postgresql.service#After=network-online.target postgresql.service caddy.service#" \
    "$APP_DIR/deploy/pubos-$s.service" > "/etc/systemd/system/pubos-$s.service"
done
systemctl daemon-reload
systemctl enable -q --now pubos-site pubos-dashboard pubos-worker
systemctl restart pubos-site pubos-dashboard pubos-worker

say "9/10 HTTPS (adds its own file; your other Caddy sites stay as they are)"
cat > /etc/caddy/pubos.caddy <<EOF
${BLOG_HOST}, ${JOBS_HOST} {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:8081
}
# Founder dashboard: password + 6-digit code + lockout. Delete this block to make it SSH-only.
${ADMIN_HOST} {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000"
	header X-Robots-Tag "noindex, nofollow"
	reverse_proxy 127.0.0.1:8082
}
EOF
grep -q 'import /etc/caddy/pubos.caddy' /etc/caddy/Caddyfile || { cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%s)"; echo 'import /etc/caddy/pubos.caddy' >> /etc/caddy/Caddyfile; }
"$CADDY" validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null || die "Caddy config invalid; your previous Caddyfile is saved as /etc/caddy/Caddyfile.bak.*"
systemctl daemon-reload; systemctl enable -q caddy
if systemctl is-active -q caddy; then systemctl reload caddy; else systemctl start caddy; fi
if systemctl is-active -q firewalld; then firewall-cmd -q --permanent --add-service=http --add-service=https; firewall-cmd -q --reload; fi

say "10/10 Domain auto-update (DuckDNS)"
if [ ! -s /etc/duckdns.token ]; then
  read -r -s -p "Paste your DuckDNS token (hidden, stays on this server): " TOK; echo
  [ -n "$TOK" ] || die "No DuckDNS token entered."
  (umask 077; printf '%s' "$TOK" > /etc/duckdns.token)
fi
chmod 600 /etc/duckdns.token
install -m 755 "$APP_DIR/deploy/duckdns-update.sh" /usr/local/bin/duckdns-update.sh
cat > /etc/systemd/system/duckdns.service <<'EOF'
[Unit]
Description=Update DuckDNS IP
[Service]
Type=oneshot
ExecStart=/usr/local/bin/duckdns-update.sh
EOF
cat > /etc/systemd/system/duckdns.timer <<'EOF'
[Unit]
Description=Update DuckDNS IP every 10 minutes
[Timer]
OnBootSec=1min
OnUnitActiveSec=10min
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload; systemctl enable -q --now duckdns.timer
/usr/local/bin/duckdns-update.sh && echo "  DuckDNS updated" || echo "  DuckDNS update failed — check the token."

sleep 4
say "Health check"
curl -fsS http://127.0.0.1:8081/healthz >/dev/null && echo "  site OK" || echo "  site NOT responding: journalctl -u pubos-site -n 50"
curl -fsS -o /dev/null http://127.0.0.1:8082/ && echo "  dashboard OK" || echo "  dashboard NOT responding: journalctl -u pubos-dashboard -n 50"
free -m | awk '/Mem:/{print "  memory used: "$3" / "$2" MB"}'

N="$(runapp -e "import('./src/db.ts').then(async m=>{const r=await m.pool.query(\"SELECT count(*)::int n FROM users WHERE role='owner'\");console.log(r.rows[0].n);await m.pool.end()})")"
if [ "$N" = "0" ]; then
  say "Create your owner login"
  read -r -p "Your email for the dashboard login: " OWNER_EMAIL
  runapp scripts/create-owner.ts "$OWNER_EMAIL"
fi

cat <<EOF

DONE. Open (first HTTPS may take 1-2 minutes):
  Blog      : https://${BLOG_HOST}
  Jobs      : https://${JOBS_HOST}
  Dashboard : https://${ADMIN_HOST}
Publishing is still OFF (kill switch engaged). Finish Dashboard -> Setup, then release it from Dashboard -> Safety.
EOF
