---
title: "[Storefront] Returns on the orders page: request form, returns list and status timeline, printable label"
labels: [frontend, feature:returns, tdd]
milestone: "M6 Complete shop"
depends_on: ["26-returns/02-return-requests", "19-storefront-api/04-checkout-orders-profile"]
estimate: 3
start: 2027-09-30
due: 2027-10-04
---
## Context

[Feature 26](../../design/features/26-returns.md) section 4 and the adapter pattern of [feature 19](../../design/features/19-storefront-api.md).

- A delivered order on `OrdersPage` shows "Return items" until `returnableUntil`.
- The form lists lines with a quantity picker up to `returnableQuantity`, a reason select and an optional comment. It sends `Idempotency-Key` (one UUID per form open).
- `/account/returns` lists returns, and `/account/returns/:id` shows the timeline and the refund.
- `/account/returns/:id/label` is a print-styled page with the RMA code and the warehouse.

## Tests to write first (red)

- [ ] `adapters/returns.contract.test.js` (mock and API): `returnable`, `create`, `list`, `get`, `cancel`, `label`; `return_window_closed`, `quantity_exceeds_returnable` and `product_not_returnable` map to the same codes in both modes.
- [ ] `ReturnRequestForm.test.jsx`:
  - the quantity picker caps at `returnableQuantity`;
  - non-returnable lines are disabled with a reason;
  - a double submit sends one request (same key);
  - server errors are shown per line.
- [ ] `ReturnsList.test.jsx`: status badges for every status; the cancel button only in `requested` and `approved`.
- [ ] `ReturnLabel.test.jsx`: shows the code, warehouse and items; `@media print` hides the header and footer.
- [ ] `OrdersPage.test.jsx`: no "Return items" after `returnableUntil` or for an order that isn't delivered; shows the window from `ref:countries` via `/api/config`.
- [ ] Mock adapter: returns stored in `localStorage` under `valkey-shop:returns:v1`, with a fake approval after 10 s so the static demo shows the whole flow.

## Implementation (green)

- [ ] Components, routes in `App.jsx`, `src/api/adapters/{mock,api}/returns.js`, `en` and `es` strings, money through `formatMoney`.

## Acceptance criteria

- [ ] The Playwright test from feature 26 section 9 step 11 passes in CI (shopper half).

## Out of scope

Staff screens (26/07), exchanges.
