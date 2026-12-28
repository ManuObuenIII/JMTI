#!/bin/bash
# JMTI server install for a fresh Google Cloud VM (Ubuntu 24.04 LTS), run once as root from the
# unpacked server folder:   sudo bash deploy/install.sh
# Sets up: Postgres, Node 22, the JMTI server (systemd, restarts by itself), HTTPS with Caddy on
# <ip>.sslip.io (no domain to buy), backups every 2 h + nightly copy to Google Drive, automatic security
# updates, an hourly disk/health check that alerts the JMTI ALERTS chat, and the `jmti` command.
set -euo pipefail
# Cloud SQL (Google's managed Postgres) instead of Postgres on this machine:
#   sudo bash deploy/install.sh cloudsql <instance connection name, like jmti-123:asia-southeast1:jmti-db>
# It asks for the "postgres" user password set when the Cloud SQL instance was made.
MODE=${1:-local}; CSQL=${2:-}
if [ "$MODE" = cloudsql ]; then
  [ -n "$CSQL" ] || { echo "Give the instance connection name (Cloud SQL > instance > Overview)"; exit 1; }
  [ -n "${PGPASS_IN:-}" ] || { read -rsp "Cloud SQL postgres password: " PGPASS_IN; echo; }
fi
SRC=$(cd "$(dirname "$0")/.." && pwd)
APP=/opt/jmti; DATA=/var/lib/jmti; ENVF=/etc/jmti.env
say() { echo; echo "== $*"; }

say "Time zone Manila, swap"
timedatectl set-timezone Asia/Manila || true
if ! swapon --show | grep -q /swapfile; then fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

say "Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -yq curl ca-certificates gnupg git xz-utils unattended-upgrades $( [ "$MODE" = cloudsql ] && echo postgresql-client || echo postgresql postgresql-contrib )
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  ARCH=$(dpkg --print-architecture | sed 's/amd64/x64/'); V=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o "node-v22[^ ]*-linux-$ARCH.tar.xz" | head -1)
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$V" | tar -xJ -C /usr/local --strip-components=1
fi
command -v caddy >/dev/null || apt-get install -yq caddy

say "Automatic security updates (reboot at 3:30 AM if needed)"
cat > /etc/apt/apt.conf.d/52jmti <<'X'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
X

say "User and folders"
id jmti >/dev/null 2>&1 || useradd --system --home $DATA --shell /usr/sbin/nologin jmti
mkdir -p $APP $DATA/backups $DATA/drive
if [ "$SRC" != "$APP" ]; then cp -a "$SRC"/. $APP/; fi
rm -rf $APP/data $APP/var $APP/shots
chown -R jmti:jmti $DATA; chmod 750 $DATA

say "Database ($MODE)"
if [ "$MODE" = cloudsql ]; then
  # Cloud SQL Auth Proxy: a private, encrypted link from this machine to the database (no open database port)
  if [ ! -x /usr/local/bin/cloud-sql-proxy ]; then
    curl -fsSL -o /usr/local/bin/cloud-sql-proxy https://storage.googleapis.com/cloud-sql-connectors/cloud-sql-proxy/v2.14.1/cloud-sql-proxy.linux.amd64
    chmod +x /usr/local/bin/cloud-sql-proxy
  fi
  cat > /etc/systemd/system/cloud-sql-proxy.service <<X
[Unit]
Description=Cloud SQL Auth Proxy for JMTI
After=network-online.target
Wants=network-online.target
[Service]
ExecStart=/usr/local/bin/cloud-sql-proxy --address 127.0.0.1 --port 5432 $CSQL
Restart=always
RestartSec=2
User=nobody
[Install]
WantedBy=multi-user.target
X
  systemctl daemon-reload; systemctl enable --now cloud-sql-proxy
  PSQL() { PGPASSWORD="$PGPASS_IN" psql -h 127.0.0.1 -U postgres -d postgres -qtAc "$1"; }
  for i in $(seq 1 30); do PSQL "select 1" >/dev/null 2>&1 && break; sleep 2; done
  PSQL "select 1" >/dev/null || { echo "Cannot reach Cloud SQL. Check: the machine has 'Allow full access to all Cloud APIs', its service account has the Cloud SQL Client role, the Cloud SQL Admin API is on, and the password."; exit 1; }
  DBPSQL() { PSQL "$1"; }
else
  systemctl enable --now postgresql; for i in $(seq 1 20); do sudo -u postgres psql -qc "select 1" >/dev/null 2>&1 && break; sleep 1; done
  DBPSQL() { sudo -u postgres psql -qtAc "$1"; }
