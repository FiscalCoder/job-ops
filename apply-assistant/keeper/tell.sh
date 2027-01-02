# tell <title> <text>: a message for your phone that needs you. inform <title> <text>: one that only
# tells how things went, to the quiet updates topic. tell_link <title> <text> <address>: opens that
# when tapped. Sourced by keeper, self-heal and auto-apply.
# Each is a file; the keeper sends them every five minutes and keeps what can't be sent yet.
OUTBOX=${OUTBOX:-/opt/keeper/outbox}
tell() { leave "$1" "$2" ""; }
tell_link() { leave "$1" "$3"$'\n'"$2" .link; }
inform() { leave "$1" "$2" .quiet; }
leave() {
  local file
  mkdir -p "$OUTBOX"
  file=$(mktemp "$OUTBOX/.new.XXXXXX")
  printf '%s\n%s\n' "$1" "$2" > "$file"
  mv "$file" "$OUTBOX/$(date +%s%N)$3"
}
