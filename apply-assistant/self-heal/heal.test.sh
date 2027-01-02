#!/usr/bin/env bash
# heal.sh with a real git server in a folder and everything else pretended:
#   bash self-heal/heal.test.sh
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
export GIT_CONFIG_GLOBAL="$t/gitconfig"; git config --global user.name t; git config --global user.email t@example.com; git config --global init.defaultBranch main; git config --global core.autocrlf false; git config --global protocol.file.allow always
failed=0
is() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; failed=1; fi; }

mkdir -p "$t/bin"
# docker: each step of heal.ts leaves what the real one would; the check can be made to lose a race.
cat > "$t/bin/docker" <<'D'
#!/usr/bin/env bash
echo "docker $*" >> "$T/calls"
case "$*" in
  *HEAL_WATCH=*) echo 'HEAL{"go":false,"reason":"Claude 2: 5-hour window 91% and week 40% of the limits set for it"}' ;;
  "stop -t 20 heal-agent") touch "$T/stopped" ;;
  *claude-login*|*login.mts*) echo 'HEAL{"token":"x","go":true,"urgentGo":true,"fair":true,"reason":"ok"}' ;;
  *release-holds*) echo 2 ;;
  *heal-report*) echo '{}' ;;
  "inspect -f"*) date -d "+1 hour" -Is ;;
  "image inspect"*) date -d "+1 hour" "+%Y-%m-%d %H:%M:%S" ;;
  "cp -q"*) mkdir -p "${@: -1}" ;;
esac
case "$*" in
  *"heal.ts jobs") echo j1 ;;
  *"heal.ts pick") [ ! -e "$T/picked" ] || exit 10; touch "$T/picked" ;;
  *"heal.ts follow") [ ! -e "$T/follows" ] || echo j1 ;;
  *"heal.ts retried") echo x >> "$T/retries"; [ "$(wc -l < "$T/retries")" != 1 ] || exit 20 ;;
  *"heal.ts days") echo 3 ;;
  *"heal.ts agent") [ ! -e "$T/agent-waits" ] || { for _ in $(seq 100); do [ -e "$T/stopped" ] && exit 137; /usr/bin/sleep 0.1; done; } ;;
  *"heal.ts guard") cp "$T/fix.patch" "$HEAL_HOME/io/out/fix.patch" ;;
  *"heal.ts note") mkdir -p "$HEAL_HOME/io/out/note"; echo "a fix" > "$HEAL_HOME/io/out/note/subject.txt"; echo log > "$HEAL_HOME/io/out/note/log.md"; echo kept > "$HEAL_HOME/io/out/note/kept.md" ;;
  *"heal.ts check") echo x >> "$T/checks"; n=$(wc -l < "$T/checks"); if [ -x "$T/during-check-$n" ]; then "$T/during-check-$n" >/dev/null 2>&1; fi; [ ! -e "$T/check-fails-$n" ] ;;
esac
D
printf '#!/bin/sh\nexit 0\n' > "$t/bin/chown"; cp "$t/bin/chown" "$t/bin/curl"; cp "$t/bin/chown" "$t/bin/sleep"; cp "$t/bin/chown" "$t/bin/flock"
printf '#!/bin/sh\necho "systemctl $*" >> "$T/calls"\n' > "$t/bin/systemctl"
printf '#!/bin/sh\nfor a; do f=$t; t=$a; done; cp "$f" "$t"\n' > "$t/bin/install"
# Within applying hours, whatever the time the test runs.
printf '#!/bin/sh\n[ "$*" = "+%%-H" ] && { echo 12; exit; }\nexec /usr/bin/date "$@"\n' > "$t/bin/date"
chmod +x "$t/bin/"*

# Someone else publishes: <name of the script> <file> <its new text>
publishes() { printf '#!/bin/sh\ncd "%s/other" && git pull -q && printf "%%b" "%s" > "%s" && git add -A && git commit -qm other && git push -q\n' "$t" "$3" "$2" > "$t/$1"; chmod +x "$t/$1"; }

