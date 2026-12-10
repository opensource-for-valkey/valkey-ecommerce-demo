---
title: "[Platform] Notification consumer: order and delivery events become notifications"
labels: [backend, feature:platform, valkey, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["00-platform/08-notifications-sse", "10-checkout/03-payment-and-confirm", "11-delivery/04-status-changes-and-read-model"]
estimate: 2
start: 2027-05-19
due: 2027-05-20
---
## Context

[00-platform section 5, "Notification consumer"](../../design/features/00-platform.md). Consumer group `notify` (jobs process) on `events:order` (`order.confirmed`, `order.cancelled`, `order.payment_refunded`) and `events:delivery` (`delivery.status_changed`). Nothing else sends notifications.

## Tests to write first (red)

- [ ] `test_order_confirmed_creates_notification`: one `shop.notifications` row (`kind = order.confirmed`) and one entry in `notifications:<userId>` with a 90-day TTL, published on `notify:<userId>`.
- [ ] `test_redelivered_event_creates_nothing` (`dedupe:notify:<outboxId>`).
- [ ] `test_crash_after_insert_keeps_the_row`: kill the consumer after the PostgreSQL commit; on redelivery no second row is inserted and `GET /api/notifications` still lists it.
- [ ] `test_cancelled_order_reason_in_payload` for `expired`, `user`, `payment_failed`.
- [ ] `test_delivery_status_change_notifies_order_owner_only`.
- [ ] `test_unknown_event_type_is_acknowledged_and_ignored`.

## Implementation (green)

- [ ] `workers/notify_consumer.py` registered in the jobs process; mapping table event -> `kind` and text.
- [ ] `GET /api/notifications` falls back to PostgreSQL for entries older than the stream holds.

## Acceptance criteria

- [ ] Each listed event produces exactly one notification for the right user.

## Out of scope

Email, SMS or push delivery.
