---
title: "[Agent] Agent tools over 06/07/10/11 services: search_products, semantic_search, get_product_details, check_availability, find_similar"
labels: [backend, feature:agentic-search, tdd, valkey, search]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/01-agent-loop", "06-full-text-search/03-search-endpoint", "07-vector-search/02-semantic-search", "07-vector-search/03-similar-products", "10-checkout/01-stock-gate-and-reconciler"]
---
## Context

Feature doc `14-agentic-search.md` section 3 ("Search tools"). The tools are thin adapters and send no search command of their own: `search_products` and `semantic_search` call 07's `features/search/semantic.py: semantic_search(q, Filters(...), limit)` (FT.HYBRID with the filter in both arms and `WINDOW`, KNN when the query has no terms); `find_similar` calls 07's `features/search/similar.py: similar(product_id, limit)`; the `Budget` fallback calls 06's search service. The index is `search/schema.py` (ADR 0007), name from `settings.search_index`; this issue creates no index and test fixtures use the same `search/schema.py`. Query vectors come from `clients/embed.py: query_vector(q)`. Query strings are built only by `features/search/query.py` (feature 06: `text_terms`, `escape_tag`, `escape_text`). `search_products` arguments map to 06's `Filters` (`category` → `category_id`, `minPrice`, `maxPrice`, `minRating`); `tags` are appended to the query words.

Also depends on the delivery serviceability service (11-delivery) for `check_availability`'s `deliverable`; until it exists, `deliverable` is `null`.

## Tests to write first (red)

- [ ] Integration `test_hybrid_search_respects_price_filter_on_both_sides`: products at 99, 499, 799, 2499, 3999, 5999; `minPrice 500 maxPrice 5000` returns only 799, 2499, 3999.
- [ ] Unit `test_search_products_maps_arguments_to_filters`: `category`, `minPrice`, `maxPrice`, `minRating` become `Filters(...)`; `tags` are added to the query text; `semantic_search` is called once (spy).
- [ ] Integration: `semantic_search` tool returns at most `limit` results from 07's service.
- [ ] Integration: `find_similar` returns 07's `similar()` result, without the source product.
- [ ] Integration: `get_product_details` returns name, short description, price, `ratings.average`, `ratings.count` from the read model.
- [ ] Integration: `check_availability` → `inStock` from `stock:<productId>` (missing gate seeded through `features/checkout/stock.py`); `deliverable` from the feature 11 service, `null` when it can't answer.
- [ ] Unit: a tag `a|b}` is rejected by the argument model; a query `x) | @price:[0 +inf]` reaches the search only as the words `x`, `price`, `0`, `inf` (`text_terms`).
- [ ] Security: injection fixture products are returned as data only.

## Implementation (green)

- [ ] `features/agent/tools.py`: one function per tool returning `{"products": [...]}`-shaped JSON, calling the 06/07/10/11 services listed above; no `FT.*` command in `features/agent/`.

## Acceptance criteria

- [ ] All six HACKATHON tools available (filter_by_price = price bounds, get_reviews = rating summary, get_similar = find_similar).
- [ ] `grep -r "FT\." backend/src/shop/features/agent` finds only the `idx:semcache` commands of issue 04.

## Out of scope

Review text (no table in schema); the search services themselves (features 06 and 07).
