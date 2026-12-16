---
title: "[Email] Order emails from events:order: confirmed, shipped (tracking link), delivered, late-payment refund"
labels: [backend, feature:email, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["25-email/01-email-delivery", "10-checkout/03-payment-and-confirm", "10-checkout/04-cancel-and-expiry-sweep", "11-delivery/04-status-changes-and-read-model"]
estimate: 3
start: 2027-09-06
due: 2027-09-08
---
## Context

[Feature 25](../../design/features/25-email.md) section 5 (order emails). Consumer group `email` on `events:order` (jobs process). It maps:

| Event | Email template |
|-------|------------|
| `order.confirmed` | `order_confirmed` |
| `order.shipped` | `order_shipped` |
| `order.delivered` | `order_delivered` |
| `order.payment_refunded` | `order_refunded` |

Each row is written with `enqueue(..., user_id=<owner>, category="order", idempotency_key="<template>:<orderId>")`, which does nothing when the key exists. The worker renders lines, totals, tax and the tracking link from PostgreSQL in the order's currency and the user's locale.

## Tests to write first (red)

- [ ] Integration:
  - `test_confirmed_order_sends_one_confirmation`;
  - `test_duplicate_order_event_sends_one_email` (the same outbox entry delivered twice, and also re-published by the relay);
  - `test_cancelled_pending_order_sends_nothing`;
  - `test_late_payment_refund_sends_order_refunded`.
- [ ] Integration `test_shipped_email_has_tracking_link`: `PUBLIC_BASE_URL/track/<trackingCode>` and no recipient phone.
- [ ] Unit render:
  - an exclusive-tax order shows the tax line added to the total;
  - an inclusive one shows "includes tax";
  - a JPY order has no decimals;
  - the `es` template is used for `users.locale = 'es-MX'`.
- [ ] Integration `test_conflicting_row_still_queued_is_reenqueued` (crash between the insert and the `XADD`).
- [ ] Integration `test_email_consumer_group_created_by_streams_init`.

## Implementation (green)

- [ ] `features/email/consumer.py` (group `email` on `events:order`, `XACKDEL`); register in `flask streams init` and the jobs process group table (00-platform section 3).
- [ ] Order templates `order_confirmed`, `order_shipped`, `order_delivered`, `order_refunded` in `en` and `es`; `context_for` loads the order, items, tax and delivery tracking code.

## Acceptance criteria

- [ ] Checkout end to end in compose: the confirmation is in Mailpit within 5 s of confirm; driving the delivery to `delivered` gives the shipped and delivered emails once each.

## Out of scope

Return emails (26/05), invoices as attachments (feature 27), per-template opt-out.
