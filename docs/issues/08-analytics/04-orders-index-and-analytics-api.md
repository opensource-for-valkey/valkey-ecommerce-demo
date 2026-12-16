---
title: "[Analytics] idx:orders with confirmedAt, FT.AGGREGATE KPIs, admin analytics API and live dashboard endpoint"
labels: [backend, feature:analytics, valkey, search, tdd]
milestone: "M5 Insights and AI"
depends_on: ["08-analytics/02-analytics-consumer-and-counters", "10-checkout/05-order-history-and-read-model", "17-global-commerce/02-money-and-fx"]
estimate: 3
start: 2027-06-04
due: 2027-06-08
---
## Context

`08-analytics.md` sections 3 (`idx:orders`) and 4. `FT.CREATE idx:orders ON JSON PREFIX 1 order: SCHEMA $.total NUMERIC, $.reportingTotal NUMERIC, $.currency TAG, $.shippingCountry TAG, $.userId TAG, $.status TAG, $.createdAtTs NUMERIC SORTABLE, $.confirmedAtTs NUMERIC SORTABLE` (run by `ops`). KPIs with `GROUPBY 0` reducers `COUNT`, `SUM`, `AVG`, `QUANTILE 2 @reportingTotal 0.95`, `SUM 1 @reportingTotal`, `COUNT_DISTINCTISH 1 @userId`. `@total` is in the order currency: it is summed only after `GROUPBY @currency`. Endpoints `/api/analytics/dashboard`, `/revenue`, `/orders`, `/active-users`, admin only.

## Tests to write first (red)

- [ ] `test_order_kpis_from_index` (200 mixed INR, EUR and JPY sample documents: count 150, `SUM @reportingTotal` 539058, buyers 39 exact; p95 within 10 %).
- [ ] `test_kpis_by_currency_matches_python` (`GROUPBY @currency` with `SUM @total` per currency; the group field comes back as `$.currency`).
- [ ] `test_revenue_endpoint_rejects_disabled_currency` (`400 invalid_currency`) and `test_revenue_endpoint_per_currency` (`?currency=INR` reads the per-currency keys).
- [ ] `test_pending_orders_indexed_but_not_revenue`.
- [ ] `test_counters_match_index` (`APPLY floor(@confirmedAt / 3600) * 3600 ... GROUPBY 1 @hour`).
- [ ] Contract: `/revenue` (`1h`, `1d`, `range_too_large`, money as `{amount, currency}`), `/orders` (`1m` within 24 h, `1h` within 7 days), `/active-users` (`1h`, `24h`), `/dashboard` shape.
- [ ] `test_analytics_api_is_admin_only` (`403` for a customer, `401` anonymous).
- [ ] `test_dashboard_reflects_order_within_5_s`.

## Implementation (green)

- [ ] `features/analytics/api.py`, `service.py` (bucket lists, one `MGET`, quantiles from latency hashes).
- [ ] `flask search create-indexes` includes `idx:orders`; test fixtures recreate it after `FLUSHALL`.

## Acceptance criteria

- [ ] The dashboard endpoint answers in under 50 ms p95 with 10,000 order documents.

## Out of scope

- Frontend admin dashboard page (frontend issue).
