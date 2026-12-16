---
title: "[Cart] Apply and remove coupons with full rule validation and once-per-user check"
labels: [backend, feature:cart-coupons, tdd, valkey, database]
milestone: "M2 Catalog and cart"
depends_on: ["03-cart-coupons/02-pricing-and-price-locks", "03-cart-coupons/03-coupon-projection", "03-cart-coupons/06-cart-currency"]
estimate: 4
start: 2027-03-10
due: 2027-03-15
---
## Context

Feature doc `03-cart-coupons.md` sections 3 and 4. Apply checks only; checkout (10-checkout) increments `coupon_uses:<CODE>` (owned and seeded by this feature, issue 03) with `INCREX ... UBOUND` and inserts `coupon_redemptions` (PK `(coupon_id, user_id)`). `coupon_already_used` and `coupon_exhausted` are `409`, as at checkout; the other reasons are `422`. A coupon has a currency (`coupons.currency`): its fixed value, minimum order and maximum discount are minor units of it, and a cart in another currency can't use it (`422 coupon_currency_mismatch`).

## Tests to write first (red)

- [ ] Unit `coupon_problem`: one test per reason in order (`coupon_inactive`, `coupon_not_started`, `coupon_expired`, `coupon_currency_mismatch`, `coupon_exhausted`, `coupon_already_used`, `coupon_not_applicable`, `min_order_not_met`), and `None` when it applies.
- [ ] Contract `test_apply_coupon_requires_login` → `401 authentication_required`.
- [ ] Contract `POST /api/cart/coupon` lower-case input applies; `404 coupon_not_found`; each `422` reason with `details`; `409 coupon_already_used`.
- [ ] Integration (PG) `test_apply_coupon_already_redeemed_is_409`.
- [ ] Contract `test_apply_coupon_rejects_currency_mismatch`: `EURFLAT5` on an `INR` cart → `422 coupon_currency_mismatch` with `details.couponCurrency` `EUR` and `details.cartCurrency` `INR`; the same coupon on a `EUR` cart with a `2000` minimum applies.
- [ ] Contract `test_coupon_stays_invalid_after_currency_change`: `VALKEY10` applied in `INR`, cart re-quoted to `USD` → `valid: false`, discount 0; back to `INR` → valid again (no re-apply needed).
- [ ] Integration `test_apply_coupon_exhausted_is_409` with `coupon_uses:<CODE>` at the limit, and with the counter missing but `usedCount` at the limit.
- [ ] Integration `test_apply_does_not_increment_coupon_uses`.
- [ ] Contract `test_invalid_stored_coupon_shows_reason_and_zero_discount`.
- [ ] Contract `DELETE /api/cart/coupon` removes the field.
- [ ] Integration `test_pg_down_cart_read_marks_coupon_unverified`.

## Implementation (green)

- [ ] `features/cart/coupons.py`: load read model, uses, redemption lookup; `apply`, `remove`.
- [ ] Endpoints in `features/cart/api.py`.

## Acceptance criteria

- [ ] Coupons validate every rule before applying; a redeemed coupon can't be applied again.

## Out of scope

Redemption at checkout (feature 10).
