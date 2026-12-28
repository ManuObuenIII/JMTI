#!/bin/bash
# Gets the newest server + app code and restarts; goes back to the old code by itself if the new one
# does not start.   sudo jmti update            (from the code repo, if the server was set up with one)
#                   sudo jmti update file.tgz   (from an update file copied to the server)
set -euo pipefail
APP=/opt/jmti; PREV=/opt/jmti.prev; NEW=/opt/jmti.new
set -a; . /etc/jmti.env; set +a
rm -rf $NEW; 
if [ -n "${1:-}" ]; then mkdir -p $NEW && tar -xzf "$1" -C $NEW
elif [ -n "${REPO_URL:-}" ]; then git clone -q --depth 1 "$REPO_URL" $NEW
else echo "No update source: give an update file, or set REPO_URL in /etc/jmti.env"; exit 1; fi
[ -f $NEW/src/server.js ] && [ -f $NEW/app/Code.gs ] || { echo "Update is missing files"; exit 1; }
cd $NEW && npm ci --omit=dev --no-audit --no-fund -q
rm -rf $PREV; cp -a $APP $PREV
rsync_like() { rm -rf $APP/src $APP/app $APP/tools $APP/deploy $APP/node_modules; cp -a $NEW/src $NEW/app $NEW/tools $NEW/deploy $NEW/node_modules $NEW/package.json $APP/; }
rsync_like; chmod +x $APP/deploy/*.sh $APP/deploy/jmti
systemctl restart jmti; sleep 6
if curl -sf --noproxy '*' -m 10 http://127.0.0.1:${PORT:-8080}/health; then echo; echo "Updated."; rm -rf $NEW
else echo "New code did not start; going back."; rm -rf $APP && mv $PREV $APP && systemctl restart jmti; sleep 5; curl -s --noproxy '*' http://127.0.0.1:${PORT:-8080}/health; exit 1; fi
