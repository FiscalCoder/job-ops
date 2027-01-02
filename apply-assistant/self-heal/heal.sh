#!/usr/bin/env bash
# One self-heal round on app-1 (README.md). Every step runs in a throwaway container; only this
# script can commit and push, and only a patch that passed every check.
set -euo pipefail

DIR=${HEAL_HOME:-/opt/self-heal}
# auto-apply's folder: its log, and "first", the jobs it tries before the others.
AUTO=${AUTO_HOME:-/opt/auto-apply}
# HEAL_USER, HEAL_TENANT, HEAL_TZ, REPO, BRANCH, MODE (suggest|live), PUSH_URL, PUSH_KEY
# shellcheck disable=SC1091
. "$DIR/config"
# tell: to the phone
# shellcheck source=../keeper/tell.sh disable=SC1091
. "$(dirname "$0")/../keeper/tell.sh"

say() { echo "$(date -Is) $*"; }

# step <docker options…> -- <step> [args]: no network, no login, unless given.
step() {
  local opts=()
  while [ "$1" != "--" ]; do opts+=("$1"); shift; done
  shift
  docker run --rm --cpus 1.5 --memory 4g --pids-limit 1000 --cap-drop ALL --security-opt no-new-privileges \
    -v "$DIR/plain/apply-assistant:/heal:ro" "${opts[@]}" self-heal node --no-warnings /heal/self-heal/heal.ts "$@"
}

# auto-apply's look run on one email's link (finish-link.ts). The link signs in: it stays in this
# function's variables, never in a file or the log.
look() {
  local found job link
  found=$(timeout 180 docker exec -i -e HEAL_USER="$HEAL_USER" -e MESSAGE_ID="$1" -w /app/orchestrator job-ops \
    sh -c 'f=$(mktemp -d)/link.mts; cat > "$f"; npx tsx "$f"; rm -rf "$(dirname "$f")"' \
    < "$DIR/base/apply-assistant/self-heal/finish-link.ts" 2>/dev/null | sed -n 's/^HEAL//p') || true
  job=$(jq -r '.jobId // empty' <<<"$found" 2>/dev/null) || true
  link=$(jq -r '.link // empty' <<<"$found" 2>/dev/null) || true
  unset found
  if [ -z "$job" ] || [ -z "$link" ]; then say "look: that email has no link or job"; return 0; fi
  say "look: opening the email's link for $job"
  LOOK_JOB="$job" LOOK_LINK="$link" timeout 50m "$AUTO/auto-apply.sh" 2>&1 | grep '^look: ' | while IFS= read -r l; do say "$l"; done || true
  unset link
  echo "$job" > "$2"
  chown 1000:1000 "$2" # written as root after $io was handed to the agent's uid
}

