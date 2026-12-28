#!/bin/bash
# JMTI voice calls: installs the TURN relay (coturn) on this server, once, after `jmti update` with the calls
# update:   sudo bash /opt/jmti/deploy/calls-setup.sh
# The relay carries a call's voice only when the two phones cannot reach each other directly (common on
# Smart/Globe/DITO mobile data). Free: it runs on this machine; a voice call uses about 0.5 MB a minute.
# Google Cloud firewall must allow: UDP+TCP 3478 and UDP 49160-49200 (see the steps MANU got).
set -euo pipefail
ENVF=/etc/jmti.env
set -a; . $ENVF; set +a
export DEBIAN_FRONTEND=noninteractive
command -v turnserver >/dev/null || { apt-get update -q; apt-get install -yq coturn; }

PUB=$(curl -s -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip || true)
PRIV=$(curl -s -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/ip || true)
[ -n "$PUB" ] || PUB=$(curl -s -m 5 https://api.ipify.org)
[ -n "$PRIV" ] || PRIV=$(hostname -I | awk '{print $1}')
SECRET=${TURN_SECRET:-}
[ -n "$SECRET" ] || SECRET=$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)

cat > /etc/turnserver.conf <<X
# JMTI voice calls relay (made by calls-setup.sh)
listening-port=3478
listening-ip=$PRIV
relay-ip=$PRIV
external-ip=$PUB/$PRIV
min-port=49160
max-port=49200
realm=${DOMAIN}
use-auth-secret
static-auth-secret=$SECRET
fingerprint
no-cli
no-tls
no-dtls
no-multicast-peers
denied-peer-ip=10.0.0.0-10.255.255.255
allowed-peer-ip=$PRIV
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
total-quota=60
user-quota=4
max-bps=256000
stale-nonce=600
log-file=syslog
simple-log
X
sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn 2>/dev/null || echo 'TURNSERVER_ENABLED=1' > /etc/default/coturn

# tell the JMTI server the relay's login secret and address
grep -q '^TURN_SECRET=' $ENVF && sed -i "s/^TURN_SECRET=.*/TURN_SECRET=$SECRET/" $ENVF || echo "TURN_SECRET=$SECRET" >> $ENVF
grep -q '^TURN_HOST=' $ENVF && sed -i "s/^TURN_HOST=.*/TURN_HOST=$DOMAIN/" $ENVF || echo "TURN_HOST=$DOMAIN" >> $ENVF

systemctl enable coturn >/dev/null 2>&1 || true
systemctl restart coturn
systemctl restart jmti
sleep 5
echo
if systemctl is-active --quiet coturn; then echo "Call relay: running"; else echo "Call relay: NOT running (sudo journalctl -u coturn -n 30)"; fi
curl -sf --noproxy '*' -m 10 http://127.0.0.1:${PORT:-8080}/health >/dev/null && echo "JMTI server: running" || echo "JMTI server: NOT running (jmti logs)"
echo "Relay address: $DOMAIN (public IP $PUB). Next: open the firewall ports in Google Cloud, then try a call on mobile data."
