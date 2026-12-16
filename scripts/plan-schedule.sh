#!/usr/bin/env bash
# Schedules the issue drafts in docs/issues: critical path, parallel tracks and dates.
#
#   scripts/plan-schedule.sh                                  # dry run: summary only
#   scripts/plan-schedule.sh --write                          # also writes estimate/start/due into every
#                                                             # draft and regenerates docs/design/critical-path.md
#   scripts/plan-schedule.sh --start 2027-01-04 --devs 4 --write
#
# Options:
#   --start YYYY-MM-DD   first working day (default: next Monday)
#   --devs N             people working in parallel (default 3)
#   --holidays LIST      comma-separated YYYY-MM-DD days off (default: 2026-12-24,2026-12-25,2026-12-31,2027-01-01)
#
# Estimates are working days. A draft without `estimate:` gets tests / 3 + implementation steps / 4,
# rounded and clamped to 1..5. Edit `estimate:` by hand and re-run to change the plan.
# Drafts in 16-backlog are not scheduled. Needs gum and python3.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
START=""
DEVS=3
HOLIDAYS="2026-12-24,2026-12-25,2026-12-31,2027-01-01"
WRITE=0

usage() { sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --start) START="${2:-}"; shift 2 ;;
    --devs) DEVS="${2:-}"; shift 2 ;;
    --holidays) HOLIDAYS="${2:-}"; shift 2 ;;
    --write) WRITE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

for cmd in gum python3; do
  command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd" >&2; exit 1; }