reset() {
  rm -rf "$t/home" "$t/origin" "$t/other" "$t"/checks "$t"/during* "$t"/check-fails* "$t/calls" "$t/picked" "$t/follows" "$t/retries" "$t/auto" "$t/stopped" "$t/agent-waits"; mkdir -p "$t/home/self-heal" "$t/auto/state"; touch "$t/auto/state/log.jsonl"
  git init -q --bare "$t/origin"; git clone -q "$t/origin" "$t/other" 2>/dev/null
  ( cd "$t/other" && mkdir -p apply-assistant/self-heal && touch apply-assistant/self-heal/{claude-login.ts,finish-mails.ts,Dockerfile} apply-assistant/{SELF_HEAL_LOG,KEPT_FIXES}.md && printf 'one\n' > code.txt && git add -A && git commit -qm first && git push -q origin HEAD:main )
  ( cd "$t/other" && printf 'two\n' > code.txt && git diff --unified=0 > "$t/fix.patch"; git checkout -q code.txt )
  printf 'HEAL_USER=u\nHEAL_TENANT=t\nHEAL_TZ=UTC\nREPO=%s\nBRANCH=main\nMODE=live\nPUSH_URL=%s\nPUSH_KEY=k\nTOPIC=\n' "$t/origin" "$t/origin" > "$t/home/self-heal/config"
}
# Its own outbox: the real one is the owner's phone, and every deploy runs this on the server.
run() { T="$t" OUTBOX="$t/outbox" HEAL_HOME="$t/home/self-heal" AUTO_HOME="$t/auto" PATH="$t/bin:$PATH" bash "$here/heal.sh" > "$t/out" 2>&1; }
live() { git -C "$t/origin" show main:code.txt; }
ended() { grep -E "heal.ts ended" "$t/calls" | tail -1; }

reset; run
is "what it did is an update, not something that needs you" 'grep -q "Self-heal fixed something" "$t"/outbox/*.quiet && ! ls "$t/outbox" | grep -v quiet$'
is "a fix that passes is published, and how it ended is noted" '[ "$(live)" = two ] && [[ "$(ended)" == *"Live. Jobs put back to apply again: 2"* ]]'
is "its line goes to the log" '[ "$(git -C "$t/origin" show main:apply-assistant/SELF_HEAL_LOG.md)" = log ]'

reset; publishes during-check-1 other.txt 'theirs\n'; run
is "someone publishes while it's tested: tested again on top of that, then published" '[ "$(live)" = two ] && [ "$(git -C "$t/origin" show main:other.txt)" = theirs ] && [ "$(wc -l < "$t/checks")" = 2 ]'

reset; publishes during-check-1 code.txt 'three\n'; run
is "the same lines changed meanwhile: theirs stay, the fix is kept and noted" '[ "$(live)" = three ] && ls "$t"/home/self-heal/fixes/*.patch >/dev/null && [[ "$(ended)" == *"same lines"* ]]'

reset; publishes during-check-1 other.txt 'theirs\n'; touch "$t/check-fails-2"; run
is "it doesn't pass together with theirs: never published" '[ "$(live)" = one ] && [[ "$(ended)" == *"pass together"* ]]'

reset; touch "$t/follows"; run
is "after a live fix its job goes first and is tried now; held again: the next round starts at once" '[ "$(cat "$t/auto/state/first")" = j1 ] && grep -q "systemctl start --no-block auto-apply" "$t/calls" && [ "$(grep -c "heal.ts pick" "$t/calls")" = 2 ] && [ "$(wc -l < "$t/retries")" = 1 ]'

reset; touch "$t/agent-waits"; run
is "its account reaches the limit set for it mid-round: Claude is stopped, nothing published" '[ "$(live)" = one ] && [ -e "$t/stopped" ] && grep -q "stopping Claude: Claude 2" "$t/out" && [[ "$(ended)" == *"stopped"* ]]'

[ $failed = 0 ] || { echo "--- last output"; cat "$t/out"; grep -oE "heal.ts [a-z]+.*|systemctl.*" "$t/calls"; cat "$t/auto/state/first"; cat "$t/retries"; }
exit $failed
