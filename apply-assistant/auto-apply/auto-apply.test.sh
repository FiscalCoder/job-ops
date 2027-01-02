#!/usr/bin/env bash
# bash auto-apply.test.sh: held and closed jobs don't take a turn; a sent one does.
set -uo pipefail
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$t/bin" "$t/state"; : > "$t/token.ts"; : > "$t/tell.sh"
printf 'APPLY_USER=u\nAPPLY_TENANT=t\n' > "$t/config"
stub() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$t/bin/$1"; chmod +x "$t/bin/$1"; }
stub flock 'exit 0'
stub curl 'echo ip=192.0.2.1'
stub timeout 'shift 3; "$@"'
# Each run takes the next outcome; none left: the day's 15 are sent, nothing is written. "waits": a
# stuck form stays open for you.
stub docker 'case $1 in exec) [ "$2" = -i ] || { echo 100.64.0.1; exit; }; cat >/dev/null; echo TOKEN=x ;; inspect) echo "false 0" ;; logs) cat "$T/out" ;;
ps) case $* in *waits-1*) [ ! -e "$T/waits-1" ] || echo id ;; *waits-2*) [ ! -e "$T/waits-2" ] || echo id ;; esac ;; rename) : > "$T/${3#auto-apply-}" ;;
run) exec > "$T/out"; echo "$*" | grep -o "STAY=[0-9]*" >> "$T/stays"; o=$(head -n 1 "$T/next"); sed -i 1d "$T/next"; echo "ran ${o:-nothing}"; [ -z "$o" ] || [ "$o" = none ] || echo "{\"outcome\":\"${o/waits/held}\"}" >> "$T/state/log.jsonl"
  [ "$o" != waits ] || printf "STAYS\tNeeds you: Acme\tEngineer: GPA\thttp://100.64.0.1:6091/vnc.html\n" ;; esac'
export T=$t AUTO_HOME=$t TELL=$t/tell.sh PATH="$t/bin:$PATH"
bad=0
is() { # name, outcomes, began, expected runs, SEND
  : > "$t/state/log.jsonl"; printf '%s\n' $2 > "$t/next"
  local ran; ran=$(BEGAN=$3 SEND=${5:-0} PAUSE=0 bash "$here/auto-apply.sh" | grep -c '^ran')
  if [ "$ran" = "$4" ]; then echo "ok   $1"; else echo "FAIL $1: $ran runs"; bad=1; fi
}
now=$(date +%s)
is "held, closed, then sent: three in one turn" "held closed submitted held" "$now" 3
is "not after eight minutes" "held held" $((now - 500)) 1
is "nothing left to do: it ends" "held" "$now" 2
is "by hand: on until two are sent" "held submitted closed submitted held" "$now" 4 2
is "by hand: a turn with nothing to do is tried again" "none submitted held" "$now" 2 1
is "by hand: not after two hours" "held held" $((now - 7300)) 1 2
: > "$t/stays"; printf 'tell_link() { echo "$1|$3" >> "$T/told"; }\n' > "$t/tell.sh"
is "a stuck form waits for you: the next rounds go on beside it" "waits waits held submitted" "$now" 4
ok() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; bad=1; fi; }
ok "two wait at most; the third round has no place to wait" '[ "$(tr "\n" " " < "$t/stays")" = "STAY=1 STAY=2 STAY= STAY= " ]'
ok "you're told with a link, each time" '[ "$(grep -c "^Needs you: Acme|http://100.64.0.1:6091/vnc.html$" "$t/told")" = 2 ]'
ok "the waiting browser keeps its profile, the next has its own" '[ -d "$t/state/profile.waits-1" ] && [ -d "$t/state/profile.waits-2" ] && [ -d "$t/state/profile" ]'
rm "$t/waits-1"; is "one is done: its place is free again" "submitted" "$now" 1
ok "and its profile is gone" '[ ! -d "$t/state/profile.waits-1" ] && tail -n 1 "$t/stays" | grep -qx "STAY=1"'
exit $bad
