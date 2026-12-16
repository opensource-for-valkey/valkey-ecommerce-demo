#!/usr/bin/env bash
# Creates GitHub issues from the drafts in docs/issues/<feature>/<NN>-<slug>.md.
#
#   scripts/create-issues.sh --repo OWNER/REPO            # dry run: shows what would be created
#   scripts/create-issues.sh --repo OWNER/REPO --apply    # creates labels, milestones and issues
#   scripts/create-issues.sh --repo OWNER/REPO --apply --yes   # same, without the confirmation prompt
#   scripts/create-issues.sh --repo OWNER/REPO --relink   # sync title, milestone and body of existing issues (dependencies as #number)
#
# Bodies end with the schedule from the draft (estimate, start, due: written by scripts/plan-schedule.sh),
# and each milestone's due date is set to the latest due date of its drafts, with --apply and --relink.
#
# Idempotent: created issue numbers are recorded in docs/issues/.created-OWNER-REPO.json and
# drafts already listed there are skipped. Needs gh (authenticated, issues: write on the repo),
# gum and python3. Draft format: docs/design/conventions.md, section 12.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ISSUES_DIR="$ROOT/docs/issues"
REPO=""
APPLY=0
YES=0
RELINK=0

usage() { sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) REPO="${2:-}"; shift 2 ;;
    --apply) APPLY=1; shift ;;
    --yes) YES=1; shift ;;
    --relink) RELINK=1; APPLY=1; YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

for cmd in gh gum python3; do
  command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd" >&2; exit 1; }
done
if [[ ! "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  gum log --level error "Pass --repo OWNER/REPO (for example rlunar/valkey-ecommerce-demo)."
  exit 2
fi

STATE="$ISSUES_DIR/.created-${REPO//\//-}.json"
if [[ ! -f "$STATE" ]]; then
  if [[ $APPLY -eq 1 ]]; then echo '{}' > "$STATE"; else STATE="$(mktemp)"; echo '{}' > "$STATE"; trap 'rm -f "$STATE"' EXIT; fi
fi

# Parse every draft into one JSON line: {"key","file","title","labels","milestone","depends_on","body"}.
parse_drafts() {
  python3 - "$ISSUES_DIR" <<'PY'
import json, pathlib, re, sys
root = pathlib.Path(sys.argv[1])
def value(raw):
    raw = raw.strip()
    if raw.startswith('['):
        inner = raw[1:-1].strip()
        return [v.strip().strip('"\'') for v in inner.split(',') if v.strip()] if inner else []
    return raw.strip('"\'')
for path in sorted(root.glob('[0-9][0-9]-*/[0-9][0-9]-*.md')):
    text = path.read_text(encoding='utf-8')
    m = re.match(r'^---\n(.*?)\n---\n(.*)$', text, re.S)
    if not m:
        sys.exit(f'{path}: missing front matter')
    meta = {}
    for line in m.group(1).splitlines():
        if ':' in line:
            k, v = line.split(':', 1)
            meta[k.strip()] = value(v)
    for field in ('title', 'labels', 'milestone'):
        if not meta.get(field):
            sys.exit(f'{path}: front matter needs {field}')
    key = f'{path.parent.name}/{path.stem}'
    print(json.dumps({'key': key, 'file': str(path.relative_to(root.parent.parent)),
                      'title': meta['title'], 'labels': meta['labels'], 'milestone': meta['milestone'],
                      'depends_on': meta.get('depends_on', []), 'body': m.group(2).strip(),
                      'estimate': meta.get('estimate', ''), 'start': meta.get('start', ''), 'due': meta.get('due', '')}))
PY
}

mapfile -t DRAFTS < <(parse_drafts)
gum style --border rounded --padding "0 1" --border-foreground 99 \
  "GitHub issues from docs/issues" "Repository: $REPO" "Drafts: ${#DRAFTS[@]}" \
  "Mode: $([[ $APPLY -eq 1 ]] && echo apply || echo 'dry run (add --apply to create)')"

state_get() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))' "$STATE" "$1"; }
state_put() {
  python3 - "$STATE" "$1" "$2" <<'PY'
import json, sys
p, k, v = sys.argv[1:]
d = json.load(open(p)); d[k] = int(v)
json.dump(d, open(p, 'w'), indent=1, sort_keys=True)
PY
}
field() { python3 -c 'import json,sys; v=json.loads(sys.argv[1])[sys.argv[2]]; print("\n".join(v) if isinstance(v, list) else v)' "$1" "$2"; }

