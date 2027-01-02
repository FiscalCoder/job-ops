#!/usr/bin/env bash
# keeper.sh against stand-ins for docker, systemctl, curl…: bash keeper.test.sh
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/bin" "$t/home"
export KEEPER_HOME=$t/home AUTO_HOME=$t/auto DATA=$t/data T=$t PATH="$t/bin:$PATH"
mkdir -p "$t/auto"
echo 'TOPIC=me' > "$t/home/config"
stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$t/bin/$1"; chmod +x "$t/bin/$1"; }
stub docker 'echo "docker $*" >> "$T/calls"
case "$1" in
  inspect) [ -e "$T/down-${*: -1}" ] && echo "exited unhealthy" || echo "running healthy" ;;
  restart) [ -e "$T/stuck" ] || rm -f "$T/down-$2" ;;
  exec) case "$*" in
      *NTFY_URL*) [ -e "$T/no-ntfy" ] && exit 1; [[ "$*" == *REFUSE* ]] && exit 2; [ "$(printf "%s" "$*" | wc -c)" -gt 4700 ] && exit 2; echo "$*" | grep -o "TITLE=[^-]*" >> "$T/sent"; echo "$*" | grep -o " T=.*" | tr "\n" " " >> "$T/topics"; echo >> "$T/topics" ;;
      *"status --json"*) [ -e "$T/signed-out" ] && echo "\"BackendState\": \"NeedsLogin\"" || echo "\"BackendState\": \"Running\"" ;;
      *wget*) [ ! -e "$T/exit-off" ] ;;
      *exit-node*) [ -e "$T/exit-off" ] || [ -e "$T/exit-idle" ] && echo "100.1.1.1 x selected; offline" || echo "100.1.1.1 x selected" ;;
    esac ;;
esac'
stub systemctl 'echo "systemctl $*" >> "$T/calls"; [ "$1" = restart ] && rm -f "$T/unit-$2"; [ "$1" = is-failed ] && { [ -e "$T/round-died" ]; exit; }; [ "$1" = is-active ] && [ -e "$T/unit-$3" ] && exit 3; exit 0'
stub curl '[ -e "$T/no-tunnel" ] && [[ "$*" == *https* ]] && exit 22; exit 0'
stub df 'echo Use%; echo " $(cat "$T/disk" 2>/dev/null || echo 40)%"'
stub journalctl 'exit 0'
stub flock 'exit 0'
stub python3 '[ ! -e "$T/no-search" ]'
stub find '[ -e "$T/no-backup" ] || echo a-backup'
stub pgrep '[ -e "$T/deploying" ]'
stub timeout 'shift; "$@"'
bad=0
run() { : > "$t/calls"; for _ in $(seq "${1:-1}"); do bash "$here/keeper.sh" > "$t/out" 2>&1; done; }
is() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; cat "$t/out"; bad=1; fi; }
count() { grep -c -- "$1" "$t/calls" || true; }
reset() { rm -rf "$t/home/state" "$t/home/outbox" "$t/home/pause" "$t/topics" "$t"/down-* "$t"/unit-* "$t/sent" "$t/stuck" "$t/no-tunnel" "$t/exit-off" "$t/signed-out" "$t/round-died" "$t/no-search" "$t/no-backup" "$t/auto/failed" "$t/no-ntfy" "$t/deploying"; }

