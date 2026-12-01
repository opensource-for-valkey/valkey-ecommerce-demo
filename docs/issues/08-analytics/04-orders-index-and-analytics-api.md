---
title: "[Analytics] idx:orders with confirmedAt, FT.AGGREGATE KPIs, admin analytics API and live dashboard endpoint"
labels: [backend, feature:analytics, valkey, search, tdd]
milestone: "M5 Insights and AI"
depends_on: ["08-analytics/02-analytics-consumer-and-counters", "10-checkout/05-order-history-and-read-model"]
---
## Context

`08-analytics.md` sections 3 (`idx:orders`) and 4. `FT.CREATE idx:orders ON JSON PREFIX 1 order: SCHEMA $.total NUMERIC, $.userId TAG, $.status TAG, $.createdAtTs NUMERIC SORTABLE, $.confirmedAtTs NUMERIC SORTABLE` (run by `ops`). KPIs with `GROUPBY 0` reducers `COUNT`, `SUM`, `AVG`, `QUANTILE 2 @total 0.95`, `COUNT_DISTINCTISH 1 @userId`. Endpoints `/api/analytics/dashboard`, `/revenue`, `/orders`, `/active-users`, admin only.

## Tests to write first (red)

- [ ] `test_order_kpis_from_index` (200 sample documents: count 150, revenue 744000, buyers 37 exact; p95 within 2 %).
- [ ] `test_pending_orders_indexed_but_not_revenue`.
- [ ] `test_counters_match_index` (`APPLY floor(@confirmedAt / 3600) * 3600 ... GROUPBY 1 @hour`).
- [ ] Contract: `/revenue` (`1h`, `1d`, `range_too_large`), `/orders` (`1m` within 24 h, `1h` within 7 days), `/active-users` (`1h`, `24h`), `/dashboard` shape.
- [ ] `test_analytics_api_is_admin_only` (`403` for a customer, `401` anonymous).
- [ ] `test_dashboard_reflects_order_within_5_s`.

## Implementation (green)

- [ ] `features/analytics/api.py`, `service.py` (bucket lists, one `MGET`, quantiles from latency hashes).
- [ ] `flask search create-indexes` includes `idx:orders`; test fixtures recreate it after `FLUSHALL`.

## Acceptance criteria

- [ ] The dashboard endpoint answers in under 50 ms p95 with 10,000 order documents.

## Out of scope

- Frontend admin dashboard page (frontend issue).
