---
title: "[Storefront] Cart and coupons on /api/cart with server totals, tax and shipping"
labels: [frontend, feature:storefront, tdd]
milestone: "M3 Search and discovery"
depends_on: ["19-storefront-api/01-api-client-and-auth", "03-cart-coupons/01-cart-items", "03-cart-coupons/05-apply-coupon", "03-cart-coupons/04-guest-cart-merge", "17-global-commerce/04-tax-and-shipping", "17-global-commerce/09-frontend-global"]
estimate: 2
start: 2027-04-07
due: 2027-04-08
---
## Context

[Feature 19](../../design/features/19-storefront-api.md). `helper/shop.js` keeps the cart in `localStorage` and computes totals with constants (`GST_RATE 0.18`, `DELIVERY_FEE 49`, `FREE_DELIVERY_FROM 999`). In API mode the server returns lines, discount, tax, shipping and total in the viewer's currency.

## Tests to write first (red)

- [ ] `adapters/cart.contract.test.js` (mock and API): `get`, `addItem`, `setQuantity`, `removeItem`, `applyCoupon`, `removeCoupon`; out-of-stock and invalid coupon map to the same error codes.
- [ ] `CartSection.test.jsx`: totals are rendered from the response only (no client-side tax or delivery math in API mode); a quantity above stock shows the server's message.
- [ ] `test_guest_cart_merges_on_sign_in`: items added as a guest are in the cart after signing in.
- [ ] `test_header_badge_counts_server_cart`.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/cart.js`; `ShopProvider` delegates to the adapter; constants move into the mock adapter.

## Acceptance criteria

- [ ] Adding the same product in two tabs gives one line with quantity 2 after refresh.

## Out of scope

Server wishlist: feature 23 (`23-wishlist-alerts/06-wishlist-page-on-the-api`).
