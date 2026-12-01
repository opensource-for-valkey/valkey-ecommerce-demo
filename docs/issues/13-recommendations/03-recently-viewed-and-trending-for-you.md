---
title: "[Recs] GET recently-viewed and trending-for-you, POST /api/recommendations/events"
labels: [backend, feature:recommendations, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/02-copurchase-and-purchased", "04-trending/03-trending-read-api"]
---
## Context

`13-recommendations.md` section 4. Recently viewed reads `LRANGE` of the viewer's history and drops archived products (out-of-stock ones stay, marked). Trending for you takes the top 3 affinity categories (guests: the most frequent categories of the session history), calls feature 04 `top()` per category, merges round-robin and removes purchased products (`ZMSCORE user_purchased:<userId> ...`). `POST /api/recommendations/events` reuses `interactions.record()` from feature 04 for `type view`; `type add_to_cart` is an accepted no-op (`202`, nothing appended), because the cart service emits add-to-cart events.

## Tests to write first (red)

- [ ] `test_recently_viewed_newest_first_drops_archived_keeps_out_of_stock`.
- [ ] `test_guest_recently_viewed_uses_session_history`.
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
