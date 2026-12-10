---
title: "[Ads] ads-rollup CronJob to ad_daily_stats and GET /api/ads/:adId/stats with CTR"
labels: [backend, feature:ads, postgres, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["05-ads/04-impressions-clicks-budget"]
estimate: 4
start: 2027-06-22
due: 2027-06-25
---
## Context

`05-ads.md` sections 3 and 4. CronJob `ads-rollup` (00:15 UTC) copies day D-1 counters of every non-draft ad into `ad_daily_stats` with an upsert that keeps the larger value per field (idempotent, never lowers PostgreSQL). It holds `lock:job:ads-rollup`. Stats merge PostgreSQL days with today's and yesterday's Valkey counters; CTR = clicks / impressions, `null` with 0 impressions. Spend is returned as `{amount, currency}` with the ad's currency (`JOIN ads`); `ad_daily_stats` has no currency column because an ad's currency never changes.

## Tests to write first (red)

- [ ] `test_rollup_copies_yesterday`: counters for D-1 land in `ad_daily_stats`.
- [ ] `test_rollup_is_idempotent_and_never_lowers`: second run with lower Valkey values keeps the first values.
- [ ] `test_rollup_skips_ads_without_counters`.
- [ ] `test_rollup_single_instance`: two concurrent runs, one does the work (`lock:job:ads-rollup`).
- [ ] `test_stats_merge_pg_and_today`.
- [ ] `test_ctr_is_clicks_over_impressions`: 7 / 120 gives `0.0583`; 0 impressions gives `null`.
- [ ] `test_stats_return_ad_currency`: a JPY ad with `spend_amount 3500` returns `"spend": {"amount": 3500, "currency": "JPY"}` per day and in `totals`; a KWD ad returns its 3-decimal amounts unchanged.
- [ ] `test_rollup_keeps_currency_units`: the roll-up copies `ad_spend` as is (no conversion), for JPY, USD and KWD ads.
- [ ] `test_stats_access`: owner vendor and admin only; another vendor gets `404 ad_not_found`.
- [ ] `test_invalid_range`: more than 90 days or `from > to` gives `400 invalid_range`.

## Implementation (green)

- [ ] `shop/cron/ads_rollup.py` (`python -m shop.cron ads-rollup [--day YYYY-MM-DD]`), chunks of 500 ads.
- [ ] `features/ads/stats.py` and the route.
- [ ] Kubernetes CronJob manifest, `concurrencyPolicy: Forbid`.
- [ ] Metrics `ads_rollup_rows_total`, `ads_rollup_last_success_seconds`; alert when over 30 h.

## Acceptance criteria

- [ ] Roll-up of 10,000 ads finishes under 30 s in the integration test.

## Out of scope

- Billing exports.
- Totals across ads of different currencies (feature 08 converts with `fx:rates` for dashboards).
