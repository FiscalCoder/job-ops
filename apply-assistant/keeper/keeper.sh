#!/usr/bin/env bash
# Keeps what the job applications need running (README.md). Every few minutes, as root, from
# keeper.timer. Fixed rules, no Claude: it has to work when everything else doesn't. What the rules
# can't put right is left to diagnose.py, at most twice a day.
# Never `set -e`: one check that breaks must not stop the others.
set -uo pipefail

DIR=${KEEPER_HOME:-/opt/keeper}
# TOPIC, optional.
# shellcheck disable=SC1091
[ -f "$DIR/config" ] && . "$DIR/config"
STATE=$DIR/state
export OUTBOX=$DIR/outbox
# shellcheck source=tell.sh disable=SC1091
. "$(dirname "$0")/tell.sh"
AFTER_FAILS=2              # a deploy or a blip is over by the second look
MAX_FIXES=3                # per problem, in FIX_WINDOW
FIX_WINDOW=$((6 * 3600))
REMIND_EVERY=$((12 * 3600))
DATA=${DATA:-/srv/job-ops/data}
DISK_CLEAN=80
DISK_FULL=92
now=$(date +%s)

say() { echo "$*"; }
read_or() { cat "$STATE/$1" 2>/dev/null || echo "$2"; }
put() { printf '%s' "$2" > "$STATE/$1"; }

# To the phone, through the ntfy login Job Ops already has. Updates (tell.sh's inform) go to a topic of
# their own at low priority: no sound, no vibration.
send() {
  local topic=$TOPIC priority=3
  [ -z "$3" ] || { topic=$TOPIC-updates; priority=2; }
  docker exec -e T="$topic" -e PRIORITY="$priority" -e TITLE="$1" -e TEXT="$2" -e LINK="${4:-}" job-ops node -e '
    fetch(process.env.NTFY_URL.replace(/\/+$/,""),{method:"POST",signal:AbortSignal.timeout(15000),headers:{authorization:"Bearer "+process.env.NTFY_TOKEN},
    body:JSON.stringify({topic:process.env.T,title:process.env.TITLE,message:process.env.TEXT,priority:Number(process.env.PRIORITY),...(process.env.LINK?{click:process.env.LINK,actions:[{action:"view",label:"Open",url:process.env.LINK}]}:{})})}).then(r=>process.exit(r.ok?0:r.status>=400&&r.status<500&&![401,403,429].includes(r.status)?2:1),()=>process.exit(1))' >/dev/null 2>&1
}
# What tell.sh left, from here and from the other scripts, oldest first; what can't be sent waits.
# One message ntfy refuses (too long: over 4096 bytes) held up every one after it for two weeks: it's
# cut short, and one still refused is put aside.
flush() {
  [ -n "${TOPIC:-}" ] || return 0
  local file text code quiet link
  for file in $(ls "$OUTBOX" 2>/dev/null | sort | head -n 20); do
    text=$(tail -n +2 "$OUTBOX/$file")
    link=; [[ $file != *.link ]] || { link=${text%%$'\n'*}; text=${text#*$'\n'}; }
    [ "$(printf '%s' "$text" | wc -c)" -le 3500 ] || text="$(printf '%s' "$text" | head -c 3400 | iconv -c -f UTF-8 -t UTF-8)… (cut short)"
    quiet=; [[ $file != *.quiet ]] || quiet=1
    code=0; send "$(head -n 1 "$OUTBOX/$file")" "$text" "$quiet" "$link" || code=$?
    case $code in
      0) rm -f "$OUTBOX/$file" ;;
      2) say "ntfy refused a message: put aside"; mkdir -p "$DIR/refused"; mv "$OUTBOX/$file" "$DIR/refused/" ;;
      *) return 0 ;;
    esac
  done
}

# check <name> <what it is> <test> [fix]: fixes after AFTER_FAILS looks, MAX_FIXES times, then
# tells you and opens a case for diagnose.py; tells you too when it's back after that.
check() {
  local name=$1 what=$2 test=$3 fix=${4:-}
  local fails fixes told why
  if why=$($test 2>&1); then
    if [ "$(read_or "$name.told" 0)" != 0 ]; then inform "Working again" "$what"; fi
    [ "$(read_or "$name.fails" 0)" = 0 ] || say "ok again: $name"
    rm -f "$STATE/$name.fails" "$STATE/$name.told" "$STATE/$name.open"
    return 0
  fi
  fails=$(($(read_or "$name.fails" 0) + 1)); put "$name.fails" "$fails"
  say "failing ($fails): $name: ${why:0:200}"
  [ "$fails" -ge "$AFTER_FAILS" ] || return 1
  fixes=$(read_or "$name.fixes" "" | tr ' ' '\n' | awk -v from=$((now - FIX_WINDOW)) '$1 > from' | tr '\n' ' ')
  if [ -n "$fix" ] && [ "$(wc -w <<<"$fixes")" -lt "$MAX_FIXES" ]; then
    put "$name.fixes" "$fixes$now"
    say "fixing: $name: $fix"
    $fix 2>&1 | tail -n 3
    return 1
  fi
  # Someone else's machine or a sign-in: Claude couldn't do more than tell you either.
  case $name in exit-login | exit-online) ;; *) put "$name.open" "$what: ${why:0:300}${fix:+ (restarted $MAX_FIXES times, no better)}" ;; esac
  told=$(read_or "$name.told" 0)
  if [ $((now - told)) -ge "$REMIND_EVERY" ]; then
    put "$name.told" "$now"
    tell "Needs a look: $what" "${why:0:160}${fix:+ (restarted $MAX_FIXES times, no better)}"
  fi
  return 1
}

