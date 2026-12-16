---
title: "[Search] Facets by brand, category and price range in /api/search and /api/search/facets"
labels: [backend, feature:full-text-search, api, tdd]
milestone: "M3 Search and discovery"
depends_on: ["06-full-text-search/03-search-endpoint", "17-global-commerce/02-money-and-fx"]
estimate: 3
start: 2027-04-09
due: 2027-04-13
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) section 3.2 (facet commands) and 4. Three `FT.AGGREGATE` calls with the exact query string of the results, in the same `Batch`: `GROUPBY 1 @brand`, `GROUPBY 1 @categoryId` (names from `JSON.MGET category:<id> $.name`), and price buckets through `APPLY "case(...)" AS bucket`. Global model: bucket edges are ₹1,000 / 5,000 / 10,000 / 50,000 in the catalog currency and, in another currency, the same prices converted and rounded to the 1-2-5 series (`$10, $50, $100, $500`; `¥2,000, 10,000, 20,000, 100,000`), converted back to catalog units with `facet_edge` (displayed price >= edge when converted price >= edge - 1/2); category names come from `category_i18n`. Requires `search.emulate-release 1.3.0` (group key `brand`, more than 10 groups).

## Tests to write first (red)

- [ ] Unit `test_price_bucket_boundaries` (0, 999, 1000, 4999, 5000, 49999, 50000 rupees) and `range` strings (`"1000-4999"`, `"50000+"`); `test_price_edges` for INR, USD, EUR, GBP, JPY; `test_nice_series` (`nice(8675) == 10000`, `nice(54) == 50`).
- [ ] Integration `test_price_buckets_match_python_counts` over the seed (97, 163, 60, 81, 7 in INR).
- [ ] Integration `test_price_buckets_in_viewer_currency`: USD `[83, 169, 60, 89, 7]`, EUR `[97, 163, 60, 81, 7]`, GBP `[111, 167, 57, 66, 7]`, JPY `[104, 169, 58, 70, 7]` equal Python counts over the displayed (converted, half-up) prices; the response labels the ranges in the viewer's currency.
- [ ] Integration `test_category_facet_names_in_viewer_locale`.
- [ ] Integration `test_facets_match_filtered_results` for 20 random filter combinations.
- [ ] Integration `test_brand_facet_case_variants`: the seed has 61 brands (`brands_name_lower_key` merges `Whole Foods Market`/`WHOLE FOODS MARKET` and `Solimo`/`SOLIMO`), so `Whole Foods Market` is one bucket of 7.
- [ ] Contract `/api/search/facets` and `facets=false` on `/api/search`.

## Implementation (green)

- [ ] `features/search/facets.py`; price buckets sorted by bucket in Python (the server returns them unordered).

## Acceptance criteria

- [ ] Facets accurately reflect the filtered result set.

## Out of scope

Disjunctive facets (open question in the design).
