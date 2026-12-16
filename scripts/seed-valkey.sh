#!/usr/bin/env bash
# Load the demo catalog (frontend/public/data/catalog) into Valkey.
#
# Usage: scripts/seed-valkey.sh [-c CONTAINER] [-y]
#   -c  Docker container running valkey-bundle (default: valkey, as in the README)
#   -y  Don't ask before writing
#
# Without Docker, set VALKEY_URL (e.g. redis://localhost:6379) and have valkey-cli installed.
# Writes product:*, category:*, vendor:*, stock:*, index keys and the idx:products search index.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER=valkey
YES=false

info() { gum style --foreground 212 "▸ $*"; }
ok() { gum style --foreground 42 "✔ $*"; }
die() { gum style --foreground 196 --bold "✖ $*" >&2; exit 1; }

while getopts "c:yh" opt; do
  case $opt in
    c) CONTAINER=$OPTARG ;;
    y) YES=true ;;
    h) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) exit 1 ;;
  esac
done

for cmd in gum node; do
  command -v "$cmd" >/dev/null || { echo "Missing required command: $cmd" >&2; exit 1; }
done
[[ -f "$ROOT/frontend/public/data/catalog/products.json" ]] || die "No catalog yet. Run scripts/import-catalog.sh first."

if [[ -n "${VALKEY_URL:-}" ]]; then
  command -v valkey-cli >/dev/null || die "VALKEY_URL is set but valkey-cli is not installed."
  CLI=(valkey-cli -u "$VALKEY_URL")
  TARGET=$VALKEY_URL
else
  command -v docker >/dev/null || die "Docker not found. Set VALKEY_URL to use a local valkey-cli instead."
  docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null | grep -q true \
    || die "Container '$CONTAINER' is not running. Start it as shown in the README."
  CLI=(docker exec -i "$CONTAINER" valkey-cli)
  TARGET="container $CONTAINER"
fi

"${CLI[@]}" PING | grep -q PONG || die "Cannot reach Valkey ($TARGET)."
VERSION=$("${CLI[@]}" INFO server | tr -d '\r' | sed -n 's/^valkey_version://p')
"${CLI[@]}" MODULE LIST | grep -qx search || die "The search module is not loaded. Use the valkey/valkey-bundle image."
info "Valkey $VERSION on $TARGET"

$YES || gum confirm "Write the catalog to Valkey ($TARGET)? Existing catalog keys are overwritten." || die "Aborted."

LOG=$(mktemp)
PREVIOUS=$(mktemp)
trap 'rm -f "$LOG" "$PREVIOUS"' EXIT
# Keys written by an earlier seed, so products dropped from the catalog are removed.
"${CLI[@]}" SMEMBERS catalog:keys | tr -d '\r' >"$PREVIOUS"
node "$ROOT/scripts/catalog/catalog-to-resp.mjs" --previous "$PREVIOUS" 2>/dev/null | "${CLI[@]}" --pipe >"$LOG" 2>&1 || true
ERRORS=$(sed -n 's/.*errors: \([0-9]*\).*/\1/p' "$LOG")
# One error is expected: FT.DROPINDEX on a server that has no idx:products yet.
if [[ -z "$ERRORS" || "$ERRORS" -gt 1 ]]; then
  cat "$LOG" >&2
  die "Seeding reported errors."
fi
sleep 1
DOCS=$("${CLI[@]}" FT.INFO idx:products | tr -d '\r' | sed -n '/^num_docs$/{n;p;}')
ok "Seeded $(sed -n 's/.*replies: \([0-9]*\).*/\1/p' "$LOG") commands; idx:products has ${DOCS:-?} documents (indexing may still be running)"
info "Try: ${CLI[*]} FT.SEARCH idx:products 'lamp' RETURN 2 name price LIMIT 0 5"
