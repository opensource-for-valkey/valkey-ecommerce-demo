---
title: "[Storefront] Wishlist page, hearts on product cards and alert controls on /api/wishlist"
labels: [frontend, feature:wishlist-alerts, tdd]
milestone: "M6 Complete shop"
depends_on: ["23-wishlist-alerts/02-alert-subscriptions", "19-storefront-api/01-api-client-and-auth", "19-storefront-api/03-cart-and-coupons"]
estimate: 3
start: 2027-09-27
due: 2027-09-29
---
## Context

[Feature 23](../../design/features/23-wishlist-alerts.md) section 4. `helper/shop.js` keeps the wishlist in `localStorage`; [19-storefront-api/03](../19-storefront-api/03-cart-and-coupons.md) left it there. This issue adds a `wishlist` adapter (mock and API) and moves `WishListSection.jsx` and the card hearts to it.

## Tests to write first (red)

- [ ] `adapters/wishlist.contract.test.js` (mock and API): `list`, `ids`, `add`, `remove`, `setAlerts`; `409 wishlist_full`, `409 product_in_stock`, `422 target_not_below_price` map to the same error codes.
- [ ] `WishListSection.test.jsx`: server list with prices in the viewer's currency, "No longer available" items, move to cart, alert toggles, target input prefilled 10 % below the current price, `422` details shown.
- [ ] `WishlistHeart.test.jsx`: hearts from one `/api/wishlist/ids` call per page load; optimistic toggle rolled back on error.
- [ ] `test_guest_wishlist_survives_sign_in` with the API adapter.
- [ ] Alert notifications (`alert.back_in_stock`, `alert.price_drop`) render in the header notification list with a link to the product.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/wishlist.js`; `ShopProvider` delegates the wishlist to the adapter; `components/WishlistHeart.jsx`, `AlertControls.jsx`.

## Acceptance criteria

- [ ] In API mode the wishlist is the server's; alert controls work on every item; mock mode behaves as today.

## Out of scope

Sharing a wishlist.
