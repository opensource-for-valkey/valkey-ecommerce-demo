---
title: "[Trending] Leaderboard rebuild from order_items and hot-keys vs trending dashboard panel"
labels: [backend, feature:trending, valkey, postgres, observability, tdd]
milestone: "M5 Insights and AI"
depends_on: ["04-trending/04-sales-leaderboards"]
estimate: 3
start: 2027-06-28
due: 2027-06-30
---
## Context

`04-trending.md` sections 6 and 8. `flask leaderboards rebuild --month YYYYMM` recomputes the boards (units, reporting-currency revenue, one revenue board per order currency) from PostgreSQL with the `trending` consumer stopped, replaces them atomically, and writes `dedupe:trending:<outboxId>` for that month's `order.confirmed` outbox rows of the last 7 days so a restarted consumer doesn't count them again. The metrics exporter (feature 08, metrics ACL user with `+hotkeys|get`) exposes `HOTKEYS GET`; a Grafana panel shows it next to the 1 h global trending top 10.

## Tests to write first (red)

- [ ] `test_leaderboard_matches_sql_rebuild`: after N random orders in INR, JPY, EUR and USD through the stream, `rebuild` produces identical boards (including the `lb:vendor_sales:<YYYYMM>:<CUR>` ones).
- [ ] `test_rebuild_skips_other_reporting_currency`: orders whose `reporting_currency` differs from `REPORTING_CURRENCY` are left out of the reporting board and counted in the log line.
- [ ] `test_rebuild_deletes_empty_currency_board`.
- [ ] `test_rebuild_replaces_atomically`: a reader never sees an empty board during the rebuild (atomic batch `DEL` + `ZADD` + `EXPIREAT`).
- [ ] `test_rebuild_marks_recent_outbox_events_applied`: replaying those stream entries afterwards changes nothing (`zincr_once` returns 0).
- [ ] `test_rebuild_excludes_orders_outside_the_month`.
- [ ] `test_api_user_cannot_run_hotkeys` (`NOPERM`) and the metrics user can.

## Implementation (green)

- [ ] `features/leaderboards/rebuild.py` with the two aggregate queries and the outbox query from the design, keyset pagination, `ZADD` chunks of 500.
- [ ] CLI command `flask leaderboards rebuild --month YYYYMM` (Flask CLI, prints the row counts).
- [ ] Grafana dashboard JSON: panel "Hot keys vs trending".
- [ ] Runbook section in `docs/ops/` describing stop consumer, rebuild, start consumer.

## Acceptance criteria

- [ ] Rebuild of a month with 100,000 order lines finishes under 30 s in the integration test.

## Out of scope

- Rebuilding trending buckets (approximate, they refill within an hour).
