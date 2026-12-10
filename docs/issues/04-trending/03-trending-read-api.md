---
title: "[Trending] GET /api/trending and /api/trending/:categoryId with 1h, 6h and 24h sliding windows"
labels: [backend, feature:trending, valkey, search, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["04-trending/02-trending-consumer-buckets", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context"]
estimate: 5
start: 2027-05-10
due: 2027-05-14
---
## Context

`04-trending.md` sections 3 to 5. `window_keys()` picks the buckets and weights (oldest bucket weighted by the part still inside the window). `platform/scripts/zunion_top.lua` (read-only) returns the top `3 * limit`; the API filters through `FT.SEARCH idx:products "*" INKEYS ...` (active only) and `MGET stock:product:<uuid> ...` (in stock). The `price` object from the read model is in catalog currency minor units; the API converts it to the viewer's currency with `catalog.viewer_price (feature 02)` (17-global-commerce/02-money-and-fx) and localizes names (`catalog.cards`, feature 02), then caches the JSON in `valkey-cache` for 10 s under `cache:v1:trending:<sha256(query + currency + locale + country)>`.

## Tests to write first (red)

- [ ] Unit: `window_keys("global", "1h", 1796079302)`: 13 keys, first `trending:global:m5:1796079300`, last weight `0.9933`; `24h`: 25 keys, last weight `0.0828`; `6h`: 7 keys. Hypothesis: all weights 1 except the last, in `(0, 1]`.
- [ ] `test_zunion_top_returns_highest_first_and_honours_n`.
- [ ] `test_zunion_top_skips_members_of_exclusion_sets` (used by feature 13).
- [ ] `test_windows_differ`: a 3-hour-old purchase is in 6 h and 24 h only.
- [ ] `test_old_bucket_slides_out` with a fixed clock.
- [ ] `test_archived_and_out_of_stock_are_hidden`, and `limit` is still filled from the over-fetch.
- [ ] `test_prices_are_returned_in_viewer_currency`: with the 2026-12-02 rates of `reference-data.sql`, INR `89900` (compare-at `119900`) renders as USD `967` (`1289`), JPY `1560` (`2081`), EUR `891`, INR unchanged; `X-Currency: JPY` beats the user's currency (precedence of ADR 0016 section 2); an enabled-currency check gives `400 invalid_currency` for `X-Currency: XXX`.
- [ ] `test_cache_key_includes_currency_locale_country`: a USD response is not served to a JPY request; the response has `Content-Language` and `Vary: Accept-Language, X-Currency`.
- [ ] `test_trending_is_global_and_category_only`: `?country=DE` is ignored (country trending is backlog).
- [ ] `test_category_trending_uses_cat_scope` and `404 category_not_found` for an unknown category.
- [ ] `test_invalid_window_and_limit` (`400 invalid_window`, `400 invalid_limit`).
- [ ] `test_trending_is_cached_for_10_seconds`; `test_cache_down_still_answers`.
- [ ] `test_event_visible_within_one_second_without_cache`.
- [ ] Contract: response matches `TrendingResponse` (`scope window generatedAt currency items[rank productId score product]`, `product.price` is `{amount, currency, compareAt}`).

## Implementation (green)

- [ ] `platform/scripts/zunion_top.lua` and its `Script` wrapper.
- [ ] `features/trending/keys.py` (`window_keys`), `service.py` (`top(scope, window, limit)`), `api.py`.
- [ ] Re-sort the `INKEYS` rows by trending score (INKEYS does not keep the input order).

## Acceptance criteria

- [ ] p99 of `GET /api/trending?window=24h` on a cache miss under 20 ms with 10,000 products in the buckets.

## Out of scope

- Personal trending (`/api/recommendations/trending-for-you`, feature 13).
- Trending per shopper country (`trending:country:<CC>:...`): backlog, see `04-trending.md` section 11.
- Conversion code and `fx:rates` (17-global-commerce/02-money-and-fx).
