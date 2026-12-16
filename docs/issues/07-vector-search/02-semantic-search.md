---
title: "[Vector] semantic_search() service and GET /api/search/semantic: FT.HYBRID, filters in both arms, query vector cache"
labels: [backend, feature:vector-search, api, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["07-vector-search/01-embedding-pipeline", "06-full-text-search/02-query-builder", "02-catalog/02-catalog-read-api", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context"]
estimate: 4
start: 2027-03-25
due: 2027-03-30
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) sections 3.3, 5.2 and 5.3. `features/search/semantic.py: semantic_search(q, filters, limit, *, locale=None) -> SemanticResult` is the service that the endpoint and 14's `search_products` / `semantic_search` tools call. `filters` carries `min_price` and `max_price` as `Money` in the viewer's currency (06/02 converts them); `locale` is the viewer's. With text terms **and a viewer whose language is the default one**: `FT.HYBRID idx:products SEARCH "(t1 | t2 ...) <filters>" VSIM @embedding $v KNN 2 K 50 FILTER 1 "<filters>" COMBINE RRF 6 CONSTANT 60 WINDOW 50 YIELD_SCORE_AS rrf LOAD 1 @__key LIMIT 0 <n> PARAMS 2 v <bytes>`. Without terms, or for a viewer in another language: filtered KNN (`knn_query`, 06): the keyword arm searches default-locale text and measured worse than vectors alone for `fr` (P@5 0.61 against 0.73) and `es` (0.56 against 0.84). Index name from `settings.search_index`. Query vectors come from `clients/embed.py: query_vector(q)` (key `emb_key(normalise_query(q))`, `EX 86400` on `valkey-cache`), embedded as typed in any language. Results are cards from `cards()` (02-catalog/02) in the viewer's language and currency; the response carries `mode`, `currency`, `Content-Language` and `Vary: Accept-Language, X-Currency`.

## Tests to write first (red)

- [ ] Unit: query form selection (terms or none, default-language viewer or not) and the hybrid `SEARCH` arm (ORed terms, filters repeated in `VSIM FILTER`): `locale="de"` takes the vector-only path although the query has terms; `"en"` and `None` take the hybrid path.
- [ ] Integration `test_semantic_query_without_keyword_match` ("something to keep my coffee warm": 4 coffee products in the top 5).
- [ ] Integration `test_cross_language_queries_find_english_products`: `Bürostuhl`, `chaise de bureau`, `办公椅`, `オフィスチェア`, `silla de oficina`, `كرسي مكتب`, `ऑफिस की कुर्सी` return "Rivet Fun Contemporary Office Chair" first; the coffee sentence in `de`, `zh`, `fr`, `es` returns 5 of 5 coffee products.
- [ ] Integration `test_cross_language_precision_floor` on the 17/06 set (P@5 floors 0.85 of English for `es` and `zh`, 0.7 for `fr` and `de`, 0.55 for `ja` and `ar`; measured 0.84, 0.81, 0.74, 0.64, 0.54, 0.60 against 0.89).
- [ ] Integration `test_semantic_filters_in_viewer_currency`: a `Money(1500, "USD")` maximum returns only products at or below `@price:[-inf 139531]`.
- [ ] Integration `test_hybrid_applies_filters_to_both_arms` (fails when `VSIM FILTER` is removed).
- [ ] Integration `test_hybrid_ranks_both_arm_matches_first` (both arms' top 50 computed separately).
- [ ] Integration `test_query_vector_cache` (TTL 86400, 768 bytes, model not called twice, `' Lamp '`, `LAMP` and `ＬＡＭＰ` share one entry).
- [ ] Integration `test_semantic_returns_503_when_model_unavailable` while `/api/search` keeps working.
- [ ] Contract `{query, mode, currency, results}` with priced and localised cards; `limit` above 50 is 400.

## Implementation (green)

- [ ] `features/search/semantic.py` (`semantic_search`, as in the design, run on the container); route in `features/search/api.py`; cards through `cards()`.

## Acceptance criteria

- [ ] Hybrid search applies filters to every result; products matching both keywords and meaning rank above one-arm matches.

## Out of scope

Pagination of semantic results.
