#!/usr/bin/env bash
# Download the Amazon Berkeley Objects listings and build the demo catalog.
#
# Usage: scripts/import-catalog.sh [-n PER_CATEGORY] [-y]
#   -n  Products per subcategory (default 12; 34 subcategories)
#   -y  Don't ask before downloading (~90 MB, cached in .cache/abo)
#
# Writes frontend/public/data/catalog/*.json and frontend/public/assets/products/abo/.
# Data: Amazon Berkeley Objects by Amazon.com, CC BY 4.0.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="$ROOT/.cache/abo"
BASE_URL="https://amazon-berkeley-objects.s3.amazonaws.com"
PER_CATEGORY=12
YES=false

info() { gum style --foreground 212 "▸ $*"; }
ok() { gum style --foreground 42 "✔ $*"; }
die() { gum style --foreground 196 --bold "✖ $*" >&2; exit 1; }

while getopts "n:yh" opt; do
  case $opt in
    n) PER_CATEGORY=$OPTARG ;;
    y) YES=true ;;
    h) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) exit 1 ;;
  esac
done
[[ "$PER_CATEGORY" =~ ^[0-9]+$ ]] && ((PER_CATEGORY >= 1 && PER_CATEGORY <= 200)) || die "-n must be 1-200"

for cmd in gum curl tar node; do
  command -v "$cmd" >/dev/null || { echo "Missing required command: $cmd" >&2; exit 1; }
done

gum style --border rounded --padding "0 2" --border-foreground 212 \
  "ValkeyMarket catalog import" "Amazon Berkeley Objects (Amazon.com, CC BY 4.0)"

mkdir -p "$CACHE"
if [[ ! -d "$CACHE/listings/metadata" || ! -f "$CACHE/images.csv.gz" ]]; then
  $YES || gum confirm "Download ABO listings (87 MB) and image metadata (~3 MB) into .cache/abo?" || die "Aborted."
  gum spin --spinner dot --title "Downloading listings" -- \
    curl -fsS -o "$CACHE/abo-listings.tar" "$BASE_URL/archives/abo-listings.tar"
  gum spin --spinner dot --title "Extracting listings" -- tar -xf "$CACHE/abo-listings.tar" -C "$CACHE"
  rm -f "$CACHE/abo-listings.tar"
  gum spin --spinner dot --title "Downloading image metadata" -- \
    curl -fsS -o "$CACHE/images.csv.gz" "$BASE_URL/images/metadata/images.csv.gz"
  ok "ABO metadata cached in .cache/abo"
else
  ok "Using cached ABO metadata in .cache/abo"
fi

info "Building catalog ($PER_CATEGORY products per subcategory, downloading missing images)"
SUMMARY=$(node "$ROOT/scripts/catalog/build-catalog.mjs" --abo-dir "$CACHE" --per-category "$PER_CATEGORY") \
  || die "Catalog build failed."
ok "Catalog written: $SUMMARY"
info "Load it into Valkey with: scripts/seed-valkey.sh"
