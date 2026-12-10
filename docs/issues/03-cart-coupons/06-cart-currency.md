---
title: "[Cart] Cart currency: quote prices in the viewer's currency and re-quote the cart when it changes"
labels: [backend, feature:cart-coupons, tdd, valkey]
milestone: "M2 Catalog and cart"
depends_on: ["03-cart-coupons/01-cart-items", "02-catalog/01-product-read-model", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context"]
estimate: 4
start: 2027-03-03
due: 2027-03-08
---
## Context

Feature doc `docs/design/features/03-cart-coupons.md` sections 1, 3 and 6, ADR 0016 sections 1 to 3. A cart has one currency (hash field `currency`, set by the first item, written by `cart_upsert.lua`). The unit price a line is quoted at is feature 02's `viewer_price()`: the explicit price in that currency (`$.priceOverrides` of the product read model, from `product_prices`) or the base price converted with `fx:rates` (`shop/money.py`, 17/02: `Decimal`, round half up). `cart_currency_for()` falls back to the catalog currency when the viewer's currency has no rate. The price lock stores that amount, so a lock is only meaningful in the currency it was written in. When the viewer's currency (`platform/viewer.py`, 17/03) differs from the cart's, `cart_requote.lua` stores the new currency and deletes every price lock. This is its own issue because it spans the script, the quote function, the service flow around every cart request and the failure modes; issues 01 and 02 depend on its outputs.

Conversion is lossy and one way (INR 899.00 to EUR and back is INR 899.46): the cart never converts amounts back, it re-quotes from the base price or the explicit price.

## Tests to write first (red)

- [ ] Unit `quote()` and `cart_currency_for()`: the catalog currency is returned unchanged; an explicit price for the currency beats conversion (`$.priceOverrides` `{"EUR": {"amount": 399, "compareAt": null}}`); `cart_currency_for("KWD", "INR", rates)` is `INR` while KWD has no rate, and `cart_currency_for("USD", "INR", {})` is `INR` when `fx:rates` is lost; INR `89900` → USD `967` and JPY `1560` with the 2026-12-02 rates of `reference-data.sql`; INR `8999900` → `96784` USD cents, `156169` JPY, `89153` EUR cents, `74340` GBP pence; a product with `priceOverrides` `{}` has no overrides.
- [ ] Integration `cart_requote.lua`: a cart `{product:p1: 3, price_lock:product:p1: 8999900, currency: INR}` re-quoted to `USD` → `[1, 1]` and the hash is `{product:p1: 3, currency: USD}`; again → `[0, 0]`; a missing cart → `[-1, 0]` and no key created; the cart TTL (set to 1000 s) is unchanged; the coupon field is kept.
- [ ] Integration `test_cart_currency_is_set_by_first_item`: a USD viewer adds a product to an empty cart; `HGET cart:... currency` is `USD` and the lock is the converted amount.
- [ ] Integration `test_currency_change_requotes_and_drops_locks`: add in `INR`, read with `X-Currency: EUR` → `requoted: true`, `locksDropped: 1`, the lock field is gone (`HEXPIRETIME` → `-2`), quantities and coupon unchanged, TTL not extended by the read; a second read → `requoted: false`; back to `INR` re-quotes from the base price (the EUR amounts are not converted back).
- [ ] Integration `test_write_with_new_currency_requotes_before_adding`: a `POST /api/cart/items` with another viewer currency re-quotes first, then the new line's lock is in the new currency.
- [ ] Concurrency `test_two_tabs_with_different_currencies`: 20 adds with `X-Currency: USD` race 20 adds with `EUR` on one cart; the cart ends in one currency, every lock is in it, and no request fails with `500` (a `-4` is re-quoted and retried once; a second `-4` is `409 cart_currency_changed`).
- [ ] Integration `test_missing_fx_rates_quotes_in_catalog_currency`: `DEL fx:rates`; a `USD` cart is re-quoted in `INR` (`requoted: true`, locks dropped), no `500`; after `fx:rates` is restored the next request moves it back to `USD`.
- [ ] Integration `test_quote_uses_override_before_conversion` end to end: with `$.priceOverrides` `{"EUR": {"amount": 89900, "compareAt": null}}` a EUR viewer sees `89900`.

## Implementation (green)

- [ ] `platform/scripts/cart_requote.lua` (script in the feature doc); typed wrapper in `features/cart/keys.py`.
- [ ] `features/cart/pricing.py: cart_currency_for(viewer, catalog, per_pivot)`, `quote(price, overrides, currency, per_pivot, exp)` over 02's `viewer_price`; rates and exponents from 17/02's process cache of `fx:rates` and `ref:currencies`.
- [ ] `features/cart/service.py`: at the start of every cart request compare `HGET currency` with `viewer.currency`, call `cart_requote.lua` on a difference, expose `requoted` and `locksDropped` in the result; retry `cart_upsert.lua` once on `-4`.
- [ ] Metric `cart_requotes_total{from, to}`; log `cart.requoted` (`from`, `to`, `locksDropped`).

## Acceptance criteria

- [ ] A cart never holds a line or a price lock in two currencies.
- [ ] A shopper who changes currency sees every price in the new currency on the next cart response, with locks dropped and the coupon kept.
- [ ] A line total is the unit price × quantity in the cart currency; no total is ever converted.

## Out of scope

Choosing the viewer's currency (17-global-commerce/03), the FX feed (17-global-commerce/02), totals and the cart response shape (issue 02), coupon currency rules (issue 05), tax and shipping (17-global-commerce/04).
