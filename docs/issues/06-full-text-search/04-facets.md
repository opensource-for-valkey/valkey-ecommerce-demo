---
title: "[Search] Facets by brand, category and price range in /api/search and /api/search/facets"
labels: [backend, feature:full-text-search, api, tdd]
milestone: "M3 Search and discovery"
depends_on: ["06-full-text-search/03-search-endpoint"]
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) section 3.2 (facet commands) and 4. Three `FT.AGGREGATE` calls with the exact query string of the results, in the same `Batch`: `GROUPBY 1 @brand`, `GROUPBY 1 @categoryId` (names from `JSON.MGET category:<id> $.name`), and price buckets through `APPLY "case(...)" AS bucket`. Requires `search.emulate-release 1.3.0` (group key `brand`, more than 10 groups).

## Tests to write first (red)

- [ ] Unit `test_price_bucket_boundaries` (0, 999, 1000, 4999, 5000, 49999, 50000) and `range` strings (`"1000-4999"`, `"50000+"`).
- [ ] Integration `test_price_buckets_match_python_counts` over the seed (97, 163, 60, 81, 7).
- [ ] Integration `test_facets_match_filtered_results` for 20 random filter combinations.
- [ ] Integration `test_brand_facet_case_variants`: the seed has 61 brands (`brands_name_lower_key` merges `Whole Foods Market`/`WHOLE FOODS MARKET` and `Solimo`/`SOLIMO`), so `Whole Foods Market` is one bucket of 7.
- [ ] Contract `/api/search/facets` and `facets=false` on `/api/search`.

## Implementation (green)

- [ ] `features/search/facets.py`; price buckets sorted by bucket in Python (the server returns them unordered).

## Acceptance criteria

- [ ] Facets accurately reflect the filtered result set.

## Out of scope

Disjunctive facets (open question in the design).
