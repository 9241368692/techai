#!/usr/bin/env bash
# TechAI / WorkFromHomeJobAI — one-command installer for a fresh Oracle Cloud "Always Free" Ubuntu 24.04 VM.
# Usage (on the VM, from the unzipped project folder):   sudo bash deploy/install.sh
# Everything it installs is free (Ubuntu packages, Node.js, PostgreSQL, Caddy + Let's Encrypt). It buys nothing.
# Safe to re-run: it keeps existing secrets, database and owner login.
# The kill switch stays ENGAGED: nothing publishes until you release it in the dashboard.
set -euo pipefail

BLOG_HOST="${BLOG_HOST:-techaihub.duckdns.org}"
JOBS_HOST="${JOBS_HOST:-workfromhomejobai.duckdns.org}"
ADMIN_HOST="${ADMIN_HOST:-admin.techaihub.duckdns.org}"
APP_DIR=/opt/publishing-os
DATA_DIR=/var/lib/pubos
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run with sudo:  sudo bash deploy/install.sh"
. /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ] || die "Needs Ubuntu 24.04 (found ${PRETTY_NAME:-unknown}). Recreate the VM with the Ubuntu 24.04 image."
[ -f "$SRC_DIR/package.json" ] || die "Run this from the unzipped project folder."

say "0/9 Memory: add 2 GB swap on small servers"
if [ "$(free -m | awk '/Mem:/{print $2}')" -lt 4000 ] && [ -z "$(swapon --show --noheadings)" ]; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
  chmod 600 /swapfile; mkswap -q /swapfile; swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "1/9 System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates gnupg rsync openssl postgresql iptables-persistent debian-keyring debian-archive-keyring apt-transport-https

say "2/9 Node.js 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".").map(Number).reduce((a,b,i)=>a+b*[1e6,1e3,1][i],0)')" -lt 22018000 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if(a<22||(a===22&&b<18)) process.exit(1)' || die "Node.js 22.18+ required, got $(node -v)"

say "3/9 Caddy (free HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

say "4/9 App user and files"
id pubos >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin pubos
install -d -o pubos -g pubos -m 750 "$DATA_DIR" "$DATA_DIR/media" "$DATA_DIR/backups"
rsync -a --delete --exclude node_modules --exclude reports --exclude .git "$SRC_DIR/" "$APP_DIR/"
chown -R root:root "$APP_DIR"
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)

say "5/9 Secrets (generated here, never leave this server)"
if [ ! -f "$DATA_DIR/master.key" ]; then
  openssl rand -hex 32 > "$DATA_DIR/master.key"
fi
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
EOF
fi
chown root:pubos /etc/pubos.env; chmod 640 /etc/pubos.env
dburl() { grep "^$1=" /etc/pubos.env | cut -d= -f2-; }
PW_APP="$(dburl PUBOS_DATABASE_URL | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#')"
PW_SITE="$(dburl PUBOS_SITE_DATABASE_URL | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#')"

say "6/9 Database"
systemctl enable --now postgresql
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<EOF
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pubos') THEN CREATE ROLE pubos LOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pubos_site') THEN CREATE ROLE pubos_site LOGIN; END IF;
END \$\$;
ALTER ROLE pubos WITH LOGIN PASSWORD '${PW_APP}';
ALTER ROLE pubos_site WITH LOGIN PASSWORD '${PW_SITE}';
EOF
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='pubos'" | grep -q 1 || sudo -u postgres createdb -O pubos pubos
runapp() { (cd "$APP_DIR" && sudo -u pubos env $(grep -v '^#' /etc/pubos.env | xargs) node "$@"); }
runapp src/migrate.ts up
runapp scripts/seed-registries.ts
runapp scripts/set-site.ts --name TechAI --slug techai --domain "$BLOG_HOST" --kind blog
runapp scripts/set-site.ts --name WorkFromHomeJobAI --slug workfromhomejobai --domain "$JOBS_HOST" --kind jobs

say "7/9 Services"
cp "$APP_DIR"/deploy/pubos-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now pubos-site pubos-dashboard pubos-worker
systemctl restart pubos-site pubos-dashboard pubos-worker

say "8/9 HTTPS + firewall"
sed -e "s/techaihub.duckdns.org, workfromhomejobai.duckdns.org/${BLOG_HOST}, ${JOBS_HOST}/" -e "s/\*\.techaihub\.duckdns\.org/*.${BLOG_HOST}/" \
    "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
cat >> /etc/caddy/Caddyfile <<EOF

# Founder dashboard over HTTPS. Protected by password + 6-digit code + lockout. Remove this block to make it SSH-only again.
${ADMIN_HOST} {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000"
	header X-Robots-Tag "noindex, nofollow"
	reverse_proxy 127.0.0.1:8082
}
EOF
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy; systemctl reload caddy || systemctl restart caddy
# Oracle Ubuntu images block 80/443 in iptables by default; open only those two.
for p in 80 443; do
  iptables -C INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$p" -m state --state NEW -j ACCEPT
done
netfilter-persistent save

say "9/9 Domain auto-update (DuckDNS)"
if [ ! -s /etc/duckdns.token ]; then
  read -r -s -p "Paste your DuckDNS token (hidden, stays on this server): " TOK; echo
  [ -n "$TOK" ] || die "No DuckDNS token entered."
  umask 077; printf '%s' "$TOK" > /etc/duckdns.token
fi
chmod 600 /etc/duckdns.token
install -m 755 "$APP_DIR/deploy/duckdns-update.sh" /usr/local/bin/duckdns-update.sh
echo "*/10 * * * * root /usr/local/bin/duckdns-update.sh" > /etc/cron.d/duckdns
/usr/local/bin/duckdns-update.sh || echo "DuckDNS update failed — check the token."

sleep 3
say "Health check"
curl -fsS http://127.0.0.1:8081/healthz && echo "  site OK" || echo "  site NOT responding: journalctl -u pubos-site -n 50"
curl -fsS -o /dev/null http://127.0.0.1:8082/ && echo "  dashboard OK" || echo "  dashboard NOT responding: journalctl -u pubos-dashboard -n 50"

if [ "$(runapp -e "import('./src/db.ts').then(async m=>{const r=await m.pool.query(\"SELECT count(*)::int n FROM users WHERE role='owner'\");console.log(r.rows[0].n);await m.pool.end()})")" = "0" ]; then
  say "Create your owner login"
  read -r -p "Your email for the dashboard login: " OWNER_EMAIL
  runapp scripts/create-owner.ts "$OWNER_EMAIL"
fi

cat <<EOF

DONE. Open (may take 1-2 minutes for HTTPS certificates):
  Blog      : https://${BLOG_HOST}
  Jobs      : https://${JOBS_HOST}
  Dashboard : https://${ADMIN_HOST}
Publishing is still OFF (kill switch engaged). Finish Dashboard -> Setup, then release it from Dashboard -> Safety.
EOF
