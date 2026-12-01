---
title: "[Vector] semantic_search() service and GET /api/search/semantic: FT.HYBRID, filters in both arms, query vector cache"
labels: [backend, feature:vector-search, api, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["07-vector-search/01-embedding-pipeline", "06-full-text-search/02-query-builder"]
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) sections 3.3, 5.2 and 5.3. `features/search/semantic.py: semantic_search(q, filters, limit) -> SemanticResult` is the service that the endpoint and 14's `search_products` / `semantic_search` tools call. With text terms: `FT.HYBRID idx:products SEARCH "(t1 | t2 ...) <filters>" VSIM @embedding $v KNN 2 K 50 FILTER 1 "<filters>" COMBINE RRF 6 CONSTANT 60 WINDOW 50 YIELD_SCORE_AS rrf LOAD 1 @__key LIMIT 0 <n> PARAMS 2 v <bytes>`. Without terms: filtered KNN (`knn_query`, 06). Index name from `settings.search_index`. Query vectors come from `clients/embed.py: query_vector(q)` (key `emb_key(...)`, `EX 86400` on `valkey-cache`).

## Tests to write first (red)

- [ ] Unit: query form selection and the hybrid `SEARCH` arm (ORed terms, filters repeated in `VSIM FILTER`).
- [ ] Integration `test_semantic_query_without_keyword_match` ("something to keep my coffee warm").
- [ ] Integration `test_hybrid_applies_filters_to_both_arms` (fails when `VSIM FILTER` is removed).
- [ ] Integration `test_hybrid_ranks_both_arm_matches_first` (both arms' top 50 computed separately).
- [ ] Integration `test_query_vector_cache` (TTL 86400, 768 bytes, model not called twice).
- [ ] Integration `test_semantic_returns_503_when_model_unavailable` while `/api/search` keeps working.
- [ ] Contract `{query, mode, results}`; `limit` above 50 is 400.

## Implementation (green)

- [ ] `features/search/semantic.py` (`semantic_search`, as in the design); route in `features/search/api.py`; cards through `JSON.MGET`.

## Acceptance criteria

- [ ] Hybrid search applies filters to every result; products matching both keywords and meaning rank above one-arm matches.

## Out of scope

Pagination of semantic results.
