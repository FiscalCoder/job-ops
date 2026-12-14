#!/usr/bin/env bash
# The deploy runs it (deploy-auto-apply.yml); settings stay in /opt/self-heal/config.
# The first time, as root on the server: sudo HEAL_USER=<Job Ops user id> HEAL_TOPIC=<ntfy topic> bash install.sh
# Starts in "suggest" mode: fixes are kept in /opt/self-heal/fixes and nothing is pushed.
set -euo pipefail
DIR=/opt/self-heal
BRANCH=${BRANCH:-feature/credit-savings-remote-focus}
REPO=${REPO:-https://github.com/FiscalCoder/job-ops.git}
install -d -m 700 "$DIR"
[ -d "$DIR/base/.git" ] || git clone --quiet --branch "$BRANCH" "$REPO" "$DIR/base"
if [ ! -f "$DIR/config" ]; then
  cat > "$DIR/config" <<C
HEAL_USER=${HEAL_USER:?}
HEAL_TENANT=${HEAL_TENANT:-tenant_default}
HEAL_TZ=Asia/Kolkata
REPO=$REPO
BRANCH=$BRANCH
MODE=suggest
PUSH_URL=git@github.com:FiscalCoder/job-ops.git
PUSH_KEY=$DIR/push_key
TOPIC=${HEAL_TOPIC:-}
C
  chmod 600 "$DIR/config"
fi
here=$(cd "$(dirname "$0")" && pwd)
install -m 644 "$here"/self-heal.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now self-heal.timer
