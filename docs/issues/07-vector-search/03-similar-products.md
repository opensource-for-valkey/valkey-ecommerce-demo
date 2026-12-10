---
title: "[Vector] similar() service and GET /api/products/:id/similar: same-category KNN, self removed, distance cut-off"
labels: [backend, feature:vector-search, api, tdd]
milestone: "M3 Search and discovery"
depends_on: ["07-vector-search/01-embedding-pipeline", "06-full-text-search/01-index-and-settings", "02-catalog/02-catalog-read-api"]
estimate: 2
start: 2027-03-30
due: 2027-03-31
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) section 3.4. `features/search/similar.py: similar(product_id, limit, same_category=True) -> [(key, distance)]` is the service that the endpoint, 13's similar-items fallback and 14's `find_similar` tool call. `JSON.GET product:<uuid> $.embedding $.ancestorIds $.status` (the embedding comes back as an array inside an array), then `FT.SEARCH idx:products "(@ancestorIds:{<top>})=>[KNN <limit+1> @embedding $v AS dist]" ... SORTBY dist DIALECT 2`; drop the product itself by key and rows with `dist > SIMILAR_MAX_DISTANCE` (setting, default 0.45, measured for the multilingual model: at 0.45, 89% of products have a neighbour, the median has 8, 65% share the leaf category). The service returns keys and distances and takes no locale or currency; the endpoint builds the cards with `cards()` (02-catalog/02) in the viewer's language and currency, and sends `Content-Language` and `Vary: Accept-Language, X-Currency`. HACKATHON's `VECTOR_RANGE 0.2` returns only the product itself on this catalog.

## Tests to write first (red)

- [ ] Integration `test_similar_excludes_self_and_respects_cutoff` (no distance above the setting; with `limit` 20 some product returns fewer than 20).
- [ ] Integration `test_similar_cutoff_calibration` on the 17/06 set: at 0.45 the median product has at least 5 neighbours and at least 60% of them share its leaf category.
- [ ] Integration `test_similar_for_seed_products`: top 3 for the Ravenna Home floor lamp are two lamps and a ceiling light fixture (0.263, 0.283, 0.299, all under `/lighting`); top 3 for "365 Everyday Value, House Blend Coffee Capsules" are coffee (0.283, 0.324, 0.350).
- [ ] Integration `test_similar_without_embedding_returns_empty_list` (also for a product whose vector came from another model).
- [ ] Integration `test_same_category_false_searches_whole_catalog`.
- [ ] Contract: `404` for archived and unknown products, `400` for a wrong-domain ID, `limit` 1 to 20, cards in the viewer's currency and language.

## Implementation (green)

- [ ] `features/search/similar.py` (`similar`, as in the design); route in `features/search/api.py`.
- [ ] Metric `similar_results_count`.

## Acceptance criteria

- [ ] The similar products endpoint returns related items for the seed fixtures above.

## Out of scope

Co-purchase and graph recommendations (13).