if [[ $APPLY -eq 1 ]]; then
  if [[ $YES -eq 0 ]]; then
    gum confirm "Create labels, milestones and up to ${#DRAFTS[@]} issues in $REPO?" || exit 1
  fi

  mapfile -t LABELS < <(for d in "${DRAFTS[@]}"; do field "$d" labels; done | sort -u)
  for label in "${LABELS[@]}"; do
    gum spin --title "Label $label" -- gh label create "$label" --repo "$REPO" --force --color 6983FF >/dev/null
  done

  mapfile -t MILESTONES < <(for d in "${DRAFTS[@]}"; do field "$d" milestone; done | sort -u)
  EXISTING="$(gh api "repos/$REPO/milestones?state=all&per_page=100" --jq '.[].title')"
  for ms in "${MILESTONES[@]}"; do
    if ! grep -Fxq -- "$ms" <<<"$EXISTING"; then
      gum spin --title "Milestone $ms" -- gh api "repos/$REPO/milestones" -f title="$ms" >/dev/null
    fi
  done
fi

set_milestone_dates() {  # due date of each milestone = latest draft due date in it
  local ms due number
  while IFS=$'\t' read -r ms due; do
    [[ -z "$due" ]] && continue
    number="$(gh api "repos/$REPO/milestones?state=all&per_page=100" --jq ".[] | select(.title == \"$ms\") | .number")"
    [[ -z "$number" ]] && continue
    gh api -X PATCH "repos/$REPO/milestones/$number" -f due_on="${due}T23:59:59Z" >/dev/null
    gum log --level info "milestone  $ms due $due"
  done < <(for d in "${DRAFTS[@]}"; do printf '%s\t%s\n' "$(field "$d" milestone)" "$(field "$d" due)"; done |
           sort -t$'\t' -k1,1 -k2,2r | awk -F'\t' '!seen[$1]++')
}

build_body() {  # $1 = draft JSON; prints the issue body
  local d="$1" deps="" dep n body
  while IFS= read -r dep; do
    [[ -z "$dep" ]] && continue
    n="$(state_get "$dep")"
    if [[ -n "$n" ]]; then deps+="- [ ] #$n"$'\n'; else deps+="- [ ] \`docs/issues/$dep.md\` (not created yet)"$'\n'; fi
  done < <(field "$d" depends_on)
  body="$(field "$d" body)"
  body+=$'\n\n---\n'
  [[ -n "$deps" ]] && body+=$'**Depends on**\n'"$deps"$'\n'
  if [[ -n "$(field "$d" due)" ]]; then
    body+="**Schedule**: start $(field "$d" start), due $(field "$d" due) ($(field "$d" estimate) working days; plan in \`docs/design/critical-path.md\`)"$'\n\n'
  fi
  body+="Source: \`$(field "$d" file)\`"
  printf '%s' "$body"
}

if [[ $RELINK -eq 1 ]]; then
  fixed=0
  for d in "${DRAFTS[@]}"; do
    number="$(state_get "$(field "$d" key)")"
    [[ -z "$number" ]] && continue
    gh issue edit "$number" --repo "$REPO" --title "$(field "$d" title)" \
      --milestone "$(field "$d" milestone)" --body "$(build_body "$d")" >/dev/null
    gum log --level info "relinked  #$number"
    fixed=$((fixed + 1))
  done
  set_milestone_dates
  gum style --foreground 99 "Done: $fixed issue bodies relinked."
  exit 0
fi

created=0; skipped=0
for d in "${DRAFTS[@]}"; do
  key="$(field "$d" key)"
  title="$(field "$d" title)"
  number="$(state_get "$key")"
  if [[ -n "$number" ]]; then
    gum log --level info "skip  #$number $title"
    skipped=$((skipped + 1)); continue
  fi

  body="$(build_body "$d")"

  if [[ $APPLY -eq 0 ]]; then
    gum log --level info "would create  $title  [$(field "$d" labels | paste -sd, -)] ($(field "$d" milestone))"
    continue
  fi

  label_args=()
  while IFS= read -r l; do label_args+=(--label "$l"); done < <(field "$d" labels)
  url="$(gh issue create --repo "$REPO" --title "$title" --body "$body" \
          --milestone "$(field "$d" milestone)" "${label_args[@]}")"
  state_put "$key" "${url##*/}"
  gum log --level info "created  #${url##*/} $title"
  created=$((created + 1))
done

[[ $APPLY -eq 1 ]] && set_milestone_dates
gum style --foreground 99 "Done: $created created, $skipped already existed."
