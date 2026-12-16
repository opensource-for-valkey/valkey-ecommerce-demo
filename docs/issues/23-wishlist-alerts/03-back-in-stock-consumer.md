---
title: "[Wishlist] alerts consumer group: back-in-stock fan-out on inventory.adjusted, notifications and SSE"
labels: [backend, feature:wishlist-alerts, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["23-wishlist-alerts/02-alert-subscriptions", "00-platform/08-notifications-sse", "00-platform/10-notification-consumer"]
estimate: 4
start: 2027-08-03
due: 2027-08-06
---
## Context

[Feature 23](../../design/features/23-wishlist-alerts.md) sections 5.2, 5.4 and 6. New consumer group `alerts` (jobs process) on `events:inventory` and `events:product`, created by `flask streams init`. This issue handles `inventory.adjusted` with `delta > 0`; issue 04 adds `product.updated`. The `alerts` group writes notifications itself, through the same `notify()` as the `notify` group.

## Tests to write first (red)

- [ ] Integration `test_restock_fires_back_in_stock_once`: one `notifications` row `alert.back_in_stock`, one entry in `notifications:<u>`, one message on `notify:<u>`, subscription removed from both sides.
- [ ] Integration `test_duplicate_event_sends_nothing_twice`: redelivered entry finds `dedupe:alerts:<outboxId>:<u>` (`SET ... NX EX 604800` returns nil) and only re-runs `alert_fire_stock.lua`.
- [ ] Integration `test_restock_before_stock_gate_is_retried`: `stock:<p>` still `0` → entry left pending, claimed by `XAUTOCLAIM` after 60 s; after 5 tries acknowledged with `alerts.stock_not_visible`.
- [ ] Integration `test_sold_out_again_keeps_subscription`.
- [ ] Integration `test_negative_adjustment_is_ignored`.
- [ ] Integration `test_fanout_of_1200_subscribers_pages_and_completes` (`SSCAN ... COUNT 500`, three pages, one acknowledgement at the end).
- [ ] Integration `test_alert_creates_notification_and_sse_message` with the realtime test client.
- [ ] Integration `test_alerts_group_does_not_block_stock_group` (`XACKDEL ... ACKED` deletes the entry only after both groups acknowledge).

## Implementation (green)

- [ ] `features/wishlist/consumer.py`, `platform/scripts/alert_fire_stock.lua`; group in `workers/jobs.py` with its own blocking client.
- [ ] Note in 00-platform: the `alerts` group is the second sender of notifications.
- [ ] Metrics `alerts_fired_total`, `alerts_skipped_total`, `alerts_fanout_seconds`; lag in the 08 collector.

## Acceptance criteria

- [ ] Restocking a sold-out product notifies every waiting shopper exactly once, live on an open page.

## Out of scope

Units released by cancelled checkouts (open question 1).
