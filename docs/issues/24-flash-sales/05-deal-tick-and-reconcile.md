---
title: "[Deals] deal-tick CronJob: remove ended deals from the sets, two-run deal_left reconciler, remaining-units gauge"
labels: [backend, feature:flash-sales, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["24-flash-sales/04-checkout-deal-gates", "00-platform/07-job-queue"]
estimate: 2
start: 2027-10-06
due: 2027-10-07
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) section 5.3. Every minute under `lock:job:deal-tick`: `ZREM` deals that ended more than an hour ago from `deals:by_end` and `deals:product:<p>`; compare `deal_left:<d>` with `quantity - claimed` for live deals using feature 10's two-run rule and `deal_reconcile` notes (field TTL 15 min); fix with `SET deal_left:<d> <expected> IFEQ <observed>`.

## Tests to write first (red)

- [ ] Integration `test_deal_tick_removes_ended_deals` (kept for one hour after the end).
- [ ] Integration `test_deal_tick_fixes_drift_on_second_run` and `test_deal_tick_does_not_fix_when_version_moved`.
- [ ] Integration `test_deal_tick_lock_prevents_two_runs`.
- [ ] Unit gauge `deal_units_remaining{deal}` only for live deals.

## Implementation (green)

- [ ] `workers/jobs.py` CronJob entry `deal-tick`; Kubernetes CronJob manifest (15-ci-cd/04 pattern).

## Acceptance criteria

- [ ] A gate that drifted after a crash is correct again within two minutes.

## Out of scope

Notifications when a wished-for product goes on a deal (feature 23).
