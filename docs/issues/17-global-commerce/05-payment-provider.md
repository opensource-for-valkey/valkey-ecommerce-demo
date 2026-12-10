---
title: "[Global] PaymentProvider interface, mock provider with 3-D Secure and signed webhook"
labels: [backend, feature:global, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["17-global-commerce/02-money-and-fx", "01-auth/02-sessions-and-csrf", "12-rate-limiting/02-fixed-window-middleware"]
estimate: 3
start: 2027-04-15
due: 2027-04-19
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.9, ADR 0016 section 9. The interface and the mock are exactly what [10-checkout](../../design/features/10-checkout.md) section 5.2 calls. Card data never reaches the backend (hosted fields or redirect, PCI DSS SAQ A).

## Tests to write first (red)

- [ ] `test_methods_by_country_and_currency`: `IN`/`INR` gives `card`, `upi`; `DE`/`EUR` gives `card`, `sepa_debit`, `ideal`; `JP`/`JPY` gives `card`.
- [ ] `test_tokens_choose_outcome_and_3ds_flow`: `tok_ok` is `captured`, `tok_fail` `failed`, `tok_late` `pending`, `tok_3ds` is `requires_action` with a redirect action; `complete_action(ref, "captured", now)` returns a signed webhook and `retrieve` then says `captured`.
- [ ] `test_webhook_signature_rules`: valid at 300 s accepted, 301 s refused; one changed byte, missing header, malformed header (`t=abc,v1=00`) and another secret refused.
- [ ] `test_refund_is_idempotent_and_validates_input`: two refunds of one `provider_ref` succeed, an unknown reference raises, a zero amount and an `http://` return URL raise, a secret shorter than 16 characters raises.
- [ ] `test_webhook_route_uses_raw_body_and_returns_401_on_bad_signature`: raw bytes are used (a body with one added space is `401`), unknown provider is `404`, valid is `204`.
- [ ] Contract: `GET /api/checkout/payment-methods?country=&currency=` returns `{"methods": [...]}` from `PaymentProvider.methods` and `422 country_not_supported` or `422 currency_unavailable` for values that are not enabled.

## Implementation (green)

- [ ] `features/checkout/payments.py`: `Method`, `PaymentResult`, `WebhookEvent`, `PaymentProvider` (Protocol), `InvalidSignature`, `PaymentError`, `sign()`, `MockProvider(secret)`, provider registry `get_provider(name)`.
- [ ] Route `POST /api/payments/webhook/<provider>` excluded from session and CSRF middleware, reading `request.get_data()`; handler body belongs to 10/03.
- [ ] `MOCK_WEBHOOK_SECRET` in `.env.example` (placeholder, at least 16 characters).
- [ ] Metric `payment_webhooks_total{provider,result}`; log `payment.webhook.rejected`.

## Acceptance criteria

- [ ] The checkout feature can swap `MockProvider` for another adapter by registering it, with no change in checkout code.
- [ ] No card number, expiry or CVC is accepted, stored or logged anywhere in the backend.

## Out of scope

Real providers (Stripe, Adyen adapters), the order and payment rows and the confirm transaction (10/03), refunds of confirmed orders, saved payment methods, chargebacks.
