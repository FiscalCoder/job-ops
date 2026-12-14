#!/usr/bin/env bash
# As root on the server; the deploy runs it (deploy-auto-apply.yml). Settings stay in /opt/keeper/config.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
install -d -m 700 /opt/keeper
install -m 755 "$here"/{keeper.sh,diagnose.py} /opt/keeper/
install -m 644 "$here/tell.sh" /opt/keeper/tell.sh
if [ ! -f /opt/keeper/config ]; then
  # The phone topic self-heal already uses.
  { grep '^TOPIC=' /opt/self-heal/config 2>/dev/null || echo 'TOPIC='; } > /opt/keeper/config
  chmod 600 /opt/keeper/config
fi
install -m 644 "$here"/keeper.{service,timer} "$here/keeper-diagnose.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now keeper.timer
