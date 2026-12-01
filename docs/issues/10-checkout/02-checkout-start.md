---
title: "[Checkout] POST /api/checkout/start: idempotent, locked, repriced, reserved in Valkey and PostgreSQL"
labels: [backend, feature:checkout, valkey, postgres, concurrency, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["10-checkout/01-stock-gate-and-reconciler", "00-platform/05-outbox-relay", "11-delivery/01-zones-warehouses-serviceability", "03-cart-coupons/02-pricing-and-price-locks", "03-cart-coupons/05-apply-coupon", "01-auth/06-addresses"]
---
## Context

`10-checkout.md` sections 3, 4 and 5.1. Validate `Idempotency-Key` (`^[A-Za-z0-9_-]{8,128}$`), `SET idem:<userId>:<key> <fingerprint> NX EX 86400`, `SET lock:checkout:<userId> <requestId> NX EX 30` (`requestId = uuid.uuid4().hex`, never the trace ID), reprice from read models (feature 03 quote), coupon gate `INCREX coupon_uses:<CODE> BYINT 1 UBOUND <limit>`, stock gate per line, then one PostgreSQL transaction (`orders`, `order_items`, conditional `inventory` update, `inventory_reservations`, outbox `order.created`), `ZADD checkout:expiry`. `orders.request_hash` and `outbox.traceparent` come from the base migration (`00-platform/02-postgres-migrations`); this issue adds no migration. The address comes from `01-auth/06-addresses` (`addressId` must belong to the user). Rate limit: `/api/checkout/start` 5 per minute per user (sliding), fail closed (feature 12).

## Tests to write first (red)

- [ ] Unit: `order_totals` (1999 + `VALKEY10` gives 1999/199/0/1800/275; 899 gives shipping 49, total 948, `taxIncluded` 145) and hypothesis properties.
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
- [ ] `test_checkout_rejects_unserviceable_address` (`422 address_not_serviceable`, no gate touched).
- [ ] Contract: `201` body, `200` replay body, every error code in section 4.

## Implementation (green)

- [ ] `features/checkout/service.py` `start()`, `repo.py` start transaction (lines in `product_id` order, retry once on `40P01`), `api.py` route.
- [ ] Compensation in `finally` for both gates; lock release in `finally`.
- [ ] Metrics `checkout_started_total{result}`, `checkout_gate_compensations_total`.

## Acceptance criteria

- [ ] The concurrency tests pass 20 times in a row in CI.
- [ ] The response has `taxIncluded` and no `tax` field.

## Out of scope

- Payment and confirm (issue 03), expiry (issue 04).
