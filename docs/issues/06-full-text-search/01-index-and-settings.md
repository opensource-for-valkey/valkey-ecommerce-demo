---
title: "[Search] idx:products schema, SEARCH_INDEX setting, versioned index creation, search.* settings and ACL check"
labels: [backend, feature:full-text-search, valkey, security, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/03-valkey-clients", "02-catalog/01-product-read-model"]
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) sections 3.2, 6 and 7. `search/schema.py` holds the `FT.CREATE` arguments of ADR 0007 and reads the index name from `settings.search_index` (env `SEARCH_INDEX`, default `idx:products`); no code constant holds the name. `valkey-state.conf` gets `search.emulate-release 1.3.0`, `search.cursor-max-idle-ms 300000`, `search.enable-partial-results no` after the `loadmodule` lines. Search 1.3 has no `FT.ALIASADD`/`FT.ALTER`: index versions use new names (`idx:products_v2`) created by a pre-deploy Job running as `ops`. `FT.DROPINDEX` and `FT.CREATE` are not in `@dangerous`/`@admin`, so the `app-*` roles of 00-platform section 7 (the only role definition) exclude them by name; this issue tests that.

## Tests to write first (red)

- [ ] Integration `test_index_schema_matches_ft_info`: every field, type, separator, `FILTER`, `SCORE_FIELD`, `language english`.
- [ ] Integration `test_emulate_release_is_1_3_0` and `test_brand_facet_returns_more_than_10_groups` (61 brands on the seed, case variants merged by `brands_name_lower_key`).
- [ ] Integration `test_archived_document_is_filter_rejected` (`filter_rejected_keys` 1).
- [ ] Integration `test_api_role_cannot_manage_indexes`: `NOPERM` for `FT.DROPINDEX`, `FT.CREATE`, `FT._DEBUG`; `FT.SEARCH`, `FT.AGGREGATE`, `FT.CURSOR`, `FT.HYBRID`, `FT.INFO` work.
- [ ] Integration `test_ensure_index_creates_new_version_and_drops_old`: with `SEARCH_INDEX=idx:products_v2`, the command creates it, waits for `state ready` and `backfill_in_progress 0`, and the next run drops `idx:products`.
- [ ] Integration `test_fixture_recreates_index_after_flushall`.

## Implementation (green)

- [ ] `search/schema.py` (`FT.CREATE` arguments, name from `settings.search_index`), `flask search ensure-index` (runs as `ops`).
- [ ] `ops/valkey/valkey-state.conf` search lines. Role lines are 00-platform's (00-platform/03); this issue only tests them.
- [ ] Readiness check on `FT.INFO` state.
- [ ] Metrics `search_index_docs`, `search_index_failures`, `search_open_cursors`.

## Acceptance criteria

- [ ] A fresh stack plus seed gives `num_docs 408`, `hash_indexing_failures 0`.

## Out of scope

Query endpoints (06/03 to 06/05).
