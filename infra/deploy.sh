#!/usr/bin/env bash
# Build the storefront and deploy it to S3 + CloudFront with AWS CDK.
#
# Usage: ./deploy.sh [-y|--yes]
#   -y, --yes   Accept every confirmation, including CDK's security-change approval.
#
# Reads infra/.env (copy .env.example). Needs: gum, aws, ada (only when the profile
# has no valid credentials), node >= 20, npm, curl.
set -euo pipefail

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$INFRA_DIR")"
FRONTEND_DIR="$REPO_DIR/frontend"
STACK=ValkeyShopStaticSite
REGION=us-east-1 # CloudFront WAF and log delivery live in us-east-1 only.
LOG_DIR="$INFRA_DIR/.deploy-logs"
YES=false

info() { gum style --foreground 212 "▸ $*"; }
ok() { gum style --foreground 42 "✔ $*"; }
die() { gum style --foreground 196 --bold "✖ $*" >&2; exit 1; }

confirm() {
  if $YES; then return 0; fi
  gum confirm "$1"
}

# Run a command under a spinner, logging to a file; show the log tail on failure.
run() {
  local title=$1 log=$2; shift 2
  if ! gum spin --spinner dot --title "$title" -- bash -c '"$@" >"$0" 2>&1' "$log" "$@"; then
    tail -n 40 "$log" >&2
    die "$title failed (full log: $log)"
  fi
  ok "$title"
}

while [[ $# -gt 0 ]]; do
  case $1 in
    -y|--yes) YES=true ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
  shift
done

for cmd in gum aws node npm curl; do
  command -v "$cmd" >/dev/null || { echo "Missing required command: $cmd" >&2; exit 1; }
done

# ---------- Configuration ----------
[[ -f "$INFRA_DIR/.env" ]] || die "Missing infra/.env. Copy infra/.env.example and set ACCOUNT_ID."
set -a
# shellcheck disable=SC1091
source "$INFRA_DIR/.env"
set +a
[[ "${ACCOUNT_ID:-}" =~ ^[0-9]{12}$ ]] || die "ACCOUNT_ID in infra/.env must be a 12-digit AWS account ID."
AWS_PROFILE=${AWS_PROFILE:-valkey-shop}
ADA_ROLE=${ADA_ROLE:-Admin}
ADA_PROVIDER=${ADA_PROVIDER:-isengard}
export ACCOUNT_ID AWS_PROFILE AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION
mkdir -p "$LOG_DIR"

gum style --border rounded --padding "0 2" --border-foreground 212 \
  "Valkey shop deploy" "Account $ACCOUNT_ID · $REGION · profile $AWS_PROFILE"

# ---------- Credentials ----------
caller_account() { aws sts get-caller-identity --query Account --output text 2>/dev/null || true; }

if [[ "$(caller_account)" != "$ACCOUNT_ID" ]]; then
  command -v ada >/dev/null || die "No valid credentials in profile $AWS_PROFILE and ada is not installed."
  info "Getting credentials with ADA ($ADA_PROVIDER, role $ADA_ROLE)"
  ada credentials update --account="$ACCOUNT_ID" --provider="$ADA_PROVIDER" \
    --role="$ADA_ROLE" --profile="$AWS_PROFILE" --once
fi
CALLER=$(aws sts get-caller-identity --query Arn --output text) || die "Could not read caller identity."
[[ "$(caller_account)" == "$ACCOUNT_ID" ]] || die "Profile $AWS_PROFILE is for a different account than $ACCOUNT_ID."
ok "Signed in as $CALLER"

# ---------- Refuse to run next to another CDK process ----------
for pid in $(pgrep -f 'aws-cdk|bin/cdk' || true); do
  [[ $pid == "$$" ]] && continue
  if [[ "$(readlink "/proc/$pid/cwd" 2>/dev/null || true)" == "$INFRA_DIR" ]]; then
    die "Another CDK process (pid $pid) is using $INFRA_DIR/cdk.out. Wait for it to finish."
  fi
done

# ---------- Build ----------
run "Install frontend dependencies" "$LOG_DIR/frontend-install.log" npm ci --prefix "$FRONTEND_DIR"
# No source maps in the public bucket.
run "Build frontend" "$LOG_DIR/frontend-build.log" \
  env GENERATE_SOURCEMAP=false npm run build --prefix "$FRONTEND_DIR"
run "Install CDK dependencies" "$LOG_DIR/infra-install.log" npm ci --prefix "$INFRA_DIR"

cd "$INFRA_DIR"
CDK=(npx --no-install cdk)

# ---------- Bootstrap (once per account/region) ----------
if ! aws cloudformation describe-stacks --stack-name CDKToolkit >/dev/null 2>&1; then
  info "CDK is not bootstrapped in $ACCOUNT_ID/$REGION."
  confirm "Bootstrap CDK now?" || die "Bootstrap required. Aborted."
  run "Bootstrap CDK" "$LOG_DIR/bootstrap.log" "${CDK[@]}" bootstrap "aws://$ACCOUNT_ID/$REGION"
fi

# ---------- Synth (cdk-nag runs here), diff, deploy ----------
run "Synthesize and run cdk-nag checks" "$LOG_DIR/synth.log" "${CDK[@]}" synth --strict -q
info "Changes for $STACK:"
"${CDK[@]}" diff "$STACK" || die "cdk diff failed."
confirm "Deploy $STACK to $ACCOUNT_ID?" || die "Aborted."

APPROVAL=broadening
$YES && APPROVAL=never
"${CDK[@]}" deploy "$STACK" --require-approval "$APPROVAL" --outputs-file "$INFRA_DIR/cdk-outputs.json"

# ---------- Verify ----------
output() { node -e "console.log(require('$INFRA_DIR/cdk-outputs.json')['$STACK']['$1'])"; }
SITE_URL=$(output SiteUrl)
BUCKET_DOMAIN=$(output BucketRegionalDomainName)
SITE_HOST=${SITE_URL#https://}

status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
retry_status() { # $1 expected, rest = curl args; CloudFront can take a minute after deploy
  local want=$1; shift
  for _ in $(seq 1 12); do
    [[ "$(status "$@")" == "$want" ]] && return 0
    sleep 10
  done
  return 1
}

info "Verifying $SITE_URL"
retry_status 200 "$SITE_URL/" || die "Home page did not return 200."
ok "Home page is public (200)"
retry_status 200 "$SITE_URL/shop" || die "Client-side route /shop did not return 200."
ok "Client-side route /shop serves the app (200)"
[[ "$(status "http://$SITE_HOST/")" == "301" ]] || die "HTTP did not redirect to HTTPS."
ok "HTTP redirects to HTTPS (301)"

HEADERS=$(curl -sI "$SITE_URL/" | tr -d '\r' | tr '[:upper:]' '[:lower:]')
for h in content-security-policy strict-transport-security x-content-type-options x-frame-options \
  referrer-policy permissions-policy; do
  grep -q "^$h:" <<<"$HEADERS" || die "Missing response header: $h"
done
ok "Security headers present"

BUCKET_STATUS=$(status "https://$BUCKET_DOMAIN/index.html")
[[ "$BUCKET_STATUS" == "403" ]] || die "Bucket answered $BUCKET_STATUS to an anonymous request; expected 403."
ok "S3 bucket rejects direct anonymous access (403)"

gum style --border rounded --padding "0 2" --border-foreground 42 "Deployed" "$SITE_URL"
