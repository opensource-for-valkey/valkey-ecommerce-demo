---
title: "[Analytics] /metrics/business: custom collector over Valkey (one batch), HOTKEYS export via the metrics ACL user, stream lag"
labels: [backend, feature:analytics, valkey, observability, tdd]
milestone: "M5 Insights and AI"
depends_on: ["08-analytics/01-prometheus-multiprocess-system-metrics", "08-analytics/02-analytics-consumer-and-counters", "17-global-commerce/01-reference-data-and-config"]
estimate: 3
start: 2027-06-17
due: 2027-06-21
---
## Context

`08-analytics.md` section 5.2. The revenue gauges are `shop_revenue_current_hour_reporting` (minor units of `REPORTING_CURRENCY`) and `shop_revenue_current_hour_by_currency{currency}`. `BusinessCollector` is registered only on the per-request registry of `/metrics/business` and reads everything with one `Batch(is_atomic=False)` through a second GLIDE client authenticated as the `metrics` user (`+hotkeys|get`, read-only keys). Prometheus scrapes it once through the `api-metrics` Service. `hotkeys-top-k 20` is set in `valkey-state.conf`.

## Tests to write first (red)

- [ ] `test_business_collector_exposes_all_metrics` (orders last minute and hour, revenue in the reporting currency, revenue by `currency`, AOV, active users 1 h and 24 h, abandonment, items in stock, hot keys, stream lag and pending).
- [ ] `test_business_scrape_is_fast` (under 20 ms against a local container).
- [ ] `test_business_collector_survives_valkey_timeout` (missing values, `shop_business_scrape_errors_total` incremented, no exception).
- [ ] `test_hot_keys_exported` and `test_api_user_cannot_read_hotkeys` (`NOPERM`).
- [ ] `test_metrics_user_cannot_write` (`SET`, `XADD`, `HOTKEYS RESET` refused) and `test_metrics_user_reads_stream_lag` (`XINFO GROUPS events:order` allowed).
- [ ] `test_collector_not_on_default_registry`.
- [ ] `test_business_collector_currency_label_is_bounded` (label values come only from enabled currencies in `ref:currencies`; an order in a later-disabled currency is not exported).

## Implementation (green)

- [ ] `features/analytics/collector.py`, `clients/valkey.py` `metrics_state()` (lazy, after fork), `VALKEY_METRICS_PASSWORD` in settings and `.env.example`.
- [ ] Use the `app-metrics` role defined in 00-platform section 7 (`ops/valkey/acl.valkey`); this issue adds no role definition. Needs read on `metrics:*`, `active_users:*`, `XINFO GROUPS` on `events:*`, `jobs:*`, `logs:app`, and `HOTKEYS GET`.

## Acceptance criteria

- [ ] With two api pods, every business series appears exactly once in Prometheus.

## Out of scope

- Alert rules (issue 05).
