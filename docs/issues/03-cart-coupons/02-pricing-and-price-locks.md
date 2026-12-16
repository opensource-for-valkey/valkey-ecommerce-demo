---
title: "[Cart] Real-time cart pricing in minor units: read-model prices, 15-minute price locks, cart response with {amount, currency}"
labels: [backend, feature:cart-coupons, tdd, valkey]
milestone: "M2 Catalog and cart"
depends_on: ["03-cart-coupons/01-cart-items", "03-cart-coupons/06-cart-currency", "00-platform/06-projector", "17-global-commerce/02-money-and-fx"]
estimate: 3
start: 2027-03-05
due: 2027-03-09
---
## Context

Feature doc `03-cart-coupons.md` section 3 (Pricing). The shopper pays `min(locked, current)` while `price_lock:product:<uuid>` lives (`HSETEX ... FNX EX 900`). Money rules: conventions section 5 and ADR 0016: integer minor units plus an ISO 4217 currency, line total = unit price × quantity, percentage discounts round down. The cart has no tax and no shipping line: both depend on the delivery address and are calculated at checkout (17-global-commerce/04, feature 10); the frontend's `DELIVERY_FEE` 49 and `FREE_DELIVERY_FROM` 999 rules are not part of the cart summary any more (they are the `IN` row of `shipping_rates`). `GET /api/cart` is two round trips: `HGETALL`, then one read-only batch (`HEXPIRETIME`, `JSON.GET` per line).

## Tests to write first (red)

- [ ] Unit `features/cart/pricing.py`: `unit_price` lower of lock and current; worked example in the doc (phone `8999900` + 2 books at `34900` with a lock of `29900`, `VALKEY10`: subtotal `9059700`, discount `100000`, total `8959700`); `test_line_total_is_unit_price_times_quantity` (3 books in USD: `375 × 3 = 1125`, not `1126`).
- [ ] Unit: rounding in other currencies: 10% of `199995` → `19999`; JPY cart 10% of `1565` → `156`; fixed KWD coupon `5000` on 2 × `1500` → `3000`.
- [ ] Unit (hypothesis): `0 <= discount <= eligible_subtotal <= subtotal` for random carts and coupons in currencies with 0, 2 and 3 decimals.
- [ ] Integration `test_price_lock_expires_after_15_minutes`: `HPEXPIRE` the lock to 500 ms; next add locks the current price.
- [ ] Integration `test_cart_reprices_after_product_update`.
- [ ] Integration `test_unavailable_product_is_excluded_from_totals` (`available: false`).
- [ ] Contract: cart response matches the `CartOut` model in the doc, including `priceLockedUntil` from `HEXPIRETIME`; `test_cart_response_uses_money_pairs_and_has_no_tax_or_shipping` (every amount is `{amount, currency}`; no `taxIncluded`, `shipping` or `deliveryFee` field); `test_cart_in_jpy_has_no_decimals`.
- [ ] Contract: the coupon block shows `valid: false`, `reason: coupon_currency_mismatch` and discount 0 for a coupon in another currency; `requoted` and `locksDropped` come from issue 06's service result.

## Implementation (green)

- [ ] `features/cart/pricing.py` (pure functions, used by checkout too): `Line`, `Coupon`, `unit_price`, `eligible_subtotal`, `discount`, `coupon_problem` with the currency check; `quote()` comes from issue 06.
- [ ] `features/cart/service.read_cart(owner)` with the batch read.

## Acceptance criteria

- [ ] No price in any request body is read; prices come from `product:<uuid>` only.

## Out of scope

Shipping and tax (feature 10, 17-global-commerce/04), quoting and re-quoting (issue 06), the storefront formatting of amounts (17-global-commerce/09).