done
if [[ -n "$START" && ! "$START" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  gum log --level error "--start must be YYYY-MM-DD"; exit 2
fi
if [[ ! "$DEVS" =~ ^[1-9][0-9]?$ ]]; then
  gum log --level error "--devs must be a number from 1 to 99"; exit 2
fi

OUT="$(mktemp)"; trap 'rm -f "$OUT"' EXIT
python3 - "$ROOT" "$START" "$DEVS" "$HOLIDAYS" "$WRITE" "$OUT" <<'PY'
import datetime as dt, json, pathlib, re, sys
from collections import defaultdict

root, start_arg, devs, holidays_arg, write, out = sys.argv[1:]
root = pathlib.Path(root); devs = int(devs); write = write == '1'
issues_dir = root / 'docs' / 'issues'
MILESTONES = ['M1 Platform and auth', 'M2 Catalog and cart', 'M3 Search and discovery',
              'M4 Checkout and delivery', 'M5 Insights and AI', 'M6 Complete shop']
UNSCHEDULED = {'16-backlog'}

def value(raw):
    raw = raw.strip()
    if raw.startswith('['):
        inner = raw[1:-1].strip()
        return [v.strip().strip('"\'') for v in inner.split(',') if v.strip()] if inner else []
    return raw.strip('"\'')

def section(body, name):
    m = re.search(r'^## ' + re.escape(name) + r'.*?\n(.*?)(?=^## |\Z)', body, re.S | re.M)
    return m.group(1) if m else ''

drafts = {}
for path in sorted(issues_dir.glob('[0-9][0-9]-*/[0-9][0-9]-*.md')):
    text = path.read_text(encoding='utf-8')
    m = re.match(r'^---\n(.*?)\n---\n(.*)$', text, re.S)
    if not m:
        sys.exit(f'{path}: missing front matter')
    meta = {}
    for line in m.group(1).splitlines():
        if ':' in line:
            k, v = line.split(':', 1)
            meta[k.strip()] = value(v)
    key = f'{path.parent.name}/{path.stem}'
    body = m.group(2)
    tests = section(body, 'Tests to write first').count('- [ ]')
    impl = section(body, 'Implementation').count('- [ ]')
    guess = max(1, min(5, round(tests / 3 + impl / 4)))
    est = int(meta['estimate']) if str(meta.get('estimate', '')).isdigit() else guess
    drafts[key] = dict(key=key, path=path, title=meta['title'], milestone=meta['milestone'],
                       deps=meta.get('depends_on', []), est=est,
                       feature=path.parent.name, scheduled=path.parent.name not in UNSCHEDULED)

# Validate: deps exist, milestones known, no dependency on a later milestone, no cycles.
errors = []
for d in drafts.values():
    if d['milestone'] not in MILESTONES:
        errors.append(f"{d['key']}: unknown milestone {d['milestone']!r}")
    for dep in d['deps']:
        if dep not in drafts:
            errors.append(f"{d['key']}: depends on missing {dep}")
        elif MILESTONES.index(drafts[dep]['milestone']) > MILESTONES.index(d['milestone']):
            errors.append(f"{d['key']} ({d['milestone']}) depends on {dep} ({drafts[dep]['milestone']})")
if errors:
    sys.exit('\n'.join(errors))

order, state = [], {}
def visit(k, stack=()):
    if state.get(k) == 2: return
    if state.get(k) == 1: sys.exit('dependency cycle: ' + ' -> '.join(stack + (k,)))
    state[k] = 1
    for dep in drafts[k]['deps']: visit(dep, stack + (k,))
    state[k] = 2; order.append(k)
for k in drafts: visit(k)

sched = [k for k in order if drafts[k]['scheduled']]
# Unconstrained critical path method (infinite people).
es, ef = {}, {}
for k in sched:
    es[k] = max([ef[d] for d in drafts[k]['deps'] if d in ef] or [0]); ef[k] = es[k] + drafts[k]['est']
succ = defaultdict(list)
for k in sched:
    for d in drafts[k]['deps']:
        if d in ef: succ[d].append(k)
tail = {}
for k in reversed(sched):
    tail[k] = drafts[k]['est'] + max([tail[s] for s in succ[k]] or [0])
cp_len = max(ef.values())
lf = {}
for k in reversed(sched):
    lf[k] = min([lf[s] - drafts[s]['est'] for s in succ[k]] or [cp_len])
slack = {k: lf[k] - ef[k] for k in sched}
# The critical chain: from the task with the longest tail, follow the successor with the longest tail.
chain = [max((k for k in sched if not [d for d in drafts[k]['deps'] if d in ef]), key=lambda k: tail[k])]
while succ[chain[-1]]:
    chain.append(max(succ[chain[-1]], key=lambda k: tail[k]))

# Resource-constrained list schedule: earlier milestone first, then longest remaining path.
free = [0] * devs
start, finish, lane = {}, {}, {}
done, pending = set(), set(sched)
while pending:
    ready = [k for k in pending if all(d in done or d not in ef for d in drafts[k]['deps'])]
    ready.sort(key=lambda k: (MILESTONES.index(drafts[k]['milestone']), -tail[k], k))
    k = ready[0]
    earliest = max([finish[d] for d in drafts[k]['deps'] if d in finish] or [0])
    i = min(range(devs), key=lambda i: (max(free[i], earliest), i))
    start[k] = max(free[i], earliest); finish[k] = start[k] + drafts[k]['est']; free[i] = finish[k]
    lane[k] = i + 1; done.add(k); pending.discard(k)
makespan = max(finish.values())

holidays = {dt.date.fromisoformat(h) for h in holidays_arg.split(',') if h}
if start_arg:
    day0 = dt.date.fromisoformat(start_arg)
else:
    today = dt.date.today(); day0 = today + dt.timedelta(days=(7 - today.weekday()) % 7 or 7)
workdays, d = [], day0
while len(workdays) < makespan + 1:
    if d.weekday() < 5 and d not in holidays: workdays.append(d)
    d += dt.timedelta(days=1)
start_date = {k: workdays[start[k]] for k in sched}
due_date = {k: workdays[finish[k] - 1] for k in sched}

ms_due = {}
for m in MILESTONES:
    ks = [k for k in sched if drafts[k]['milestone'] == m]
    if ks: ms_due[m] = dict(start=min(start_date[k] for k in ks), due=max(due_date[k] for k in ks),
                            n=len(ks), days=sum(drafts[k]['est'] for k in ks))

summary = dict(start=str(workdays[0]), devs=devs, issues=len(sched), effort=sum(drafts[k]['est'] for k in sched),
               critical_days=cp_len, makespan=makespan, finish=str(workdays[makespan - 1]),
               milestones={m: {**v, 'start': str(v['start']), 'due': str(v['due'])} for m, v in ms_due.items()},
               chain=[[k, drafts[k]['est'], str(start_date[k]), str(due_date[k])] for k in chain])
json.dump(summary, open(out, 'w'))

if not write:
    sys.exit(0)

# Front matter: estimate, start, due (replaced when present, added before the closing ---).
for k, dd in drafts.items():
    text = dd['path'].read_text(encoding='utf-8')
    head, rest = text[4:].split('\n---\n', 1)
    lines = [l for l in head.splitlines() if not re.match(r'^(estimate|start|due):', l)]
    lines.append(f"estimate: {dd['est']}")
    if k in start_date:
        lines += [f"start: {start_date[k]}", f"due: {due_date[k]}"]
    dd['path'].write_text('---\n' + '\n'.join(lines) + '\n---\n' + rest, encoding='utf-8')

# docs/design/critical-path.md
def link(k): return f"[`{k}`](../issues/{k}.md)"
feat = defaultdict(list)
for k in sched: feat[drafts[k]['feature']].append(k)
L = []
L.append('# Critical path and schedule\n')
L.append(f"Generated by `scripts/plan-schedule.sh --start {workdays[0]} --devs {devs} --write` from the `depends_on` and `estimate` fields of the issue drafts. Do not edit by hand: change an `estimate:` or a dependency in a draft and re-run the script, then `scripts/create-issues.sh --repo OWNER/REPO --relink` to update GitHub.\n")
L.append('## Assumptions\n')
L.append(f"- {devs} people work in parallel, each on one issue at a time, from **{workdays[0]:%A %Y-%m-%d}**, Monday to Friday. Days off: {', '.join(sorted(map(str, holidays)))}.")
L.append('- An issue can start when every issue in its `depends_on` is merged. A draft without `estimate:` gets tests / 3 + implementation steps / 4 working days, between 1 and 5.')
L.append('- Work is picked in milestone order (M1 first), then by the longest chain of work still waiting on the issue, so the critical path is never starved.')
L.append(f"- {len(sched)} issues are scheduled; `16-backlog` is not.\n")
L.append('## Summary\n')
L.append('| | |\n|---|---|')
L.append(f"| Total effort | {summary['effort']} working days |")
L.append(f"| Critical path (with unlimited people) | {cp_len} working days: the shortest possible project |")
L.append(f"| Schedule with {devs} people | {makespan} working days, **{workdays[0]} to {workdays[makespan-1]}** |")
L.append(f"| Average parallelism | {summary['effort']/makespan:.1f} issues in progress |\n")
L.append('## Milestones\n')
L.append('| Milestone | Issues | Effort (days) | Start | Due |\n|-----------|--------|---------------|-------|-----|')
for m, v in ms_due.items():
    L.append(f"| {m} | {v['n']} | {v['days']} | {v['start']} | {v['due']} |")
L.append('')
L.append('## The critical path\n')
L.append(f"The longest dependency chain ({cp_len} working days). A delay on any of these issues delays the whole project by the same amount; everything else has slack. Start and due dates are from the schedule with {devs} people, so gaps between links are waits for a free person, not for a dependency.\n")
L.append('| # | Issue | Title | Days | Start | Due |\n|---|-------|-------|------|-------|-----|')
for i, k in enumerate(chain, 1):
    L.append(f"| {i} | {link(k)} | {drafts[k]['title'].replace('|', '/')} | {drafts[k]['est']} | {start_date[k]} | {due_date[k]} |")
L.append('')
L.append('```mermaid\nflowchart LR')
for i, k in enumerate(chain):
    L.append(f"  c{i}[\"{k}\"]" + (f" --> c{i+1}" if i + 1 < len(chain) else ''))
L.append('```\n')
L.append('## Parallel tracks\n')
L.append('Each feature is a track. Tracks overlap wherever the dependency graph allows; the slack column says how many working days a track can slip before it delays the project.\n')
L.append('| Track | Issues | Effort | Start | Due | Least slack |\n|-------|--------|--------|-------|-----|-------------|')
rows = sorted(feat.items(), key=lambda kv: min(start[k] for k in kv[1]))
for f, ks in rows:
    L.append(f"| [{f}](../issues/{f}/) | {len(ks)} | {sum(drafts[k]['est'] for k in ks)} | {min(start_date[k] for k in ks)} | {max(due_date[k] for k in ks)} | {min(slack[k] for k in ks)} |")
L.append('')
L.append('```mermaid\ngantt\n  title Tracks by feature\n  dateFormat YYYY-MM-DD\n  axisFormat %d %b\n  excludes weekends')
for m in MILESTONES:
    tracks = [(f, ks) for f, ks in rows if any(drafts[k]['milestone'] == m for k in ks)]
    if not tracks: continue
    L.append(f"  section {m}")
    for f, ks in tracks:
        mk = [k for k in ks if drafts[k]['milestone'] == m]
        s0 = min(start_date[k] for k in mk); s1 = max(due_date[k] for k in mk)
        crit = 'crit, ' if any(k in chain for k in mk) else ''
        L.append(f"  {f} :{crit}{s0}, {s1 + dt.timedelta(days=1)}")
L.append('```\n')
L.append('## Every issue\n')
L.append('Slack is in working days with unlimited people; 0 means the issue is on a longest chain. Person is the parallel slot (1 to %d) the schedule assigns; it is a planning aid, not an assignment.\n' % devs)
for m in MILESTONES:
    ks = sorted([k for k in sched if drafts[k]['milestone'] == m], key=lambda k: (start[k], k))
    if not ks: continue
    L.append(f"### {m}\n")
    L.append('| Issue | Days | Start | Due | Slack | Person | Depends on |\n|-------|------|-------|-----|-------|--------|------------|')
    for k in ks:
        deps = ', '.join(f'`{x}`' for x in drafts[k]['deps']) or '—'
        L.append(f"| {link(k)} | {drafts[k]['est']} | {start_date[k]} | {due_date[k]} | {slack[k]} | {lane[k]} | {deps} |")
    L.append('')
(root / 'docs' / 'design' / 'critical-path.md').write_text('\n'.join(L), encoding='utf-8')
PY

python3 - "$OUT" "$WRITE" <<'PY' | while IFS= read -r line; do gum log --level info "$line"; done
import json, sys
s = json.load(open(sys.argv[1]))
print(f"{s['issues']} issues, {s['effort']} working days of effort, {s['devs']} people from {s['start']}")
print(f"critical path {s['critical_days']} days; schedule {s['makespan']} days, finishing {s['finish']}")
for m, v in s['milestones'].items():
    print(f"{m}: {v['n']} issues, {v['start']} to {v['due']}")
print(('wrote' if sys.argv[2] == '1' else 'dry run: add --write to write') + ' front matter and docs/design/critical-path.md')
PY
