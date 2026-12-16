---
title: "[Deals] GET /api/deals and /api/deals/:id in the viewer's currency, live remaining units, deal on the product page"
labels: [backend, feature:flash-sales, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["24-flash-sales/01-deal-schema-and-projection", "02-catalog/02-catalog-read-api", "17-global-commerce/02-money-and-fx"]
estimate: 3
start: 2027-07-22
due: 2027-07-26
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) sections 3.3 and 4. Lists come from `ZRANGEBYSCORE deals:by_end (<nowMs> +inf LIMIT 0 200` and `JSON.MGET`; the summary is cached 10 s in `valkey-cache` without `remaining`, which is overlaid with one `MGET deal_left:*` on `valkey-state`. Every response has `serverTime`.

## Tests to write first (red)

- [ ] Unit `test_deal_price_explicit_currency_and_percent` (asserts of section 3.3), `test_is_live_half_open_window`, `test_effective_percent_off`.
- [ ] Contract `GET /api/deals`: `state=live|upcoming|all`, sorted by `endsAt`, `categoryId` filter, `limit` bounds, `serverTime` present.
- [ ] Contract `test_deal_without_price_in_viewer_currency_is_omitted`: explicit-only `EUR` deal not listed for an `INR` viewer.
- [ ] Integration `test_remaining_is_live_after_cached_list`: list cached, `deal_left` changed, next response shows the new `remaining` without a cache miss.
- [ ] Integration `test_missing_gate_shows_quantity_minus_claimed`.
- [ ] Contract `GET /api/products/:id` has `deal` for a live deal, the next upcoming one before the start, `null` after the end or when cancelled.
- [ ] Contract `GET /api/deals/:id` `404 deal_not_found` for a cancelled deal; `400 invalid_id` for a wrong domain.

## Implementation (green)

- [ ] `features/deals/pricing.py`, `features/deals/api.py` (blueprint), product overlay hook in feature 02's presenter; `deal` added to `ids.py` domains.

## Acceptance criteria

- [ ] The home page can show live deals with a correct price, countdown base and remaining units in each launch currency.

## Out of scope

Cart and checkout pricing (03, 04).
