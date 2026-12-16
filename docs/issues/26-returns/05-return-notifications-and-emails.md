---
title: "[Returns] Notifications and emails for approved, rejected and refunded returns"
labels: [backend, feature:returns, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["26-returns/04-staff-review-and-receive", "00-platform/10-notification-consumer", "25-email/01-email-delivery", "25-email/04-order-emails"]
estimate: 2
start: 2027-10-08
due: 2027-10-11
---
## Context

[Feature 26](../../design/features/26-returns.md) section 3 (Valkey) and [feature 25](../../design/features/25-email.md) section 5.

- The `notify` group (00-platform) reads `events:return` and turns `return.approved`, `return.rejected`, `return.refunded` and `return.expired` into durable notifications on `notifications:<userId>`.
- The `email` group (25/04) maps `return.approved` → `return_approved` (with the label link), `return.rejected` → `return_rejected` (with the reason), and `return.refunded` → `return_refunded` (amount in the order currency). Each email is enqueued with `idempotency_key = "<template>:<returnId>"` and category `order`.

## Tests to write first (red)

- [ ] Integration:
  - `test_return_approved_notifies_and_emails_once` (duplicate outbox delivery → one notification row, one `email_messages` row);
  - `test_return_requested_and_received_send_no_email`;
  - `test_return_refunded_email_shows_amount_in_order_currency` (JPY, EUR).
- [ ] Unit templates: `return_approved`, `return_rejected` and `return_refunded` exist in `en` and `es`; the rejected email maps each `reject_reason` to a sentence and never includes the staff note.
- [ ] Integration `test_return_notifications_streamed_over_sse` (realtime process).

## Implementation (green)

- [ ] `notify` and `email` consumer groups on `events:return` (`flask streams init`), handlers and templates.

## Acceptance criteria

- [ ] In compose, approving a return shows a notification in the storefront and an email in Mailpit within 5 s.

## Out of scope

SMS and push.
