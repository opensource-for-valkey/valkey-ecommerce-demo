---
title: "[Checkout] POST /api/checkout/start: idempotent, locked, repriced, reserved in Valkey and PostgreSQL"
labels: [backend, feature:checkout, valkey, postgres, concurrency, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["10-checkout/01-stock-gate-and-reconciler", "00-platform/05-outbox-relay", "11-delivery/01-zones-warehouses-serviceability", "03-cart-coupons/02-pricing-and-price-locks", "03-cart-coupons/05-apply-coupon", "01-auth/06-addresses", "17-global-commerce/01-reference-data-and-config", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/04-tax-and-shipping", "17-global-commerce/10-address-validation"]
estimate: 5
start: 2027-04-16
due: 2027-04-22
---
## Context

`10-checkout.md` sections 3, 4 and 5.1. Validate `Idempotency-Key` (`^[A-Za-z0-9_-]{8,128}$`), `SET idem:<userId>:<key> <fingerprint> NX EX 86400`, `SET lock:checkout:<userId> <requestId> NX EX 30` (`requestId = uuid.uuid4().hex`, never the trace ID), reprice from read models (feature 03 quote), coupon gate `INCREX coupon_uses:<CODE> BYINT 1 UBOUND <limit>`, stock gate per line, then one PostgreSQL transaction (`orders`, `order_items`, conditional `inventory` update, `inventory_reservations`, outbox `order.created`), `ZADD checkout:expiry`. `orders.request_hash` and `outbox.traceparent` come from the base migration (`00-platform/02-postgres-migrations`); this issue adds no migration. The address comes from `01-auth/06-addresses` (`addressId` must belong to the user). Rate limit: `/api/checkout/start` 5 per minute per user (sliding), fail closed (feature 12).

Global rules (ADR 0016, `10-checkout.md` section 4 "Totals"): the address country must be enabled with a `tax_rates` and a `shipping_rates` row (`422 country_not_supported`); `serviceability(country, lat=..., lng=...)` from feature 11 (`422 address_not_serviceable`); unit prices re-quoted in the cart currency (price lock, else `price_for`), never from the request; coupon currency must match (`422 coupon_currency_mismatch`); shipping from `shipping_rates` with the free-from rule (converted when the rate currency differs); tax from `TaxProvider` (inclusive or exclusive formula); the order stores `currency`, `tax_amount`, `tax_inclusive`, `tax_rate_bps`, `shipping_country`, `locale` and satisfies the `total_amount` `CHECK`. API money is `{amount, currency}`.

## Tests to write first (red)

- [ ] Unit, each row of the `10-checkout.md` totals table as a fixture: `test_tax_inclusive_modes` (IN 18 %, DE 19 %, JP 10 %, GB 20 %), `test_tax_exclusive_added_on_top` (USD 5000 - 500 + 599 shipping: tax 370, total 5469), `test_zero_and_three_decimal_currencies` (JPY total 3500, tax 318; KWD base 13500, tax 675, total 14175), `test_free_shipping_boundary` (net equal to `free_from` is free, one minor unit less pays; NULL never free), `test_shipping_fee_converted_to_order_currency` (399 GBP gives 519 USD cents), and hypothesis properties for both tax modes (including `tax == (total * 18 + 59) // 118` for 1800 bps inclusive).
- [ ] Integration (PG): every fixture inserts into `orders` without violating a `CHECK`; an exclusive total that omits the tax violates `orders_check1`.
- [ ] Unit: `request_fingerprint` and `Idempotency-Key` validation.
- [ ] `test_start_reserves_in_valkey_and_postgres`.
- [ ] `test_out_of_stock_compensates_gate` (multi-line cart) and `test_postgres_failure_compensates_gate`.
- [ ] Concurrency: `test_50_checkouts_race_for_10_units` (exactly 10 orders, never negative).
- [ ] Concurrency: `test_postgres_stops_oversell_when_gate_drifts` (gate 1000, still 10).
- [ ] Concurrency: `test_double_submit_creates_one_order` (10 parallel, one order, `409 checkout_in_progress` for the rest).
- [ ] `test_same_key_different_body_is_422`, `test_replay_after_valkey_loss_returns_original_order`.
- [ ] `test_lock_is_released_only_by_owner` (`DELEX ... IFEQ`).
- [ ] `test_prices_come_from_server` (a request with an `amount` field is rejected by the model; read-model price used).
- [ ] `test_coupon_gate_never_exceeds_limit` (20 users, `usage_limit = 5`) and `test_coupon_already_used_by_user_is_409`.
- [ ] `test_address_of_other_user_is_404` (`404 address_not_found`).
- [ ] `test_checkout_rejects_unserviceable_address` (`422 address_not_serviceable`, no gate touched), `test_checkout_rejects_address_without_location`.
- [ ] `test_checkout_rejects_disabled_country` (`US` disabled, and an enabled country without a `tax_rates` row: `422 country_not_supported`, no gate touched).
- [ ] `test_coupon_currency_mismatch_is_422`, `test_requote_uses_cart_currency` (same product, INR and EUR carts), `test_currency_unavailable_is_422` (disabled currency or rate older than 3 days).
- [ ] `test_order_stores_tax_and_shipping_fields` (currency, `tax_*`, `shipping_country`, `locale`) and `test_order_contract_has_tax_object` (`tax: {amount, inclusive, rateBps, name}`, money pairs).
- [ ] Contract: `201` body, `200` replay body, every error code in section 4.

## Implementation (green)

- [ ] `features/checkout/service.py` `start()`, `repo.py` start transaction (lines in `product_id` order, retry once on `40P01`), `api.py` route.
- [ ] Compensation in `finally` for both gates; lock release in `finally`.
- [ ] Metrics `checkout_started_total{result}` (results include `country`, `unserviceable`, `currency`), `checkout_gate_compensations_total`. Logs carry `orderId` and `traceId`, never the address, phone or recipient name.

## Acceptance criteria

- [ ] The concurrency tests pass 20 times in a row in CI.
- [ ] The response has the `tax` object and money as `{amount, currency}`; there is no `taxIncluded` field and no hard-coded 18, 49 or 999 anywhere in the checkout code (checked by a grep test).

## Out of scope

- Payment and confirm (issue 03), expiry (issue 04).
- US sales tax and any tax provider other than the table provider.
- Cross-border and carrier shipping.
