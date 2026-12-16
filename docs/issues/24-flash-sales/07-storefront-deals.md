---
title: "[Deals] Storefront: flash-sale and deal sections, product badge and countdown from /api/deals with server time"
labels: [frontend, feature:flash-sales, tdd]
milestone: "M6 Complete shop"
depends_on: ["24-flash-sales/02-deals-read-api", "19-storefront-api/02-catalog-and-search", "19-storefront-api/03-cart-and-coupons"]
estimate: 3
start: 2027-09-28
due: 2027-09-30
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) section 4. Today `helper/Countdown.js` counts to a fixed `2025-12-31` (already past, so every countdown shows zeros) and the deal sections pick discounted catalog products (`useBannerProducts(..., { deals: true })`). Add a `deals` adapter (19's pattern): the API adapter calls `/api/deals`; the mock adapter builds rolling deals from products with `compareAt`.

## Tests to write first (red)

- [ ] `adapters/deals.contract.test.js` (mock and API): `list({state})`, `get(id)` return the same shape.
- [ ] `Countdown.test.js`: the countdown uses `serverTime - Date.now()` as an offset; ended deals show "Ended" and stop the timer.
- [ ] `FlashSalesOne.test.jsx`, `DealsOne.test.jsx`, `HotDealsOne.test.jsx`, `DealsSection.test.jsx`: render deal price, list price, effective percent, remaining bar; ended deals disappear on the next poll (10 s).
- [ ] `ProductDetailsView.test.jsx`: live deal badge, countdown, "Only N left", "Limit N per customer"; upcoming deal shows "Starts in".
- [ ] `CartSection.test.jsx`: `409 deal_sold_out` from checkout shows "This deal sold out" and the refreshed normal price.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/deals.js`, `helper/Countdown.js` (`useCountdown(endsAt, serverOffset)`); `FlashSalesOne`, `DealsOne`, `HotDealsOne`, `DealsSection`, `DaySaleOne`, `BigDealOne`, `ProductDetailsView`; "View All Deals" links to `/shop?deals=live`.

## Acceptance criteria

- [ ] In API mode, the home page countdowns match the deal windows set in the staff console.

## Out of scope

SSE push of remaining units (feature 24 section 11).
