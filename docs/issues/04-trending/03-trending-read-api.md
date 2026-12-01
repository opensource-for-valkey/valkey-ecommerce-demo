---
title: "[Trending] GET /api/trending and /api/trending/:categoryId with 1h, 6h and 24h sliding windows"
labels: [backend, feature:trending, valkey, search, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["04-trending/02-trending-consumer-buckets"]
---
## Context

`04-trending.md` sections 3 to 5. `window_keys()` picks the buckets and weights (oldest bucket weighted by the part still inside the window). `platform/scripts/zunion_top.lua` (read-only) returns the top `3 * limit`; the API filters through `FT.SEARCH idx:products "*" INKEYS ...` (active only) and `MGET stock:product:<uuid> ...` (in stock), then caches the JSON in `valkey-cache` for 10 s.

## Tests to write first (red)

- [ ] Unit: `window_keys("global", "1h", 1796079302)`: 13 keys, first `trending:global:m5:1796079300`, last weight `0.9933`; `24h`: 25 keys, last weight `0.0828`; `6h`: 7 keys. Hypothesis: all weights 1 except the last, in `(0, 1]`.
- [ ] `test_zunion_top_returns_highest_first_and_honours_n`.
- [ ] `test_zunion_top_skips_members_of_exclusion_sets` (used by feature 13).
- [ ] `test_windows_differ`: a 3-hour-old purchase is in 6 h and 24 h only.
- [ ] `test_old_bucket_slides_out` with a fixed clock.
- [ ] `test_archived_and_out_of_stock_are_hidden`, and `limit` is still filled from the over-fetch.
- [ ] `test_category_trending_uses_cat_scope` and `404 category_not_found` for an unknown category.
- [ ] `test_invalid_window_and_limit` (`400 invalid_window`, `400 invalid_limit`).
- [ ] `test_trending_is_cached_for_10_seconds`; `test_cache_down_still_answers`.
- [ ] `test_event_visible_within_one_second_without_cache`.
- [ ] Contract: response matches `TrendingResponse` (`scope window generatedAt items[rank productId score product]`).

## Implementation (green)

- [ ] `platform/scripts/zunion_top.lua` and its `Script` wrapper.
- [ ] `features/trending/keys.py` (`window_keys`), `service.py` (`top(scope, window, limit)`), `api.py`.
- [ ] Re-sort the `INKEYS` rows by trending score (INKEYS does not keep the input order).

## Acceptance criteria

- [ ] p99 of `GET /api/trending?window=24h` on a cache miss under 20 ms with 10,000 products in the buckets.

## Out of scope

- Personal trending (`/api/recommendations/trending-for-you`, feature 13).
