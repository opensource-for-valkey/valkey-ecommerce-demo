---
title: "[Deals] Checkout: deal_user and deal_left INCREX gates, PostgreSQL claims, release on cancel and expiry, 200-for-20 race"
labels: [backend, feature:flash-sales, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["24-flash-sales/03-cart-deal-pricing", "10-checkout/02-checkout-start", "10-checkout/04-cancel-and-expiry-sweep"]
estimate: 5
start: 2027-08-19
due: 2027-08-25
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) sections 3, 5.1, 5.2 and 6. Gates in order: `INCREX deal_user:<d>:<u> BYINT q EX <ttl> ENX UBOUND <limit>`, `INCREX deal_left:<d> BYINT -q LBOUND 0` (seed with `SET ... NX EX` and retry once on a missing key), then feature 10's stock gate. In the start transaction: `UPDATE deals ... WHERE live AND claimed + q <= quantity` and the `deal_user_claims` conditional upsert. Order lines store `deal_id` and `list_unit_price_amount`. Release with `deal_release.lua` and `INCREX ... BYINT -q LBOUND 0` from the session that wins the order status change.

## Tests to write first (red)

- [ ] Integration `test_checkout_takes_deal_and_stock_units`: order line at the deal price with `list_unit_price_amount`; `deal_left` and `stock` both down.
- [ ] Integration `test_deal_price_not_given_before_start_or_after_end`.
- [ ] Integration `test_deal_sold_out_is_409_and_compensates_stock`, `test_deal_limit_reached_is_409_with_allowed`.
- [ ] Integration `test_missing_gate_is_seeded_once` (`FLUSHALL` of the gate, then checkout succeeds with the PostgreSQL value).
- [ ] Integration `test_pg_refusal_compensates_all_gates` (gate set too high by hand: PostgreSQL refuses, Valkey gates restored, `deal_claims_total{result="refused_by_pg"}` incremented).
- [ ] Concurrency `test_200_buyers_race_for_20_deal_units` (section 9 item 7).
- [ ] Concurrency `test_buyer_cannot_exceed_per_user_limit_in_parallel` (section 9 item 8).
- [ ] Integration `test_cancel_returns_deal_units`, `test_expired_order_returns_deal_units`, `test_failed_payment_expiry_returns_deal_units`.
- [ ] Integration `test_pending_order_keeps_deal_price_after_deal_ends` (confirm after `endsAt`, before `expiresAt`).
- [ ] Integration `test_release_after_end_does_not_recreate_gate`.

## Implementation (green)

- [ ] `features/deals/gates.py` (take, compensate, release) called from `features/checkout/service.py` start and release paths.
- [ ] `409 deal_sold_out` and `409 deal_limit_reached` in `errors.py`; metrics `deal_gate_total`, `deal_claims_total`.

## Acceptance criteria

- [ ] Never more than `quantity` deal units claimed and never more than `perUserLimit` per buyer, under the race tests.

## Out of scope

Drift repair (05).
