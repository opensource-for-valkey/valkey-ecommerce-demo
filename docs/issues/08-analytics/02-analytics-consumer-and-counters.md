---
title: "[Analytics] analytics consumer group and per-request recording: time-bucketed counters, HyperLogLogs, latency bucket hashes"
labels: [backend, feature:analytics, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["00-platform/06-projector", "10-checkout/03-payment-and-confirm", "04-trending/01-interaction-events-api", "03-cart-coupons/01-cart-items"]
---
## Context

`08-analytics.md` section 3. Consumer group `analytics` on `events:order` (`order.created`, `order.confirmed`) and `events:interaction` (`type add_to_cart`, `viewerId`, appended by the cart service of `03-cart-coupons/01`; no dedupe needed for `PFADD`). The group runs in the jobs process and is created by `flask streams init` (pre-deploy Job, ID `0`); the consumer never creates it. For `order.confirmed` (payload `userId`, `confirmedAt`, `confirmedAtTs`, `items`, bare UUIDs): `SET dedupe:analytics:<outboxId> 1 NX EX 604800` first, read `total_amount` by primary key, then one non-atomic batch of `INCREX ... ENX`, `PFADD` and `EXPIRE ... NX`. Per request, after the response is sent: `HINCRBY metrics:latency:<minute> <bucket> 1`, `INCREX metrics:http:<class>:<minute> EX 86400 ENX`, `PFADD active_users:<YYYYMMDD>:<HH>`. Buckets use event time (`confirmedAtTs`).

## Tests to write first (red)

- [ ] Unit: bucket arithmetic, `bucket_field`, `quantile` (5 / 25 / 50 ms on the reference counts).
- [ ] `test_order_confirmed_increments_minute_and_hour_buckets`, `test_revenue_is_summed_per_hour` (1800 + 948 = 2748).
- [ ] `test_duplicate_event_counted_once`.
- [ ] `test_revenue_uses_order_total_not_item_sum` (discount and shipping included).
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
