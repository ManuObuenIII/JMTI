#!/bin/bash
# Database backup: every run keeps a local copy (2 days of 2-hourly copies); the 1 AM run also uploads it
# to Google Drive (folder JMTI SERVER BACKUPS, 30 days kept). Run as user jmti.
set -euo pipefail
DATA=${DATA_DIR:-/var/lib/jmti}; DIR=$DATA/backups; mkdir -p $DIR
F=$DIR/jmti-$(date +%Y%m%d-%H%M).dump
pg_dump -Fc -Z 6 -f "$F.part" "$DATABASE_URL" && mv "$F.part" "$F"
find $DIR -name 'jmti-*.dump' -mtime +2 -delete
echo "backup $(du -h "$F" | cut -f1) $F"
if [ "$(date +%H)" = "01" ] || [ "${1:-}" = "upload" ]; then
  cd /opt/jmti && node tools/drive-backup.js "$F" || { /opt/jmti/deploy/alert.sh "Server backup to Google Drive FAILED at $(date '+%b %d %H:%M'). The copy on the server is fine: $F"; exit 1; }
fi
