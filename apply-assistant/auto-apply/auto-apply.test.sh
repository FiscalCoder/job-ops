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
# Each run takes the next outcome; none left: the day's 15 are sent, nothing is written.
stub docker 'case $1 in exec) cat >/dev/null; echo TOKEN=x ;; run) o=$(head -n 1 "$T/next"); sed -i 1d "$T/next"; echo "ran ${o:-nothing}"; [ -z "$o" ] || [ "$o" = none ] || echo "{\"outcome\":\"$o\"}" >> "$T/state/log.jsonl" ;; esac'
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
exit $bad