# --- what is looked at -----------------------------------------------------------------------
docker_up() { timeout 20 docker info >/dev/null 2>&1 || { echo "Docker doesn't answer"; return 1; }; }
container_up() {
  local state
  state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1" 2>/dev/null) || { echo "$1 is gone"; return 1; }
  case $state in
    "running healthy" | "running starting" | "running ") return 0 ;;
    *) echo "$1 is $state"; return 1 ;;
  esac
}
answers() { curl -fsS -m 15 -o /dev/null "$1" || return 1; }
unit_up() { systemctl is-active --quiet "$1" || { echo "$1 isn't running"; return 1; }; }
rounds_ok() { local n; n=$(cat "${AUTO_HOME:-/opt/auto-apply}/failed" 2>/dev/null || echo 0); [ "$n" -lt 3 ] || { echo "$n rounds in a row ended with an error"; return 1; }; }
# younger <hours> <folder> <files>
younger() { [ -n "$(find "$2" -maxdepth 1 -name "$3" -mmin "-$(($1 * 60))" 2>/dev/null | head -n 1)" ] || { echo "no $3 of the last $1 hours"; return 1; }; }
searched() {
  python3 - "$DATA/jobs.db" <<'PY' || { echo "no job search finished in the last 50 hours"; return 1; }
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True, timeout=10)
sys.exit(0 if db.execute("select count(*) from pipeline_runs where status = 'completed' and datetime(started_at) > datetime('now', '-50 hours')").fetchone()[0] else 1)
PY
}
disk_ok() { local used; used=$(disk_used); [ "$used" -lt "$DISK_FULL" ] || { echo "the disk is $used% full"; return 1; }; }
disk_used() { df --output=pcent / | tail -n 1 | tr -dc '0-9'; }
unit_ok() { ! systemctl is-failed --quiet "$1" || { echo "$1 ended with an error"; return 1; }; }
exit_signed_in() { docker exec auto-apply-exit tailscale status --json --peers=false 2>/dev/null | grep -q '"BackendState": "Running"' || { echo "the Tailscale sign-in ended"; return 1; }; }
# Unused for a while it's shown as offline too, so it's tried first.
exit_online() { exit_works >/dev/null 2>&1 || docker exec auto-apply-exit tailscale exit-node list 2>/dev/null | grep -i 'selected' | grep -qvi 'offline' || { echo "the machine whose connection is used is offline"; return 1; }; }
exit_works() { docker exec auto-apply-exit wget -T 15 -qO /dev/null http://connectivitycheck.gstatic.com/generate_204 || { echo "no internet through the exit"; return 1; }; }

# --- what is done about it -------------------------------------------------------------------
restart() { timeout 120 docker restart "$1"; }
start_unit() { systemctl restart "$1"; }
clean_disk() {
  # Only what nothing uses: left-over image layers and build files over a week old.
  docker image prune -f --filter until=168h
  docker builder prune -f --filter until=168h
  journalctl --vacuum-size=500M
}

up() { # <container> <what it is>
  check "container-$1" "$2" "container_up $1" "restart $1"
}

main() {
  mkdir -p "$STATE"
  exec 9> "$DIR/lock"
  flock -n 9 || { say "already running"; return 0; }
  [ ! -f "$DIR/pause" ] || { say "paused ($DIR/pause)"; flush; return 0; }
  # A deploy restarts things itself. Only this project's: the server has other runners too.
  if pgrep -f "${RUNNER_DIR:-/opt/actions-runner-jobops}/.*Runner.Worker" >/dev/null 2>&1; then say "a deploy is running"; flush; return 0; fi

  check docker "Docker" docker_up "start_unit docker" || { flush; return 0; }
  # Both answer their own health check inside the container, so that isn't asked again here.
  up job-ops "Job Ops"
  up ntfy "Phone alerts"
  up cloudflared "The tunnel to your sites"
  if up apply-assistant "The application server"; then
    # It's healthy here, so it's the tunnel.
    check tunnel "The tunnel to your sites" "answers ${PUBLIC_URL:-https://apply.hueint.com/health}" "restart cloudflared"
  fi
  check runner "Publishing fixes (GitHub runner)" "unit_up ${RUNNER:-actions.runner.FiscalCoder-job-ops.jobops-oracle.service}" "start_unit ${RUNNER:-actions.runner.FiscalCoder-job-ops.jobops-oracle.service}"
  check self-heal "Self-heal's timer" "unit_up self-heal.timer" "start_unit self-heal.timer"
  # The round itself tells you most things; this is for one that died or was cut off.
  check self-heal-round "Self-heal's last round" "unit_ok self-heal.service"

  check auto-apply "Applying's timer" "unit_up auto-apply.timer" "start_unit auto-apply.timer"
  check auto-rounds "Applying to jobs" rounds_ok
  check search "The daily job search" searched
  check backup-jobs "Job Ops' daily backup" "younger 50 $DATA jobs_*.db"
  check backup-apply "The application server's daily backup" "younger 50 $DATA/apply-assistant/backups apply-*.db"

  if up auto-apply-exit "The exit for applications"; then
    # Signed out, or the other machine off: nothing here can fix that, and applications wait.
    if check exit-login "The exit for applications" exit_signed_in && check exit-online "The exit for applications" exit_online; then
      check exit-works "The exit for applications" exit_works "restart auto-apply-exit"
    fi
  fi

  [ "$(disk_used)" -lt "$DISK_CLEAN" ] || [ $((now - $(read_or cleaned 0))) -lt 86400 ] || { put cleaned "$now"; say "cleaning the disk"; clean_disk 2>&1 | tail -n 3; }
  check disk "The server's disk" disk_ok
  # It decides itself whether it may ask Claude now (diagnose.py).
  ! compgen -G "$STATE/*.open" >/dev/null || systemctl start --no-block keeper-diagnose.service
  flush
}

main "$@"
exit 0
