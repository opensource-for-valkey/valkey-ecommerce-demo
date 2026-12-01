---
title: "[Cart] Real-time cart pricing: read-model prices, 15-minute price locks, GST included"
labels: [backend, feature:cart-coupons, tdd, valkey]
milestone: "M2 Catalog and cart"
depends_on: ["03-cart-coupons/01-cart-items", "00-platform/06-projector"]
---
## Context

Feature doc `03-cart-coupons.md` section 3 (Pricing). The shopper pays `min(locked, current)` while `price_lock:product:<uuid>` lives (`HSETEX ... FNX EX 900`). Money rules: conventions section 5. `GET /api/cart` is two round trips: `HGETALL`, then one read-only batch (`HEXPIRETIME`, `JSON.GET` per line).

## Tests to write first (red)

- [ ] Unit `features/cart/pricing.py`: `unit_price` lower of lock and current; `tax_included(89597) == 13667`; worked example in the doc (subtotal 90597, discount 1000, total 89597).
- [ ] Unit (hypothesis): `0 <= discount <= eligible_subtotal <= subtotal` for random carts and coupons.
- [ ] Integration `test_price_lock_expires_after_15_minutes`: `HPEXPIRE` the lock to 500 ms; next add locks the current price.
- [ ] Integration `test_cart_reprices_after_product_update`.
- [ ] Integration `test_unavailable_product_is_excluded_from_totals` (`available: false`).
- [ ] Contract: cart response matches the `CartOut` model in the doc, including `priceLockedUntil` from `HEXPIRETIME`.

## Implementation (green)

- [ ] `features/cart/pricing.py` (pure functions, used by checkout too).
- [ ] `features/cart/service.read_cart(owner)` with the batch read.

## Acceptance criteria

- [ ] No price in any request body is read; prices come from `product:<uuid>` only.

## Out of scope

Shipping (features 10, 11).