fi
if [ ! -f $ENVF ]; then
  PW=$(head -c 18 /dev/urandom | base64 | tr -dc A-Za-z0-9)
  DBPSQL "CREATE ROLE jmti LOGIN PASSWORD '$PW'" 2>/dev/null || DBPSQL "ALTER ROLE jmti PASSWORD '$PW'"
  DBPSQL "CREATE DATABASE jmti OWNER jmti" 2>/dev/null || true
  [ "$MODE" = cloudsql ] && DBPSQL "GRANT jmti TO postgres" 2>/dev/null || true
  [ -n "${DOMAIN:-}" ] || IP=$(curl -s -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip || curl -s -m 5 https://api.ipify.org)
  [ -n "${DOMAIN:-}" ] || DOMAIN="$(echo "$IP" | tr . -).sslip.io"
  cat > $ENVF <<X
DATABASE_URL=postgres://jmti:$PW@127.0.0.1/jmti
APP_DIR=$APP/app
DATA_DIR=$DATA
PORT=8080
DOMAIN=$DOMAIN
PUBLIC_URL=https://$DOMAIN
OWNER_EMAIL=jmagtalastruckinginc@gmail.com
RUN_TRIGGERS=1
WRITEBACK=0
MAPS_API_KEY=
X
  chmod 600 $ENVF
fi
set -a; . $ENVF; set +a

say "Node packages"
cd $APP && npm ci --omit=dev --no-audit --no-fund -q
chown -R root:root $APP

say "Server service"
cat > /etc/systemd/system/jmti.service <<X
[Unit]
Description=JMTI server
After=network-online.target postgresql.service cloud-sql-proxy.service
Wants=network-online.target
[Service]
User=jmti
EnvironmentFile=$ENVF
WorkingDirectory=$APP
ExecStart=$(command -v node) --max-old-space-size=2048 src/server.js
Restart=always
RestartSec=2
TimeoutStopSec=30
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=$DATA /tmp
[Install]
WantedBy=multi-user.target
X

say "HTTPS (Caddy) for $DOMAIN"
cat > /etc/caddy/Caddyfile <<X
$DOMAIN {
	reverse_proxy 127.0.0.1:8080
	request_body {
		max_size 60MB
	}
}
X

say "Backups and checks"
cat > /etc/systemd/system/jmti-backup.service <<X
[Unit]
Description=JMTI database backup
[Service]
Type=oneshot
User=jmti
EnvironmentFile=$ENVF
ExecStart=$APP/deploy/backup.sh
X
cat > /etc/systemd/system/jmti-backup.timer <<X
[Unit]
Description=JMTI backup every 2 hours
[Timer]
OnCalendar=*-*-* 00/2:15:00
Persistent=true
[Install]
WantedBy=timers.target
X
cat > /etc/systemd/system/jmti-check.service <<X
[Unit]
Description=JMTI disk and health check
[Service]
Type=oneshot
EnvironmentFile=$ENVF
ExecStart=$APP/deploy/check.sh
X
cat > /etc/systemd/system/jmti-check.timer <<X
[Unit]
Description=JMTI check every hour
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
X
cat > /etc/systemd/system/jmti-writeback.service <<X
[Unit]
Description=JMTI copy back to the Google Sheet (2 weeks after the switch, when WRITEBACK=1)
[Service]
Type=oneshot
User=jmti
EnvironmentFile=$ENVF
WorkingDirectory=$APP
ExecStart=/bin/sh -c '[ "\$\$WRITEBACK" = 1 ] || exit 0; $(command -v node) tools/writeback.js || $APP/deploy/alert.sh "Nightly copy back to the Google Sheet FAILED. The server is fine; the Sheet is a day behind."'
X
cat > /etc/systemd/system/jmti-writeback.timer <<X
[Unit]
Description=JMTI nightly copy back to the Sheet
[Timer]
OnCalendar=*-*-* 00:30:00
Persistent=true
[Install]
WantedBy=timers.target
X
ln -sf $APP/deploy/jmti /usr/local/bin/jmti
chmod +x $APP/deploy/*.sh $APP/deploy/jmti

systemctl daemon-reload
systemctl enable --now jmti jmti-backup.timer jmti-check.timer jmti-writeback.timer
systemctl restart caddy
sleep 4
say "Done"
jmti status || true
echo
echo "App address:   $PUBLIC_URL"
echo "Google connect: $(jmti setup-link)"
echo "Open the Google connect link in a browser next (see the setup steps)."
