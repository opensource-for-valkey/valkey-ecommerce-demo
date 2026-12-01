---
title: "[Recs] Personalized feed: product-only blend, purchased exclusion, Bloom-filter diversity, 60 s cache"
labels: [backend, feature:recommendations, valkey, search, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/03-recently-viewed-and-trending-for-you"]
---
## Context

`13-recommendations.md` sections 3 and 5. Affinity picks the viewer's top 3 categories; their 24 h `trending:cat:<categoryId>:h:*` buckets (weight 3), `copurchase:` of the last 3 viewed products (weight 2) and global 24 h trending (weight 1) go through `zunion_top.lua` with `user_purchased:<userId>` as the exclusion set. Affinity sets are never unioned (conventions section 7, item 4). Then `FT.SEARCH <settings.search_index> "*" INKEYS ... RETURN 14 name $.price AS price categoryId $.slug AS slug $.images AS images $.ratings AS ratings` (non-indexed card fields by JSON path) and `stock:` filter, `BF.MEXISTS` on `recs_seen:<viewerId>:<YYYYMMDD>` (unseen first), 16 familiar + 4 discovery, `BF.INSERT ... CAPACITY 1000 ERROR 0.01` + `EXPIRE 172800 NX`, cache `recs:feed:<viewerId>` `EX 60`. The FalkorDB "people like you" source is added in issue 05 behind a feature flag in settings.

## Tests to write first (red)

- [ ] Unit: key and weight list (104 keys for 3 categories, weights times 3 for category buckets).
- [ ] Unit: `pick()` ordering and 16 + 4 split with fill.
- [ ] `test_feed_never_contains_category_ids`.
- [ ] `test_feed_prefers_top_affinity_categories`.
- [ ] `test_purchased_items_are_excluded`.
- [ ] `test_recent_products_are_not_in_the_feed`.
- [ ] `test_archived_and_out_of_stock_are_filtered`; every item has `slug`, the `price` object, `image` and `categoryId`.
- [ ] `test_second_feed_prefers_unseen_items` and `test_feed_has_discovery_items`.
- [ ] `test_new_view_changes_next_feed_within_one_second`.
- [ ] `test_guest_feed_uses_session_history`; `test_two_users_get_different_feeds`.
- [ ] `test_cold_start_uses_popular_products` (`FT.SEARCH idx:products "*" SORTBY rating DESC`).
- [ ] `test_valkey_cache_down_still_answers`; `test_valkey_state_down_returns_degraded_empty_list`.
- [ ] Contract: `GET /api/recommendations/personalized`.

## Implementation (green)

- [ ] `features/recs/feed.py` (`feed_candidates`, `render_filter`, `pick`) as in the design; weights in settings.
- [ ] Metrics `recs_feed_build_seconds`, `recs_feed_items_total{source}`, `recs_seen_demoted_total`.

## Acceptance criteria

- [ ] p99 feed build under 30 ms on a cache miss with 10,000 products in trending buckets.

## Out of scope

- Graph source (issue 05).
