#!/bin/bash
# Hourly: disk space, server answering, recent backup. Problems go to the JMTI ALERTS chat.
DATA=${DATA_DIR:-/var/lib/jmti}
USED=$(df --output=pcent / | tail -1 | tr -dc 0-9)
MSG=""
[ "$USED" -ge 85 ] && MSG="$MSG Disk is ${USED}% full (old backups are in $DATA/backups)."
curl -sf --noproxy '*' -m 10 http://127.0.0.1:${PORT:-8080}/health >/dev/null || { systemctl restart jmti; sleep 8; curl -sf --noproxy '*' -m 10 http://127.0.0.1:${PORT:-8080}/health >/dev/null && MSG="$MSG The server was not answering and was restarted." || MSG="$MSG The server is DOWN and did not restart."; }
LAST=$(find $DATA/backups -name 'jmti-*.dump' -mmin -300 | head -1)
[ -z "$LAST" ] && MSG="$MSG No database backup in the last 5 hours."
[ -n "$MSG" ] && /opt/jmti/deploy/alert.sh "JMTI server check:$MSG"
exit 0