# While Claude works, its account is read every 10 minutes (claude-login.ts, HEAL_WATCH): at the
# limit set for it, or unreadable twice in a row, the round is stopped, so a round never spends past it.
watch_room() {
  local misses=0 seen
  while sleep "${HEAL_WATCH_SECONDS:-600}"; do
    seen=$(docker exec -i -e HEAL_USER="$HEAL_USER" -e HEAL_TENANT="$HEAL_TENANT" -e HEAL_WATCH="$1" -w /app/orchestrator job-ops \
      sh -c 'f=$(mktemp -d)/login.mts; cat > "$f"; npx tsx "$f"; rm -rf "$(dirname "$f")"' \
      < "$DIR/base/apply-assistant/self-heal/claude-login.ts" 2>/dev/null | sed -n 's/^HEAL//p') || seen=""
    if [ -z "$seen" ]; then
      misses=$((misses + 1)); [ "$misses" -lt 2 ] && continue
      seen='{"go":false,"reason":"its usage could not be read"}'
    fi
    misses=0
    grep -q '"go":true' <<<"$seen" && continue
    say "stopping Claude: $(sed -E 's/.*"reason":"([^"]*)".*/\1/' <<<"$seen")"
    docker stop -t 20 heal-agent >/dev/null 2>&1
    return 0
  done
}

# Held jobs go back to be applied to again; prints how many.
release() {
  docker exec apply-assistant node --no-warnings --import tsx server/src/tools/release-holds.ts --user "$HEAL_USER" "$@" \
    || { say "couldn't put held jobs back" >&2; echo 0; }
}

# The code as published now, in base (git) and plain (without git's files), and the image it needs.
latest() {
  [ -d "$DIR/base/.git" ] || git clone --quiet --branch "$BRANCH" "$REPO" "$DIR/base"
  git -C "$DIR/base" fetch --quiet origin "$BRANCH"
  git -C "$DIR/base" checkout --quiet --force -B "$BRANCH" "origin/$BRANCH"
  git -C "$DIR/base" clean -qfdx
}
unpack() {
  docker build -q -t self-heal -f "$DIR/base/apply-assistant/self-heal/Dockerfile" "$DIR/base/apply-assistant" >/dev/null
  rm -rf "$DIR/plain"; mkdir "$DIR/plain"
  git -C "$DIR/base" archive HEAD | tar -x -C "$DIR/plain"
  chmod -R a+rX "$DIR/plain"
}

# Runs what Claude wrote: no login, no private report, and a network that leads nowhere (with none
# at all, Chrome says "offline" where a test needs a dead link).
check() {
  mkdir -p "$DIR/tests"; rm -rf "${DIR:?}/tests/"*; cp "$DIR/checked.patch" "$DIR/tests/fix.patch"; chown -R 1000:1000 "$DIR/tests"
  step --network heal-sealed --shm-size 1g -v "$DIR/tests:/io/out" -v "$DIR/plain:/base:ro" -- check
}

# The job the fix was about is tried first. Within applying hours that's now, and when something
# else holds it, the next round starts at once and works on that (pick.ts: FOLLOW_ROUNDS).
follow_up() {
  local first hour code
  first=$(step --network none -v "$DIR/io:/io" -- follow)
  [ -n "$first" ] || return 0
  printf '%s\n' "$first" > "$AUTO/state/first.new" && chmod 644 "$AUTO/state/first.new" && mv "$AUTO/state/first.new" "$AUTO/state/first"
  hour=$(TZ="$HEAL_TZ" date +%-H)
  if [ "$hour" -lt 9 ] || [ "$hour" -ge 21 ]; then say "the fixed job goes first when applying starts"; return 0; fi
  systemctl start --no-block auto-apply.service 2>/dev/null || true
  for _ in $(seq "${FOLLOW_MINUTES:-60}"); do
    sleep "${FOLLOW_POLL:-60}"
    install -o 1000 -m 600 "$AUTO/state/log.jsonl" "$DIR/io/private/applied.jsonl" 2>/dev/null || continue
    code=0
    step --network none -e HEAL_TZ="$HEAL_TZ" -e HEAL_AUTO_LOG=/io/private/applied.jsonl -v "$DIR/io:/io" -- retried || code=$?
    case $code in
      0) return 0 ;;
      20) say "the retried job was held again: the next round works on it now"; exec 9>&-; exec bash "$0" ;;
      10) ;;
      *) return 0 ;;
    esac
  done
  say "the fixed job wasn't tried within the hour; the next rounds look again"
}

# How the round ended, in DECISIONS.md and ISSUES.md (io/private).
ended() { step --network none -e HEAL_TZ="$HEAL_TZ" -v "$DIR/io:/io" -- ended "$1" || say "couldn't write the notes"; }

