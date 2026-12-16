---
title: "[Recs] GET recently-viewed and trending-for-you, POST /api/recommendations/events"
labels: [backend, feature:recommendations, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/02-copurchase-and-purchased", "04-trending/03-trending-read-api", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/07-consent"]
estimate: 4
start: 2027-05-25
due: 2027-05-28
---
## Context

`13-recommendations.md` section 4. Recently viewed reads `LRANGE` of the viewer's history and drops archived products (out-of-stock ones stay, marked); without `personalization` consent nothing is stored, so it returns `items: []` with `personalized: false`. Trending for you takes the top 3 affinity categories with consent (guests: the most frequent categories of the session history); without consent it uses the optional `?categoryId=` or global trending. Prices are `{amount, currency, compareAt}` in the viewer's currency (`catalog.viewer_price (02)`, 17-global-commerce/02-money-and-fx), names in the viewer's locale. calls feature 04 `top()` per category, merges round-robin and removes purchased products (`ZMSCORE user_purchased:<userId> ...`). `POST /api/recommendations/events` reuses `interactions.record()` from feature 04 for `type view`; `type add_to_cart` is an accepted no-op (`202`, nothing appended), because the cart service emits add-to-cart events.

## Tests to write first (red)

- [ ] `test_recently_viewed_newest_first_drops_archived_keeps_out_of_stock`.
- [ ] `test_guest_recently_viewed_uses_session_history` (with consent).
- [ ] `test_recently_viewed_without_consent_is_empty`: `200 {"personalized": false, "items": []}`, and a view sent without the consent cookie stores nothing.
- [ ] `test_trending_for_you_without_consent_ignores_affinity`: `user_affinity` is not read; `?categoryId=` picks the category.
- [ ] `test_recommendation_prices_are_in_viewer_currency`: INR `89900` returns USD `967` for a USD viewer and JPY `1560` for a JPY viewer.
- [ ] `test_trending_for_you_uses_top_categories` and falls back to global trending with no categories.
- [ ] `test_trending_for_you_excludes_purchased`.
- [ ] `test_recommendations_events_endpoint_appends_once` for `type view` (same stream entry shape as `/api/events/view`); `type: purchase` gives `400 invalid_type`.
- [ ] `test_add_to_cart_type_appends_nothing`: `202 {"accepted": true}`, `XLEN events:interaction` unchanged.
- [ ] Contract: the three endpoints and their errors.

## Implementation (green)

- [ ] `features/recs/api.py`, `features/recs/service.py`.

## Acceptance criteria

- [ ] No endpoint accepts a `userId` parameter.

## Out of scope

- Personalized feed (issue 04).
- Currency conversion code (17-global-commerce/02-money-and-fx).
