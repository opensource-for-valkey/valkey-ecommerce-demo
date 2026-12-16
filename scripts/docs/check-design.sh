#!/usr/bin/env bash
# Validates the design documents in docs/design and docs/issues:
#   1. every ```mermaid block renders with Mermaid CLI 12.2.0
#   2. docs/design/schema.sql and reference-data.sql apply cleanly to an empty postgres:18
#   3. every ```python block parses
#   4. diagrams/diagrams.json is valid, its links point at existing nodes, and it covers every ADR
#   5. every issue draft has front matter and its depends_on entries exist
#
#   scripts/docs/check-design.sh            # all checks
#   SKIP_PG=1 scripts/docs/check-design.sh  # without Docker
#
# Needs gum, python3, node/npx (Mermaid CLI) and Docker (unless SKIP_PG=1).
# Set PUPPETEER_EXECUTABLE_PATH to a local Chrome if Puppeteer has none.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DESIGN="$ROOT/docs/design"
WORK="$(mktemp -d)"
PG_NAME="check-design-pg-$$"
cleanup() { rm -rf "$WORK"; docker rm -f "$PG_NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
fail=0
# Mermaid CLI command; override with MMDC=/path/to/mmdc to use a local install.
MMDC="${MMDC:-npx -y @mermaid-js/mermaid-cli@12.2.0}"

# 1. Mermaid
python3 - "$ROOT" "$WORK" >/dev/null <<'PY'
import pathlib, re, sys
root, work = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
n = 0
for md in sorted((root / 'docs').rglob('*.md')):
    for i, block in enumerate(re.findall(r'```mermaid\n(.*?)```', md.read_text(encoding='utf-8'), re.S)):
        n += 1
        name = f"{md.relative_to(root).as_posix().replace('/', '__')}__{i}.mmd"
        (work / name).write_text(block, encoding='utf-8')
print(n)
PY
echo '{"args":["--no-sandbox"]}' > "$WORK/puppeteer.json"
count=0; bad=0
for f in "$WORK"/*.mmd; do
  [[ -e "$f" ]] || break
  count=$((count + 1))
  if ! $MMDC -q -p "$WORK/puppeteer.json" -i "$f" -o "${f%.mmd}.svg" >"$WORK/mmdc.log" 2>&1; then
    gum log --level error "mermaid: $(basename "$f" .mmd | sed 's/__/\//g')"
    grep -v OpenSSL "$WORK/mmdc.log" | head -5 >&2
    bad=$((bad + 1))
  fi
done
if [[ $bad -eq 0 ]]; then gum log --level info "mermaid: $count blocks render"; else fail=1; fi

# 2. schema.sql
if [[ "${SKIP_PG:-0}" != 1 ]]; then
  gum spin --title "Starting postgres:18" -- docker run -d --rm --name "$PG_NAME" -e POSTGRES_PASSWORD=check postgres:18 >/dev/null
  for _ in $(seq 60); do docker exec "$PG_NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
  sleep 2
  if docker exec -i "$PG_NAME" psql -q -U postgres -v ON_ERROR_STOP=1 < "$DESIGN/schema.sql" >"$WORK/pg.log" 2>&1; then
    gum log --level info "schema.sql: applies to postgres:18"
    if docker exec -i "$PG_NAME" psql -q -U postgres -v ON_ERROR_STOP=1 < "$DESIGN/reference-data.sql" >"$WORK/pg2.log" 2>&1; then
      gum log --level info "reference-data.sql: applies after schema.sql"
    else
      gum log --level error "reference-data.sql failed"; tail -5 "$WORK/pg2.log" >&2; fail=1
    fi
  else
    gum log --level error "schema.sql failed"; tail -5 "$WORK/pg.log" >&2; fail=1
  fi
fi

# 3-5. Python snippets, diagrams.json, issue drafts
if python3 - "$ROOT" <<'PY'
import ast, json, pathlib, re, sys
root = pathlib.Path(sys.argv[1]); design = root / 'docs/design'; ok = True
def err(msg):
    global ok; ok = False; print(f'ERROR {msg}', file=sys.stderr)
blocks = 0
for md in sorted((root / 'docs').rglob('*.md')):
    for code in re.findall(r'```python\n(.*?)```', md.read_text(encoding='utf-8'), re.S):
        blocks += 1
        try: ast.parse(code)
        except SyntaxError as e: err(f'{md.relative_to(root)}: python block does not parse: {e}')
print(f'INFO python: {blocks} blocks parsed')
data = json.loads((design / 'diagrams/diagrams.json').read_text(encoding='utf-8'))
ids = {d['id'] for d in data['diagrams']}
for d in data['diagrams']:
    nodes = {n['id'] for n in d['nodes']}
    for l in d['links']:
        if l['source'] not in nodes or l['target'] not in nodes: err(f"diagrams.json {d['id']}: dangling link {l}")
for adr in sorted((design / 'adr').glob('[0-9][0-9][0-9][0-9]-*.md')):
    if f'adr-{adr.name[:4]}' not in ids: err(f'diagrams.json has no entry for {adr.name}')
print(f"INFO diagrams.json: {len(ids)} diagrams")
drafts = {f'{p.parent.name}/{p.stem}': p for p in (root / 'docs/issues').glob('[0-9][0-9]-*/[0-9][0-9]-*.md')}
for key, p in sorted(drafts.items()):
    m = re.match(r'^---\n(.*?)\n---\n', p.read_text(encoding='utf-8'), re.S)
    if not m: err(f'{p.relative_to(root)}: no front matter'); continue
    fm = m.group(1)
    for field in ('title:', 'labels:', 'milestone:'):
        if field not in fm: err(f'{p.relative_to(root)}: missing {field}')
    dm = re.search(r'^depends_on:\s*\[(.*)\]\s*$', fm, re.M)
    for dep in [x.strip().strip('"\'') for x in (dm.group(1).split(',') if dm else []) if x.strip()]:
        if dep not in drafts: err(f'{p.relative_to(root)}: depends_on {dep} does not exist')
print(f'INFO issues: {len(drafts)} drafts')
sys.exit(0 if ok else 1)
PY
then :; else fail=1; fi

if [[ $fail -eq 0 ]]; then gum style --foreground 99 "Design checks passed."; else gum style --foreground 1 "Design checks failed."; exit 1; fi
