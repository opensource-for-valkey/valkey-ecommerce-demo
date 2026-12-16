---
title: "[Wishlist] Alert subscriptions on wishlist items: back in stock and price below a target in the viewer's currency"
labels: [backend, feature:wishlist-alerts, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["23-wishlist-alerts/01-wishlist-api-and-guest-merge", "10-checkout/01-stock-gate-and-reconciler", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context"]
estimate: 3
start: 2027-07-20
due: 2027-07-22
---
## Context

[Feature 23](../../design/features/23-wishlist-alerts.md) sections 3 and 4. `alert_set.lua` writes `alerts:stock:<p>` / `alerts:price:<p>` and the user side `alerts:user:<u>` together; the price alert stores the target `{amount, currency}`, `refBase`, `refOverride`, `seenAmount` and `baseCurrency` for the fair comparison of issue 04.

## Tests to write first (red)

- [ ] Integration (wrappers) replies of `SADD`, `SREM`, `SSCAN`, `HSET`, `HDEL`, `HGET`, `HSCAN`, `HGETALL`.
- [ ] Integration `alert_set.lua` writes both sides; switching an alert off removes both; `wishlist_remove.lua` removes the item and both alert sides.
- [ ] Contract `PUT /api/wishlist/:id/alerts`: `401` for guests; `404 not_in_wishlist`; `409 product_in_stock` when `stock:<p>` is above 0; `422 target_not_below_price` with `details.current` as `{amount, currency}` quoted by `viewer_price`; `422 currency_not_offered`; `409 alerts_limit` at 51; `200` item with `alerts`.
- [ ] Contract `GET /api/alerts` lists both kinds with targets.
- [ ] Integration `test_alert_reference_is_the_sellers_price_not_the_quote`: a JPY target on an INR product stores `refBase` in INR minor units and `seenAmount` in JPY.

## Implementation (green)

- [ ] `features/wishlist/alerts.py`, `platform/scripts/alert_set.lua`.

## Acceptance criteria

- [ ] A signed-in shopper can turn each alert on and off per wishlist item; the stored target is in the currency they typed it in.

## Out of scope

Firing alerts (issues 03 and 04).