run 2; is "nothing wrong: nothing is restarted, nobody is told" '[ "$(count restart)" = 0 ] && [ ! -e "$t/sent" ]'
reset; touch "$t/down-apply-assistant"; run; is "one bad look changes nothing" '[ "$(count "docker restart")" = 0 ]'
run; is "the second restarts just that container" '[ "$(count "docker restart apply-assistant")" = 1 ] && [ "$(count "docker restart")" = 1 ]'
run; is "fixed quietly" '[ ! -e "$t/sent" ]'
reset; touch "$t/down-job-ops" "$t/stuck"; run 9; is "three restarts at most, then you're told once" '[ "$(count "docker restart job-ops")" = 3 ] && [ "$(grep -c "Needs a look: Job Ops" "$t/sent")" = 1 ]'
rm "$t/down-job-ops"; run; is "and told when it's back, quietly in the updates" 'grep -q "T=me-updates .*PRIORITY=2 .*TITLE=Working again" "$t/topics" && grep -q "T=me .*TITLE=Needs a look" "$t/topics"'
reset; touch "$t/unit-self-heal.timer"; run 2; is "a stopped timer is started" '[ "$(count "systemctl restart self-heal.timer")" = 1 ]'
reset; touch "$t/round-died"; run 3; is "a self-heal round that died: you're told once" '[ "$(grep -c "Needs a look" "$t/sent")" = 1 ] && [ "$(count restart)" = 0 ]'
reset; touch "$t/no-tunnel"; run 2; is "answering here but not outside: the tunnel is restarted" '[ "$(count "docker restart cloudflared")" = 1 ]'
reset; touch "$t/exit-idle"; run 2; is "shown as offline but working: fine" '[ ! -e "$t/sent" ]'; rm "$t/exit-idle"
reset; touch "$t/exit-off"; run 4; is "the other machine offline: told, nothing restarted, no case" '! ls "$t/home/state/"*.open 2>/dev/null && [ "$(count "docker restart")" = 0 ] && [ "$(grep -c "Needs a look" "$t/sent")" = 1 ]'
reset; touch "$t/signed-out"; run 4; is "Tailscale signed out: told, nothing restarted" '[ "$(count "docker restart")" = 0 ] && grep -q "Needs a look: The exit" "$t/sent"'
reset; touch "$t/down-ntfy" "$t/stuck" "$t/no-ntfy"; run 6; rm "$t/no-ntfy"; run; is "an alert that couldn't be sent is sent later" 'grep -q "Needs a look: Phone alerts" "$t/sent"'
reset; (OUTBOX=$t/home/outbox; . "$here/tell.sh"; tell_link "Needs you: Acme" "GPA is empty" "http://100.64.0.1:6091/vnc.html?a=1"); run
is "a message with a link opens it, and doesn't print it" 'grep -q "T=me .*TITLE=Needs you: Acme -e TEXT=GPA is empty -e LINK=http://100.64.0.1:6091/vnc.html?a=1 " "$t/topics"'
reset; mkdir -p "$t/home/outbox"; printf 'Long\n%s\n' "$(head -c 6000 /dev/zero | tr '\0' x)" > "$t/home/outbox/1"; printf 'REFUSE\nx\n' > "$t/home/outbox/2"; printf 'After\nx\n' > "$t/home/outbox/3"; run
is "a message too long is cut, one refused put aside: those after it still go out" 'grep -q "TITLE=Long" "$t/sent" && grep -q "TITLE=After" "$t/sent" && [ -e "$t/home/refused/2" ] && [ -z "$(ls "$t/home/outbox")" ]'
reset; touch "$t/down-job-ops" "$t/deploying"; run 3; is "hands off during a deploy" '[ "$(count restart)" = 0 ]'
reset; touch "$t/down-job-ops" "$t/home/pause"; run 3; is "and when you paused it" '[ "$(count restart)" = 0 ]'
reset; echo 3 > "$t/auto/failed"; touch "$t/no-search" "$t/no-backup"; run 2
is "failed rounds, no search, no backup: told, and a case for the diagnosis" '[ "$(grep -c "Needs a look" "$t/sent")" = 4 ] && [ "$(ls "$t/home/state/"*.open | wc -l)" = 4 ] && [ "$(count "start --no-block keeper-diagnose")" = 1 ]'
rm "$t/auto/failed" "$t/no-search" "$t/no-backup"; run; is "the case is closed when it works again" '! ls "$t/home/state/"*.open 2>/dev/null && [ "$(count keeper-diagnose)" = 0 ]'
reset; echo 85 > "$t/disk"; run 2; is "a filling disk is cleaned once a day" '[ "$(count "image prune")" = 1 ]'
exit $bad
