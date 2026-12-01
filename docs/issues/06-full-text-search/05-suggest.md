---
title: "[Search] GET /api/search/suggest: prefix autocomplete with cache and 20 ms budget"
labels: [backend, feature:full-text-search, api, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["06-full-text-search/02-query-builder"]
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) sections 3.6 and 5.3. `FT.SEARCH idx:products "@name:floor @name:la*" RETURN 3 name $.slug AS slug LIMIT 0 8`; at least 2 characters in the last word; cached `cache:v1:suggest:<sha256(terms)>` `EX 300` on `valkey-cache`. No `FT.SUGADD` (not in Valkey Search).

## Tests to write first (red)

- [ ] Integration `test_suggest_prefix` (`floor la` returns 7 products on the seed, each with `floor` and a word starting with `la` in the name, ordered by relevance with the popularity boost).
- [ ] Integration `test_suggest_rejects_one_character` (400).
- [ ] Integration `test_suggest_uses_cache` (`INFO commandstats` `FT.SEARCH` calls unchanged on the second request).
- [ ] Integration `test_suggest_latency_budget`: p99 under 20 ms over 200 requests.
- [ ] Contract `{query, suggestions: [{id, name, slug}]}`.

## Implementation (green)

- [ ] `features/search/suggest.py` using `prefix_clause` and `platform/cache.get_or_set`.

## Acceptance criteria

- [ ] Autocomplete responds within 20 ms (p99, seed, CI host).

## Out of scope

Query logs for popular suggestions.
