#!/bin/bash
# Posts a message to the JMTI ALERTS chat through the running server; also kept in the system log.
logger -t jmti-alert "$1"
KEY=$(cat ${DATA_DIR:-/var/lib/jmti}/setup-key 2>/dev/null)
curl -s --noproxy '*' -m 30 -H "x-admin-key: $KEY" -H 'content-type: application/json' --data-binary "$(node -e 'console.log(JSON.stringify({fn:"botPost_",args:[process.argv[1]]}))' -- "$1")" http://127.0.0.1:${PORT:-8080}/admin/run >/dev/null || true
