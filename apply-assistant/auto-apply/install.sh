#!/usr/bin/env bash
# As root on the server; the deploy runs it (deploy-auto-apply.yml). Settings stay in
# /opt/auto-apply/config. Nothing is applied to until you switch it on in Job Ops (Settings,
# Automatic runs).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
DIR=/opt/auto-apply
install -d -m 700 "$DIR"
# The container runs as uid 1000.
install -d -m 700 -o 1000 -g 1000 "$DIR/state"
install -m 755 "$here/auto-apply.sh" "$DIR/auto-apply.sh"
install -m 644 "$here/token.ts" "$DIR/token.ts"
if [ ! -f "$DIR/config" ]; then
  # The user self-heal already works for.
  sed -n 's/^HEAL_USER=/APPLY_USER=/p; s/^HEAL_TENANT=/APPLY_TENANT=/p' /opt/self-heal/config > "$DIR/config"
  chmod 600 "$DIR/config"
fi
# The two apps next door are reached directly; the container's own rules let through nothing else.
# Only when it isn't so yet: setting it can drop the connection for a moment.
docker exec auto-apply-exit tailscale debug prefs | grep -q '"ExitNodeAllowLANAccess": true' \
  || docker exec auto-apply-exit tailscale set --exit-node-allow-lan-access=true
install -m 644 "$here"/auto-apply.{service,timer} "$here"/retailor.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now auto-apply.timer retailor.timer
