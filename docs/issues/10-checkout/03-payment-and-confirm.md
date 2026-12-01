---
title: "[Checkout] Mock payment provider, POST /api/checkout/payment, confirm and signed webhook, late-payment refunds"
labels: [backend, feature:checkout, postgres, concurrency, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["10-checkout/02-checkout-start"]
---
## Context

`10-checkout.md` sections 4, 5.2, 5.3 and 5.5. One open payment per order (order row lock), `payments_one_capture`, confirm `UPDATE orders ... WHERE status = 'pending' AND expires_at > now() RETURNING` in one transaction with the capture `UPDATE payments ... WHERE id AND order_id AND status = 'pending' AND amount RETURNING id` (no row: `ROLLBACK`, `402 payment_not_captured`), `on_hand -= q`, `reserved -= q`, reservation delete, coupon redemption and `used_count` update, outbox `order.confirmed`. A late or duplicate payment is refunded. `POST /api/checkout/payment` returns `201` only for `succeeded`; a failed charge is `402 payment_failed` and the order stays `pending`.

## Tests to write first (red)

- [ ] `test_payment_success_and_failure` with mock tokens `tok_ok` (`201`, `status: succeeded`) and `tok_fail` (`402 payment_failed`); a failed payment leaves the order pending and retryable.
- [ ] `test_confirm_with_failed_or_foreign_payment_is_rejected` (a `failed` payment, another order's payment and a wrong amount: `402 payment_not_captured`, order still `pending`, reservations, stock and coupon unchanged).
- [ ] `test_second_payment_while_one_pending_is_409`.
- [ ] `test_confirm_moves_reserved_to_sold`.
- [ ] `test_two_confirms_capture_once` (browser confirm and webhook in parallel; second returns `200` with the order).
- [ ] Concurrency: `test_confirm_and_cancel_race` (exactly one wins per order).
- [ ] `test_late_payment_after_expiry_is_refunded` (`tok_late`, deadline passed): payment `refunded`, outbox `order.payment_refunded`, `409 order_expired`.
- [ ] `test_webhook_rejects_bad_signature` (`401 invalid_signature`) and accepts a valid HMAC.
- [ ] `test_coupon_redeemed_once_per_user` (`coupon_redemptions_pkey`), `test_coupon_limit_failure_at_confirm_refunds_and_cancels`.
- [ ] `test_confirm_clears_purchased_cart_lines` (`HDEL cart:<userId> ...`).

## Implementation (green)

- [ ] `features/checkout/payments.py` `MockProvider` (charge, status, refund; idempotent on `provider_ref`), `MOCK_WEBHOOK_SECRET` in settings, `.env.example` placeholder.
- [ ] `confirm()` shared by the route and the webhook; refund path plus `jobs:payments` retry job.
- [ ] Use the `payment` ID domain (`payment:<uuid>`, conventions section 4).
- [ ] Metrics `checkout_confirmed_total`, `payments_total{result}`, `payments_refunded_total{reason}`.

## Acceptance criteria

- [ ] No test can produce two `captured` payments or a confirmed order past its deadline.
- [ ] `paymentToken` never appears in logs (checked by a log-capture test).

## Out of scope

- Real providers, refunds of confirmed orders.
