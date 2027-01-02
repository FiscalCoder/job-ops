#!/usr/bin/env bash
# Applying (README.md), from auto-apply.timer: jobs one after the other until one is sent, then it
# waits for the next turn.
# By hand, SEND=20: one after the other, at any hour, until 20 are sent or two hours have passed.
set -euo pipefail
SEND=${SEND:-0}
[ "$SEND" = 0 ] || EXTRA=100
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
  # Self-heal's look run (LOOK_JOB, LOOK_LINK) waits for the round going on; a round doesn't.
  if [ -n "${LOOK_JOB:-}" ]; then flock -w 1800 9 || { echo "look: a round or deploy kept going"; return 0; }
  else flock -n 9 || { echo "already running, or a deploy is"; return 0; }; fi
  [ ! -e "$DIR/pause" ] || { echo "paused ($DIR/pause)"; return 0; }
  local own token
  own=$(curl -fsS -m 15 https://www.cloudflare.com/cdn-cgi/trace | sed -n 's/^ip=//p') || true
  [ -n "$own" ] || { echo "the server has no internet"; return 0; }
  token=$(docker exec -i -e APPLY_USER="$APPLY_USER" -e APPLY_TENANT="$APPLY_TENANT" -e JWT_EXPIRY_SECONDS=12000 -w /app/orchestrator job-ops \
    sh -c 'f=$(mktemp -d)/token.mts; cat > "$f"; npx tsx "$f"; rm -rf "$(dirname "$f")"' < "$DIR/token.ts" | sed -n 's/^TOKEN=//p')
  [ -n "$token" ] || { echo "Job Ops gave no login"; return 1; }
  docker rm -f auto-apply >/dev/null 2>&1 || true
  clear_waiting
  # A free place for a stuck form that waits for you (hand-over.ts); self-heal's look run never waits.
  local slot=3 stay="" phone="" s
  for s in 2 1; do [ -n "$(docker ps -q --filter "name=^auto-apply-waits-$s\$")" ] || slot=$s; done
  [ "$slot" = 3 ] || [ -n "${LOOK_JOB:-}" ] || phone=$(docker exec auto-apply-exit tailscale ip -4 2>/dev/null | head -n 1) || true
  [ -d "$DIR/state/profile" ] || { mkdir "$DIR/state/profile"; chown --reference="$DIR/state" "$DIR/state/profile"; }
  # The waiting browser keeps its profile; the next round goes on with this copy, made while nothing uses it.
  rm -rf "$DIR/state/profile.next"
  if [ -n "$phone" ]; then
    stay=$slot
    mkdir "$DIR/state/profile.next"
    tar -C "$DIR/state/profile" --exclude='*Cache*' -cf - . | tar -C "$DIR/state/profile.next" -xpf -
    chown --reference="$DIR/state" "$DIR/state/profile.next"
  fi
  # Inside the exit's network, so nothing it opens can leave any other way. No rights, no login
  # but this one, and only its own folder.
  TOKEN=$token docker run -d --init --name auto-apply --network container:auto-apply-exit \
    --cap-drop ALL --security-opt no-new-privileges --memory 3g --cpus 1.5 --shm-size 1g --pids-limit 1000 \
    -e TOKEN -e LOOK_JOB -e LOOK_LINK -e EXTRA="${EXTRA:-0}" -e OWN_IP="$own" -e JOB_OPS_URL=http://job-ops:3001 -e SERVER_URL=http://apply-assistant:3006 \
    -e CHROMIUM_ARGS="--no-sandbox" -e STAY="$stay" -e PHONE_HOST="$phone" -e PROFILE_DIR=/profile -v "$DIR/state:/state" -v "$DIR/state/profile:/profile" auto-apply \
    xvfb-run -n "9$slot" -s "-screen 0 1366x900x24" node --no-warnings apply-assistant/auto-apply/apply.ts >/dev/null
  local line title text link code logs
  exec 8< <(exec 9>&-; exec timeout -k 30 45m docker logs -f auto-apply 2>&1)
  logs=$!
  while IFS= read -r line <&8; do
    case $line in
      STAYS$'\t'*)
        IFS=$'\t' read -r _ title text link <<< "$line"
        docker rename auto-apply "auto-apply-waits-$slot"
        mv "$DIR/state/profile" "$DIR/state/profile.waits-$slot"
        mv "$DIR/state/profile.next" "$DIR/state/profile"
        tell_link "$title" "$text
Tap to open it (Tailscale on). Put it right and go on: the pages after it are filled for you, Submit is yours. Open until $(TZ=Asia/Kolkata date -d '+2 hours' +%H:%M)." "$link"
        kill "$logs" 2>/dev/null || true
        exec 8<&-
        return 0 ;;
      TELL$'\t'*) IFS=$'\t' read -r _ title text <<< "$line"; tell "$title" "$(printf '%b' "$text")" ;;
      INFORM$'\t'*) IFS=$'\t' read -r _ title text <<< "$line"; inform "$title" "$(printf '%b' "$text")" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done
  exec 8<&-
  # Still going after 45 minutes: cut off here.
  [ -z "$(docker ps -q --filter 'name=^auto-apply$')" ] || sleep 2
  code=$(docker inspect -f '{{.State.Running}} {{.State.ExitCode}}' auto-apply 2>/dev/null || echo "false 1")
  docker rm -f auto-apply >/dev/null 2>&1 || true
  [ "$code" = "false 0" ]
}

# Browsers that waited for you and are done.
clear_waiting() {
  local s
  for s in 1 2; do
    [ -z "$(docker ps -q --filter "name=^auto-apply-waits-$s\$")" ] || continue
    docker rm -f "auto-apply-waits-$s" >/dev/null 2>&1 || true
    rm -rf "$DIR/state/profile.waits-$s"
  done
}

lines() { wc -l < "$DIR/state/log.jsonl" 2>/dev/null || echo 0; }
export BEGAN=${BEGAN:-$(date +%s)}
before=$(lines)
export FIRST=${FIRST:-$before}
main "$@" || { code=$?; [ "$SEND" -gt 0 ] || exit $code; }
if [ "$SEND" -gt 0 ]; then
  sent=$(tail -n "+$((FIRST + 1))" "$DIR/state/log.jsonl" 2>/dev/null | grep -c '"outcome":"submitted"' || true)
  if [ "$sent" -lt "$SEND" ] && [ $(($(date +%s) - BEGAN)) -lt 7200 ]; then
    rm -f "$DIR/failed"
    exec 9>&-
    # Nothing tried: the timer's turn, a deploy, no connection or no room at Claude.
    [ "$(lines)" -gt "$before" ] || sleep "${PAUSE:-60}"
    exec "$0"
  fi
  echo "$sent of $SEND sent"
  exit
fi
# Held or closed doesn't take a turn: the next job starts at once. Not after eight minutes, so the
# service's time limit never cuts an application off; the timer goes on from there.
if [ "$(lines)" -gt "$before" ] && tail -n 1 "$DIR/state/log.jsonl" | grep -qE '"outcome":"(held|closed)"' && [ $(($(date +%s) - BEGAN)) -lt 480 ]; then
  rm -f "$DIR/failed"
  exec 9>&-
  exec "$0"
fi
exit
