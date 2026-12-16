---
title: "[Storefront] Checkout, order history and profile on /api/checkout, /api/orders and /api/users/me"
labels: [frontend, feature:storefront, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["19-storefront-api/03-cart-and-coupons", "10-checkout/03-payment-and-confirm", "10-checkout/05-order-history-and-read-model", "01-auth/06-addresses", "17-global-commerce/05-payment-provider"]
estimate: 2
start: 2027-05-14
due: 2027-05-17
---
## Context

[Feature 19](../../design/features/19-storefront-api.md). `helper/orders.js` stores orders and profiles per account in `localStorage` and derives order status from the clock. In API mode checkout runs `start → payment → confirm` (feature 10), the address book comes from `/api/users/me/addresses`, and orders from `/api/orders`.

## Tests to write first (red)

- [ ] `adapters/orders.contract.test.js` (mock and API): `startCheckout`, `pay`, `confirm`, `listOrders`, `getOrder`; a price change during checkout surfaces `409 price_changed` with the new total.
- [ ] `Checkout.test.jsx`: address picker from the address book; validation errors from the server are shown per field; a payment redirect URL is followed.
- [ ] `OrderHistory.test.jsx`: status badges come from the server status; "Buy again" adds the items through the cart adapter.
- [ ] `Profile.test.jsx`: edits call `PATCH` on the address and `PUT /api/users/me/preferences`; "Reset demo data" is hidden in API mode and "Export my data" (`POST /api/users/me/export`) is shown.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/orders.js`, `profile.js`; `Checkout`, `OrderHistory`, `Profile` read through the adapters.

## Acceptance criteria

- [ ] A paid order placed in API mode appears in `/orders` with status `confirmed` and the same total as the confirmation page.

## Out of scope

Cancelling from the UI (the API exists; a button is a follow-up).
