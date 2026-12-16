---
title: "[Recs] Personalized feed: product-only blend, purchased exclusion, Bloom-filter diversity, 60 s cache"
labels: [backend, feature:recommendations, valkey, search, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/03-recently-viewed-and-trending-for-you", "07-vector-search/03-similar-products", "17-global-commerce/02-money-and-fx", "17-global-commerce/07-consent"]
estimate: 5
start: 2027-05-31
due: 2027-06-04
---
## Context

`13-recommendations.md` sections 3 and 5. Affinity picks the viewer's top 3 categories; their 24 h `trending:cat:<categoryId>:h:*` buckets (weight 3), `copurchase:` of the last 3 viewed products (weight 2) and global 24 h trending (weight 1) go through `zunion_top.lua` with `user_purchased:<userId>` as the exclusion set. Affinity sets are never unioned (conventions section 7, item 4). Then `FT.SEARCH <settings.search_index> "*" INKEYS ... RETURN 14 name $.price AS price categoryId $.slug AS slug $.images AS images $.ratings AS ratings` (non-indexed card fields by JSON path) and `stock:` filter, `BF.MEXISTS` on `recs_seen:<viewerId>:<YYYYMMDD>` (unseen first), 16 familiar + 4 discovery, `BF.INSERT ... CAPACITY 1000 ERROR 0.01` + `EXPIRE 172800 NX`, cache `recs:feed:<viewerId>` `EX 60` (cards in catalog currency; prices are converted to the viewer's currency and names localized after the cache read). **Consent check first:** `consent.allows("personalization")` (17-global-commerce/07-consent) chooses between this feed and the non-personalized feed, which uses only `zunion_top.lua` over `trending:cat:<categoryId>` (weight 3, when `categoryId` or the product's category is given), `copurchase:<productId>` (weight 2, when `productId` is given) and global 24 h trending (weight 1), keeps 40 cards in the shared `cache:v1:recs-np:<sha256(productId + categoryId)>` (60 s), fills with feature 07 `similar()` and then the cold-start query, and reads or writes no key about the viewer. Signed-in users get `user_purchased` applied after the cache read in both feeds. The FalkorDB "people like you" source is added in issue 05 behind a feature flag in settings.

## Tests to write first (red)

- [ ] Unit: key and weight list (104 keys for 3 categories, weights times 3 for category buckets).
- [ ] Unit: `pick()` ordering and 16 + 4 split with fill.
- [ ] `test_feed_never_contains_category_ids`.
- [ ] `test_feed_prefers_top_affinity_categories`.
- [ ] `test_purchased_items_are_excluded` (also without consent, for a signed-in user).
- [ ] `test_guest_without_consent_gets_non_personalized_feed`: `personalized: false`, items from trending, identical for two visitors, `DBSIZE` and `KEYS` unchanged by the request (no `recs_seen`, no `recs:feed:<viewerId>`).
- [ ] `test_no_personal_keys_without_consent`: a session of views, cart adds and feed requests without the cookie leaves no `user_history`, `user_affinity`, `session_history` or `recs_seen` key.
- [ ] `test_non_personalized_feed_uses_page_context`: with the seed of the design (P1 to P10 trending, `copurchase:P3 = {P7: 4, P8: 2}`) `productId=P3&categoryId=A` returns P1, P2, P3, P4, P5, P7 with scores 230, 210, 190, 170, 150, 73; without context P1, P2, P3, P4 (95, 90, 85, 80).
- [ ] `test_non_personalized_feed_is_shared_cache`: a USD viewer and a JPY viewer hit one `cache:v1:recs-np:` entry and get their own currency.
- [ ] `test_consent_cookie_malformed_or_old_policy_means_no_consent`.
- [ ] `test_recommendation_prices_are_in_viewer_currency`: INR `89900` (compare-at `119900`) gives USD `967` (`1289`), JPY `1560` (`2081`), EUR `891`.
- [ ] `test_recent_products_are_not_in_the_feed`.
- [ ] `test_archived_and_out_of_stock_are_filtered`; every item has `slug`, the `price` object, `image` and `categoryId`.
- [ ] `test_second_feed_prefers_unseen_items` and `test_feed_has_discovery_items`.
- [ ] `test_new_view_changes_next_feed_within_one_second`.
- [ ] `test_guest_feed_uses_session_history` and `test_two_users_get_different_feeds` (both with consent).
- [ ] `test_cold_start_uses_popular_products` (`FT.SEARCH idx:products "*" SORTBY rating DESC`).
- [ ] `test_valkey_cache_down_still_answers`; `test_valkey_state_down_returns_degraded_empty_list`.
- [ ] Contract: `GET /api/recommendations/personalized`.

## Implementation (green)

- [ ] `features/recs/feed.py` (`feed`, `personalized_feed`, `non_personalized_feed`, `feed_candidates`, `render_filter`, `pick`, `drop_purchased`) as in the design; weights in settings; `localize` calls `catalog.viewer_price (feature 02)` and `catalog.cards`.
- [ ] Query parameters `productId` and `categoryId` (validated, not stored); response fields `personalized` and `currency`.
- [ ] Metrics `recs_feed_total{kind}`, `recs_feed_build_seconds`, `recs_feed_items_total{source}`, `recs_seen_demoted_total`.

## Acceptance criteria

- [ ] p99 feed build under 30 ms on a cache miss with 10,000 products in trending buckets.

## Out of scope

- Graph source (issue 05).
- The consent cookie and its parsing (17-global-commerce/07-consent).
- Per-country trending as a feed input (feature 04 backlog).
