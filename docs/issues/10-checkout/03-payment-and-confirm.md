---
title: "[Checkout] PaymentProvider flow: payment methods, payment with 3-D Secure, confirm, signed webhook, late-payment refunds"
labels: [backend, feature:checkout, postgres, concurrency, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["10-checkout/02-checkout-start", "17-global-commerce/02-money-and-fx", "17-global-commerce/05-payment-provider"]
estimate: 5
start: 2027-04-23
due: 2027-04-29
---
## Context

`10-checkout.md` sections 4, 5.2, 5.3 and 5.5. One open payment per order (order row lock), `payments_one_capture`, confirm `UPDATE orders ... WHERE status = 'pending' AND expires_at > now() RETURNING` in one transaction with the capture `UPDATE payments ... WHERE id AND order_id AND status = 'pending' AND amount RETURNING id` (no row: `ROLLBACK`, `402 payment_not_captured`), `on_hand -= q`, `reserved -= q`, reservation delete, coupon redemption and `used_count` update, outbox `order.confirmed`. A late or duplicate payment is refunded. Payment goes through the `PaymentProvider` interface (17/05): `GET /api/checkout/payment-methods?country=&currency=` lists methods; `POST /api/checkout/payment` creates the payment in the order's currency and returns `201` with `pending`, `requires_action` (plus a redirect `action`, 3-D Secure) or `captured`; a failed payment is `402 payment_failed` and the order stays `pending`. The `payments` row is `pending`, `requires_action` or `failed` as the provider says and becomes `captured` only in the confirm transaction, after the server asked the provider (`retrieve`). The confirm transaction also sets `reporting_currency`, `reporting_total_amount` and `fx_as_of` (conversion with `fx:rates`, PostgreSQL `fx_rates` as fallback). Webhook route: `POST /api/payments/webhook/<provider>` with a timestamped HMAC signature.

## Tests to write first (red)

- [ ] `test_payment_success_and_failure` with mock tokens `tok_ok` (`201`, status `captured`) and `tok_fail` (`402 payment_failed`); a failed payment leaves the order pending and retryable.
- [ ] `test_payment_methods_depend_on_country_and_currency` (`upi` only for `IN`/`INR`, `card` everywhere), `test_payment_method_not_offered_is_422`, `test_invalid_return_url_is_422`.
- [ ] `test_3ds_flow_requires_action_then_confirm` (`tok_3ds`: `requires_action` with a redirect URL; confirm before the challenge completes is `409 payment_pending`; after `complete_action(..., "captured")` the order is `confirmed`) and `test_3ds_abandoned_order_expires_and_late_capture_is_refunded`.
- [ ] `test_confirm_sets_reporting_amount` (INR 179910 gives EUR 1782, `fx_as_of` equals `__asof`), `test_confirm_falls_back_to_pg_rates` (empty `fx:rates`), `test_confirm_without_reporting_amount_is_refused_by_check`.
- [ ] `test_order_confirmed_payload_has_currency_and_reporting_fields`.
- [ ] `test_confirm_with_failed_or_foreign_payment_is_rejected` (a `failed` payment, another order's payment and a wrong amount: `402 payment_not_captured`, order still `pending`, reservations, stock and coupon unchanged).
- [ ] `test_second_payment_while_one_pending_is_409`.
- [ ] `test_confirm_moves_reserved_to_sold`.
- [ ] `test_two_confirms_capture_once` (browser confirm and webhook in parallel; second returns `200` with the order).
- [ ] Concurrency: `test_confirm_and_cancel_race` (exactly one wins per order).
- [ ] `test_late_payment_after_expiry_is_refunded` (`tok_late`, deadline passed): payment `refunded`, outbox `order.payment_refunded`, `409 order_expired`.
- [ ] `test_webhook_rejects_bad_signature_and_stale_timestamp` (changed body, wrong secret, timestamp 301 s old: `401 invalid_signature`) and accepts a valid signature; `test_webhook_before_confirm_confirms_once`.
- [ ] `test_coupon_redeemed_once_per_user` (`coupon_redemptions_pkey`), `test_coupon_limit_failure_at_confirm_refunds_and_cancels`.
- [ ] `test_confirm_clears_purchased_cart_lines` (`HDEL cart:<userId> ...`).

## Implementation (green)

- [ ] `features/checkout/payments.py`: the checkout side of `PaymentProvider` (`create_payment`, `retrieve`, `verify_webhook`, `refund`) and `MockProvider` (tokens `tok_ok`, `tok_fail`, `tok_3ds`, `tok_late`; `complete_action`; refund idempotent on `provider_ref`), `MOCK_WEBHOOK_SECRET` in settings, `.env.example` placeholder, `PUBLIC_BASE_URL` for the return URL check.
- [ ] `confirm()` shared by the route and the webhook; refund path plus `jobs:payments` retry job.
- [ ] Use the `payment` ID domain (`payment:<uuid>`, conventions section 4).
- [ ] Metrics `checkout_confirmed_total{currency}`, `payments_total{result,method}`, `payment_requires_action_total`, `payments_refunded_total{reason}`, `checkout_confirm_stale_fx_total`.

## Acceptance criteria

- [ ] No test can produce two `captured` payments or a confirmed order past its deadline.
- [ ] `paymentToken` never appears in logs (checked by a log-capture test).
- [ ] No card data is stored or logged (hosted fields only, PCI SAQ A scope).

## Out of scope

- Real providers (Stripe, Adyen adapters), partial refunds and refunds of confirmed orders, cash on delivery, saved payment methods.
