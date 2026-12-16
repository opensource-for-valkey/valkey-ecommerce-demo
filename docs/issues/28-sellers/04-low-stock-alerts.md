---
title: "[Sellers] Low-stock alerts: low-stock CronJob, once per product per 24 h, vendor notifications"
labels: [backend, feature:sellers, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["28-sellers/03-vendor-scoped-api", "00-platform/07-job-queue", "00-platform/08-notifications-sse"]
estimate: 3
start: 2027-08-16
due: 2027-08-18
---
## Context

[Feature 28](../../design/features/28-sellers.md) section 5.3. Every 15 minutes the job reads products at or below `vendors.low_stock_threshold` from PostgreSQL (`on_hand - reserved`), and alerts each vendor user once per product per 24 hours with `SET lowstock_alerted:<productId> 1 NX EX 86400`. The key is deleted when stock is back above the threshold.

## Tests to write first (red)

- [ ] Integration `test_low_stock_alert_once_per_day`: two runs, one notification; the second `SET ... NX EX 86400` returns nil.
- [ ] Integration `test_alert_goes_only_to_the_vendors_users`: `notifications:<userId>` of vendor A's user only; other vendors and customers get nothing.
- [ ] Integration `test_alert_rearms_when_stock_recovers`: restock deletes `lowstock_alerted:<p>`; the next drop alerts again.
- [ ] Integration `test_threshold_zero_alerts_only_when_sold_out`; archived products and suspended vendors are skipped.
- [ ] Integration `test_job_lock_prevents_overlap`: `SET lock:job:low-stock <owner> NX PX 600000`, released with `DELEX ... IFEQ <owner>`.
- [ ] Contract `GET /api/vendor/low-stock` lists the vendor's products at or below the threshold, sorted by `available`.

## Implementation (green)

- [ ] `features/vendor/low_stock.py` and the CronJob entry `flask jobs run low-stock` (manifest in 15-ci-cd/04 style).
- [ ] Notification kind `vendor.low_stock` with payload `{productId, sku, available, threshold}`.
- [ ] Metrics `vendor_low_stock_alerts_total`, gauge `vendor_low_stock_products`.

## Acceptance criteria

- [ ] A vendor gets one alert per product per day while it is low, live over SSE, and the dashboard list is always current.

## Out of scope

Email alerts, per-product thresholds.
