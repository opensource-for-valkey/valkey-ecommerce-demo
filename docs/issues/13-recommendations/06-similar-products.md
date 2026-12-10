---
title: "[Recs] GET /api/recommendations/similar/:productId: co-purchase, then graph, then feature 07 similar()"
labels: [backend, feature:recommendations, valkey, search, falkordb, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/05-falkordb-graph", "07-vector-search/03-similar-products", "17-global-commerce/02-money-and-fx"]
estimate: 3
start: 2027-07-01
due: 2027-07-05
---
## Context

`13-recommendations.md` section 3. Sources in order until 10 items: `ZRANGE copurchase:<productId> 0 19 REV WITHSCORES`, FalkorDB `ALSO_BOUGHT`, then "more like this" from feature 07: `similar(product_id, limit=10)` in `features/search/similar.py` (same-category KNN with `limit + 1`, the product dropped by key, cut-off 0.5; `[]` without an embedding). No own vector query: `VECTOR_RANGE 0.2` returns only the product itself on this catalog (`07-vector-search.md` section 3.4). Cached 300 s per product in `cache:v1:recs-similar:<sha256(productId)>` as catalog-currency cards (the hash leaves out currency and locale on purpose), then purchased products removed per user with `ZMSCORE` and prices converted to the viewer's currency. The endpoint is the same with or without consent: it depends on the product, and the graph source is the aggregate `ALSO_BOUGHT`.

## Tests to write first (red)

- [ ] `test_similar_uses_copurchase_first` (items have `source: copurchase`).
- [ ] `test_similar_falls_back_to_graph_then_vector`: the vector step calls 07's `similar()` (items have `source: similar`).
- [ ] `test_similar_drops_source_product`.
- [ ] `test_similar_without_embedding_skips_vector_step`.
- [ ] `test_similar_excludes_purchased_for_signed_in_user` while the cached product-level list stays shared.
- [ ] `test_similar_unknown_product_is_404`.
- [ ] `test_similar_prices_are_in_viewer_currency`: two viewers with different currencies share one cache entry and get their own currency.
- [ ] `test_similar_is_the_same_without_consent`.
- [ ] Contract: `GET /api/recommendations/similar/:productId`.

## Implementation (green)

- [ ] `features/recs/similar.py`, calling `shop.features.search.similar.similar` for the third source.

## Acceptance criteria

- [ ] p99 under 20 ms on a cache miss with FalkorDB up, under 150 ms with FalkorDB down.

## Out of scope

- Text-query vector search (feature 07).
