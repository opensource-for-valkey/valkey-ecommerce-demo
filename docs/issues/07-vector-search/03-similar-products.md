---
title: "[Vector] similar() service and GET /api/products/:id/similar: same-category KNN, self removed, distance cut-off"
labels: [backend, feature:vector-search, api, tdd]
milestone: "M3 Search and discovery"
depends_on: ["07-vector-search/01-embedding-pipeline", "06-full-text-search/01-index-and-settings"]
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) section 3.4. `features/search/similar.py: similar(product_id, limit, same_category=True) -> [(key, distance)]` is the service that the endpoint, 13's similar-items fallback and 14's `find_similar` tool call. `JSON.GET product:<uuid> $.embedding $.ancestorIds $.status` (the embedding comes back as an array inside an array), then `FT.SEARCH idx:products "(@ancestorIds:{<top>})=>[KNN <limit+1> @embedding $v AS dist]" ... SORTBY dist DIALECT 2`; drop the product itself by key and rows with `dist > 0.5`. HACKATHON's `VECTOR_RANGE 0.2` returns only the product itself on this catalog.

## Tests to write first (red)

- [ ] Integration `test_similar_excludes_self_and_respects_cutoff`.
- [ ] Integration `test_similar_for_seed_products`: top 3 for the Ravenna Home floor lamp are lamps; top 3 for "365 Everyday Value, House Blend Coffee Capsules" are coffee.
- [ ] Integration `test_similar_without_embedding_returns_empty_list`.
- [ ] Integration `test_same_category_false_searches_whole_catalog`.
- [ ] Contract: `404` for archived and unknown products, `400` for a wrong-domain ID, `limit` 1 to 20.

## Implementation (green)

- [ ] `features/search/similar.py` (`similar`, as in the design); route in `features/search/api.py`.
- [ ] Metric `similar_results_count`.

## Acceptance criteria

- [ ] The similar products endpoint returns related items for the seed fixtures above.

## Out of scope

Co-purchase and graph recommendations (13).
