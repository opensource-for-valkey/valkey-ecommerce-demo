---
title: "[Returns] Partial, idempotent refunds: PaymentProvider.refund(amount, currency, idempotency_key), refund cap, jobs:payments retries"
labels: [backend, feature:returns, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["26-returns/01-policy-schema-and-refund-math", "17-global-commerce/05-payment-provider", "10-checkout/03-payment-and-confirm", "00-platform/07-job-queue"]
estimate: 3
start: 2027-08-11
due: 2027-08-13
---
## Context

[Feature 26](../../design/features/26-returns.md) sections 5.2 and 6.

- `PaymentProvider.refund(provider_ref)` becomes `refund(provider_ref, amount=None, currency=None, idempotency_key=None) -> RefundResult`. `None` keeps the full late-payment refund of 10-checkout working.
- The mock provider keeps refunds per `idempotency_key` and rejects amounts above what is left of the capture.
- The `refund` job on `jobs:payments`:
  1. claims a `pending` `refunds` row;
  2. calls the provider with `refund:<id>`;
  3. on success, updates the refund and return in one transaction, calls the credit-note hook (26/04) and writes outbox `return.refunded`.

## Tests to write first (red)

- [ ] Unit mock provider:
  - a repeat with the same `idempotency_key` returns the same `refund_ref`;
  - an amount above the refundable remainder raises `RefundRejected`;
  - `tok_refund_fail` raises a transient error twice, then succeeds;
  - a full refund with `amount=None` still works (10-checkout regression).
- [ ] Integration:
  - `test_refund_retry_does_not_refund_twice` (provider records the refund, then the call times out; the retry returns the same ref, and the provider total equals the amount once);
  - `test_failed_refund_after_five_attempts_marks_failed_and_alerts_metric`;
  - `test_full_return_marks_payment_refunded`;
  - `test_refund_cap_blocks_hand_edited_overrefund` (a manually inserted earlier refund makes the next one exceed `payments.amount` → `409 refund_exceeds_payment`, nothing written).
- [ ] Integration `test_late_payment_refund_still_full_amount` (10-checkout section 5.5 path unchanged).
- [ ] Contract: a webhook `refund.succeeded` from the mock is verified like the payment webhooks, and is idempotent with the job path.

## Implementation (green)

- [ ] `features/checkout/payments.py`: the new `refund` signature, `RefundResult`, mock storage per idempotency key, `jobs:payments` handler `refund`.
- [ ] `features/returns/refunds.py`: `queue_refund(conn, return_row, amounts)` with the payment `FOR UPDATE` cap check; `complete_refund(conn, refund_id, result)`.
- [ ] Update 10-checkout section 5.2 and 17/05 docs with the new signature.

## Acceptance criteria

- [ ] Killing the jobs worker between the provider call and the commit, then restarting it, results in exactly one provider refund and a `refunded` return.

## Out of scope

Real provider adapters; refunds to a different payment method or as store credit.
