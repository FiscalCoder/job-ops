#!/usr/bin/env bash
# One round of applying (README.md), from auto-apply.timer: at most one application.
set -euo pipefail
DIR=${AUTO_HOME:-/opt/auto-apply}
# APPLY_USER, APPLY_TENANT
# shellcheck disable=SC1091
. "$DIR/config"
# shellcheck disable=SC1091
. "${TELL:-/opt/keeper/tell.sh}"

# Counted for the keeper: rounds in a row that ended with an error.
trap 'code=$?; if [ $code = 0 ]; then rm -f "$DIR/failed"; else echo $(($(cat "$DIR/failed" 2>/dev/null || echo 0) + 1)) > "$DIR/failed"; fi' EXIT

main() {
  # Held for the whole round; deploys wait for it before they restart anything.
  exec 9> "$DIR/lock"
  flock -n 9 || { echo "already running, or a deploy is"; exit 0; }
  [ ! -e "$DIR/pause" ] || { echo "paused ($DIR/pause)"; exit 0; }
  local own token
  own=$(curl -fsS -m 15 https://www.cloudflare.com/cdn-cgi/trace | sed -n 's/^ip=//p') || true
  [ -n "$own" ] || { echo "the server has no internet"; exit 0; }
  token=$(docker exec -i -e APPLY_USER="$APPLY_USER" -e APPLY_TENANT="$APPLY_TENANT" -e JWT_EXPIRY_SECONDS=7200 -w /app/orchestrator job-ops \
    sh -c 'f=$(mktemp -d)/token.mts; cat > "$f"; npx tsx "$f"; rm -rf "$(dirname "$f")"' < "$DIR/token.ts" | sed -n 's/^TOKEN=//p')
  [ -n "$token" ] || { echo "Job Ops gave no login"; exit 1; }
  docker rm -f auto-apply >/dev/null 2>&1 || true
  # Inside the exit's network, so nothing it opens can leave any other way. No rights, no login
  # but this one, and only its own folder.
  TOKEN=$token timeout -k 30 45m docker run --rm --init --name auto-apply --network container:auto-apply-exit \
    --cap-drop ALL --security-opt no-new-privileges --memory 3g --cpus 1.5 --shm-size 1g --pids-limit 1000 \
    -e TOKEN -e OWN_IP="$own" -e JOB_OPS_URL=http://job-ops:3001 -e SERVER_URL=http://apply-assistant:3006 \
    -e CHROMIUM_ARGS="--no-sandbox" -v "$DIR/state:/state" auto-apply \
    | while IFS= read -r line; do
        case $line in
          TELL$'\t'*) IFS=$'\t' read -r _ title text <<< "$line"; tell "$title" "$(printf '%b' "$text")" ;;
          *) printf '%s\n' "$line" ;;
        esac
      done
}

main "$@"
exit
