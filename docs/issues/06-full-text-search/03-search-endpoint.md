---
title: "[Search] GET /api/search: relevance and sorted results, stable paging, fuzzy fallback"
labels: [backend, feature:full-text-search, api, tdd]
milestone: "M3 Search and discovery"
depends_on: ["06-full-text-search/02-query-builder", "02-catalog/03-listings-with-cursors"]
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) sections 3.2, 3.5, 3.6, 4 and 5.1. Results come from `FT.AGGREGATE ... ADDSCORES LOAD 1 @__key SORTBY 4 @__score DESC @__key ASC MAX 1000 LIMIT <offset> <n>` (or `@price`, `@rating`, `@createdAt`), because `FT.SEARCH SORTBY` with offsets loses rows on ties (397 of 408 distinct for price). Total from `FT.SEARCH <q> LIMIT 0 0` in the same `Batch`. Exact query first, fuzzy query when the total is 0.

## Tests to write first (red)

- [ ] Integration `test_sorted_pages_are_stable` for `relevance`, `price_asc`, `price_desc`, `rating`, `newest`.
- [ ] Integration `test_stemmed_query_matches_singular` (`lamps` = `lamp` = 13), `test_name_match_ranks_above_description_match`.
- [ ] Integration `test_fuzzy_flag_set_only_after_fallback`.
- [ ] Integration `test_stop_word_only_query_returns_zero_without_valkey_call`.
- [ ] Integration `test_first_page_cache_hit_skips_valkey_state` and `test_cache_down_is_a_miss`.
- [ ] Integration `test_search_latency_budget`: p99 under 50 ms over 200 requests on the seed.
- [ ] Contract: response `{query,total,page,pageSize,fuzzy,results,facets}`; `400 page_out_of_range` when `page * pageSize > 1000`; `score` null for non-relevance sorts.

## Implementation (green)

- [ ] `features/search/api.py`, `service.py`; cards through `JSON.MGET` (shared with 02-catalog).
- [ ] `TIMEOUT 200` on every search command; `503 search_timeout` mapping.
- [ ] Log event `search.query` without the raw `q`.

## Acceptance criteria

- [ ] Results can be sorted by the five criteria and paged without duplicates or gaps.

## Out of scope

Facets (06/04), suggestions (06/05).
