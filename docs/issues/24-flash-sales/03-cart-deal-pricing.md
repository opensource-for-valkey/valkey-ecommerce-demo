---
title: "[Deals] Deal prices in the cart: live deal on top of the price lock, maxQuantity, coupons skip deal lines"
labels: [backend, feature:flash-sales, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["24-flash-sales/02-deals-read-api", "03-cart-coupons/02-pricing-and-price-locks", "03-cart-coupons/05-apply-coupon"]
estimate: 3
start: 2027-08-03
due: 2027-08-05
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) section 1 rules and section 4. The price lock of feature 03 keeps the normal price; the deal is applied on top while live, so a lock never carries a deal price past the deal's end. Deal lines are excluded from the coupon's eligible subtotal unless `couponsAllowed`.

## Tests to write first (red)

- [ ] Contract `test_cart_line_shows_deal_price_and_max_quantity`: `unitPrice` is the deal price, `deal.maxQuantity` is `perUserLimit` minus the user's claimed units, `deal.remaining` is live.
- [ ] Integration `test_price_lock_keeps_normal_price_during_deal`: the lock field holds the normal price; after the deal ends the line shows the locked normal price.
- [ ] Contract `test_coupon_skips_deal_lines_unless_allowed`: `VALKEY10` discount computed on non-deal lines only; with `couponsAllowed` on all lines.
- [ ] Contract `test_quantity_above_max_quantity_is_flagged`: line `deal.exceedsLimit: true` and checkout would fail (no silent split).
- [ ] Contract (guest) `test_guest_sees_deal_price_and_limit`.

## Implementation (green)

- [ ] `features/cart/pricing.py`: `Line` gains `deal_price` and `deal_id`; `unit_price(line)` = `min(lock or current, deal_price)` while live; coupon eligibility excludes deal lines.
- [ ] Cart response model gains `deal`.

## Acceptance criteria

- [ ] The cart total matches what checkout will charge for a live deal.

## Out of scope

Reservation of deal units (04).