main() {
  exec 9>"$DIR/lock"
  flock -n 9 || { say "already running"; exit 0; }
  umask 077
  local io="$DIR/io"
  mkdir -p "$io/private" "$io/out"
  # The containers run as uid 1000.
  rm -rf "${io:?}/out" "$DIR/work"; mkdir -p "$io/out" "$DIR/work"

  latest

  say "put back, what held them has passed: $(release --temporary)"
  # Emails that ask to finish an application (finish-mails.ts); without them the round still goes on.
  docker exec -i -e HEAL_USER="$HEAL_USER" -w /app/orchestrator job-ops \
    sh -c 'f=$(mktemp -d)/mails.mts; cat > "$f"; npx tsx "$f"; rm -rf "$(dirname "$f")"' \
    < "$DIR/base/apply-assistant/self-heal/finish-mails.ts" 2>/dev/null | sed -n 's/^HEAL//p' > "$io/private/mails.json" || true
  [ -s "$io/private/mails.json" ] || echo "[]" > "$io/private/mails.json"
  # Workday task emails auto-apply finished (apply.ts).
  local done_mails
  done_mails=$(paste -sd, "$AUTO/state/task-done" 2>/dev/null || true)
  docker exec -i apply-assistant node --no-warnings --import tsx server/src/tools/heal-report.ts --user "$HEAL_USER" --days 3 --mails - --done "$done_mails" \
    < "$io/private/mails.json" > "$io/private/input.json" 2> "$io/private/report-error.txt" \
    || { say "the report failed, see io/private/report-error.txt"; inform "Self-heal stopped" "It couldn't read how the applications went"; exit 1; }
  local login token
  login=$(docker exec -i -e HEAL_USER="$HEAL_USER" -e HEAL_TENANT="$HEAL_TENANT" -w /app/orchestrator job-ops \
    sh -c 'f=$(mktemp -d)/login.mts; cat > "$f"; npx tsx "$f"; rm -rf "$(dirname "$f")"' \
    < "$DIR/base/apply-assistant/self-heal/claude-login.ts" | sed -n 's/^HEAL//p')
  [ -n "$login" ] || { say "no Claude login"; tell "Self-heal" "Couldn't use the Claude login"; exit 1; }
  token=$(sed -E 's/.*"token":"([^"]+)".*/\1/' <<<"$login")
  sed -E 's/"token":"[^"]+",//' <<<"$login" > "$io/private/room.json"
  unset login

  docker network inspect heal-sealed >/dev/null 2>&1 \
    || docker network create --internal -o com.docker.network.bridge.gateway_mode_ipv4=isolated heal-sealed >/dev/null
  unpack
  # Claude's copy of it.
  cp -a "$DIR/plain/." "$DIR/work/"
  chown -R 1000:1000 "$io" "$DIR/work"

  step --network none -e HEAL_TZ="$HEAL_TZ" -v "$io:/io" -- pick || { [ $? = 10 ] && exit 0; exit 1; }
  # A site's emails ask to finish applications: auto-apply's browser opens the latest one's link and
  # goes through its steps, stopping before Submit; what it saw is recorded for Claude.
  local mail_id
  mail_id=$(step --network none -v "$io:/io" -- lookmail) || mail_id=""
  [ -z "$mail_id" ] || look "$mail_id" "$io/out/looked.txt"

  # Everything recorded, masked, and the lab to try things in (lab.ts): sealed off like the check.
  local days
  days=$(step --network none -v "$io:/io" -- days)
  docker logs --since "$((days * 24))h" apply-assistant 2>&1 | docker exec -i apply-assistant \
    node --no-warnings --import tsx server/src/tools/heal-evidence.ts --user "$HEAL_USER" --days "$days" --out /tmp/heal-evidence \
    || { say "the recordings couldn't be read"; inform "Self-heal stopped" "It couldn't read the recordings"; exit 1; }
  rm -rf "$io/evidence" "$io/lab"; mkdir -p "$io/lab"
  docker cp -q apply-assistant:/tmp/heal-evidence "$io/evidence"
  docker exec apply-assistant rm -rf /tmp/heal-evidence
  git -C "$DIR/base" log -p -40 --no-merges -- apply-assistant > "$DIR/git-log.txt"
  head -c 1500000 "$DIR/git-log.txt" > "$io/evidence/git-log.txt"; rm "$DIR/git-log.txt"
  chown -R 1000:1000 "$io/evidence" "$io/lab"
  step --network none -v "$io:/io" -- brief
  # Claude's conversation, kept between the two tries of one round only.
  rm -rf "$io/claude"; mkdir -p "$io/claude"; chown 1000:1000 "$io/claude"
  docker rm -f heal-lab >/dev/null 2>&1 || true
  trap 'docker rm -f heal-lab >/dev/null 2>&1; rm -rf "$DIR/io/evidence"' EXIT
  step -d --name heal-lab --init --network heal-sealed --shm-size 1g -v "$DIR/work:/work:ro" -v "$io/evidence:/evidence:ro" -v "$io/lab:/lab" -- lab >/dev/null

  local ok="" watcher
  docker rm -f heal-agent >/dev/null 2>&1 || true
  watch_room "$(sed -nE 's/.*"account":"([^"]*)".*/\1/p' "$io/private/room.json" | grep . || echo "Main Claude")" & watcher=$!
  trap 'kill "${watcher:-}" 2>/dev/null || true; docker rm -f heal-lab >/dev/null 2>&1; rm -rf "$DIR/io/evidence"' EXIT
  for round in 1 2; do
    # The only step with the login and the internet; what it runs goes to the lab.
    CLAUDE_CODE_OAUTH_TOKEN="$token" step --name heal-agent -e CLAUDE_CODE_OAUTH_TOKEN -e HOME=/tmp -v "$io/claude:/tmp/.claude" -v "$io/out:/io/out" -v "$DIR/work:/work" -v "$io/evidence:/evidence:ro" -v "$io/lab:/lab" -- agent \
      || { say "Claude stopped or couldn't be reached; next round"; ended "Claude stopped or couldn't be reached; the issue stays open"; exit 0; }
    step --network none -v "$io:/io" -v "$DIR/plain:/base:ro" -v "$DIR/work:/work:ro" -- guard || { grep -q '^Nothing was changed' "$io/out/failures.txt" && break; continue; }
    cp "$io/out/fix.patch" "$DIR/checked.patch"
    if check; then ok=1; break; fi
    cp "$DIR/tests/failures.txt" "$io/out/failures.txt" 2>/dev/null && chown 1000:1000 "$io/out/failures.txt" || true
  done
  kill "$watcher" 2>/dev/null || true
  unset token
  docker rm -f heal-lab >/dev/null 2>&1 || true

  if [ -z "$ok" ]; then
    step --network none -v "$io:/io" -- state failed
    say "no fix this time"
    ended "No fix. A problem is tried at most twice"
    inform "Self-heal: no fix" "It looked at one problem and found no safe fix. It tries each problem at most twice."
    exit 0
  fi

  cp "$DIR/checked.patch" "$io/out/fix.patch"
  step --network none -v "$io:/io" -- note
  local base="$DIR/base" fix subject kept published="" why=""
  local ssh="ssh -i $PUSH_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new" pushed
  subject=$(cat "$io/out/note/subject.txt")
  kept="$DIR/fixes/$(date +%F-%H%M).patch"
  mkdir -p "$DIR/fixes"
  # Never forced: if someone published meanwhile, the fix goes on top of that and is tested again.
  for turn in 1 2 3; do
    if [ "$turn" != 1 ]; then
      say "someone else published meanwhile: tested again on top of that"
      latest; unpack
      git -C "$base" apply --check --unidiff-zero "$DIR/checked.patch" 2>/dev/null || { why="the same lines were changed meanwhile"; break; }
      check || { why="it doesn't pass together with what was published meanwhile"; break; }
    fi
    git -C "$base" apply --unidiff-zero "$DIR/checked.patch"
    cat "$io/out/note/log.md" >> "$base/apply-assistant/SELF_HEAL_LOG.md"
    cat "$io/out/note/kept.md" >> "$base/apply-assistant/KEPT_FIXES.md"
    git -C "$base" add -A
    git -C "$base" -c user.name="Self-heal" -c user.email="self-heal@users.noreply.github.com" -c core.hooksPath=/dev/null commit -q -m "$subject"
    fix=$(git -C "$base" rev-parse HEAD)
    git -C "$base" format-patch -1 --stdout > "$kept"

    if [ "$MODE" != "live" ]; then
      step --network none -v "$io:/io" -- state fixed
      say "suggested: $subject"
      ended "Suggested only, kept in $kept"
      tell "Self-heal has a fix to look at" "$subject"
      exit 0
    fi
    pushed=$(date -u +%s)
    if GIT_SSH_COMMAND="$ssh" git -C "$base" push --quiet "$PUSH_URL" "HEAD:$BRANCH"; then published=1; break; fi
    why="publishing was refused $turn times"
  done
  if [ -z "$published" ]; then
    step --network none -v "$io:/io" -- state failed
    say "not published, $why: $subject"
    ended "Not published: $why. The fix is kept in $kept"
    inform "Self-heal couldn't publish a fix" "$subject: $why."
    exit 0
  fi
  step --network none -v "$io:/io" -- state fixed
  # Only a change to the server restarts it; one to the extension or auto-apply gives the browser a new image.
  local after=0 built=0
  if grep -q '^+++ b/apply-assistant/server/\(src\|public\)/' "$DIR/checked.patch"; then after=$pushed; fi
  if grep -q '^+++ b/apply-assistant/\(extension/src\|extension/entrypoints\|auto-apply\)/' "$DIR/checked.patch"; then built=$pushed; fi
  if healthy_since "$after"; then
    # The jobs wait for the browser that has the fix.
    if ! browser_since "$built"; then
      say "live, but the browser's new build didn't come: $subject"; ended "Published, but the applying browser wasn't built anew"; inform "Self-heal's fix isn't used yet" "The applying browser wasn't built anew: $subject"
      exit 1
    fi
    local jobs back=0
    jobs=$(step --network none -v "$io:/io" -- jobs)
    [ -z "$jobs" ] || back=$(release --jobs "$jobs" --why "what held it is fixed")
    say "live: $subject ($back put back)"; ended "Live. Jobs put back to apply again: $back"; inform "Self-heal fixed something" "$subject. Jobs put back to apply again: $back." || say "couldn't tell the phone"
    follow_up
  else
    if take_back "$fix"; then
      say "taken back: $subject"; ended "Taken back: the server wasn't healthy after it"; inform "Self-heal took a fix back" "The server wasn't healthy after it: $subject"
    else
      say "couldn't take it back: $subject"; ended "The server isn't healthy after it, and it couldn't be taken back"; tell "Self-heal couldn't take a fix back" "The server isn't healthy after it, please look: $subject"
      exit 1
    fi
  fi
}

# On top of what's published now: someone may have pushed since.
take_back() {
  git -C "$base" fetch --quiet origin "$BRANCH" \
    && git -C "$base" checkout --quiet --force -B "$BRANCH" "origin/$BRANCH" \
    && git -C "$base" -c user.name="Self-heal" -c user.email="self-heal@users.noreply.github.com" revert --no-edit "$1" >/dev/null \
    && GIT_SSH_COMMAND="$ssh" git -C "$base" push --quiet "$PUSH_URL" "HEAD:$BRANCH"
}

# The deploy started by the push replaced the container, and it answers.
healthy_since() {
  # An hour: the deploy waits for an application that's being filled, and for other deploys.
  for _ in $(seq 240); do
    sleep 15
    local started
    started=$(date -d "$(docker inspect -f '{{.State.StartedAt}}' apply-assistant 2>/dev/null || echo 1970-01-01)" +%s)
    [ "$started" -gt "$1" ] && curl -fsS -m 5 http://127.0.0.1:3006/health >/dev/null && return 0
  done
  return 1
}

# The deploy put a browser image with the fix in place.
browser_since() {
  [ "$1" != 0 ] || return 0
  for _ in $(seq 240); do
    [ "$(date -d "$(docker image inspect -f '{{.Metadata.LastTagTime}}' auto-apply 2>/dev/null | sed -E 's/ [+-][0-9]{4} [A-Z]+.*$//')" +%s 2>/dev/null || echo 0)" -gt "$1" ] && return 0
    sleep 15
  done
  return 1
}

main "$@"
exit
