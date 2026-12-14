# tell <title> <text>: a message for your phone. Sourced by keeper, self-heal and auto-apply.
# Each is a file; the keeper sends them every five minutes and keeps what can't be sent yet.
OUTBOX=${OUTBOX:-/opt/keeper/outbox}
tell() {
  local file
  mkdir -p "$OUTBOX"
  file=$(mktemp "$OUTBOX/.new.XXXXXX")
  printf '%s\n%s\n' "$1" "$2" > "$file"
  mv "$file" "$OUTBOX/$(date +%s%N)"
}
