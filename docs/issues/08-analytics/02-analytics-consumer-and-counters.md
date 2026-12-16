---
title: "[Analytics] analytics consumer group and per-request recording: time-bucketed counters, HyperLogLogs, latency bucket hashes"
labels: [backend, feature:analytics, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["00-platform/06-projector", "10-checkout/03-payment-and-confirm", "04-trending/01-interaction-events-api", "03-cart-coupons/01-cart-items", "17-global-commerce/02-money-and-fx", "17-global-commerce/07-consent"]
estimate: 4
start: 2027-05-25
due: 2027-05-28
---
## Context

`08-analytics.md` section 3. Consumer group `analytics` on `events:order` (`order.created`, `order.confirmed`) and `events:interaction` (`type add_to_cart`, `viewerId`, appended by the cart service of `03-cart-coupons/01`; no dedupe needed for `PFADD`). The group runs in the jobs process and is created by `flask streams init` (pre-deploy Job, ID `0`); the consumer never creates it. For `order.confirmed` (payload `userId`, `confirmedAt`, `confirmedAtTs`, `currency`, `totalAmount`, `reportingCurrency`, `reportingTotalAmount`, `items`, bare UUIDs): `SET dedupe:analytics:<outboxId> 1 NX EX 604800` first, no query for amounts, then one non-atomic batch of `INCREX ... ENX` (`metrics:revenue:<hour>` by the reporting amount, `metrics:revenue:cur:<CUR>:<hour>` by the order total), `PFADD` and `EXPIRE ... NX`. The viewer-based `PFADD`s are consent-gated: `add_to_cart` entries with an empty `viewerId` are skipped, `active_users:*` per request only with `analytics` consent, and the buyer is added only with `personalization` consent (one indexed read of `consent_events`). Counters that need no viewer always count. Per request, after the response is sent: `HINCRBY metrics:latency:<minute> <bucket> 1`, `INCREX metrics:http:<class>:<minute> EX 86400 ENX`, `PFADD active_users:<YYYYMMDD>:<HH>`. Buckets use event time (`confirmedAtTs`).

## Tests to write first (red)

- [ ] Unit: bucket arithmetic, `bucket_field`, `quantile` (5 / 25 / 50 ms on the reference counts).
- [ ] `test_order_confirmed_increments_minute_and_hour_buckets`, `test_revenue_is_summed_per_hour` (reporting amounts 1782 + 1998 = 3780).
- [ ] `test_revenue_reporting_and_per_currency` (INR 179910 and JPY 3500: keys `metrics:revenue:cur:INR:<hour>` 179910 and `...:JPY:<hour>` 3500, no key for a currency without orders) and `test_revenue_uses_payload_amounts_without_sql`.
- [ ] `test_active_users_skips_viewer_without_analytics_consent`, `test_abandonment_ignores_viewer_without_consent` (empty `viewerId`, latest `consent_events` row for `personalization` `granted = false` or no row: not added; the order and revenue counters still count the order).
- [ ] `test_duplicate_event_counted_once`.
- [ ] `test_revenue_uses_order_total_not_item_sum` (discount, shipping and exclusive tax included).
- [ ] `test_late_event_fills_its_own_minute`.
- [ ] `test_every_metrics_key_has_a_ttl`.
- [ ] `test_active_users_counts_distinct_users` and the 24 h union.
- [ ] `test_record_request_never_raises` (Valkey stopped: the request still returns 200).

## Implementation (green)

- [ ] `features/analytics/consumer.py`, `features/analytics/keys.py`, request hook with `response.call_on_close`.
- [ ] `analytics_events_total{type,result}`.

## Acceptance criteria

- [ ] Counters agree with `idx:orders` within 1 % over a 1000-order integration run.

## Out of scope

- Backfilling counters from PostgreSQL.
- Refunds of confirmed orders (not in v1, feature 10).
