---
title: "[Catalog] Product listings with filters and Search 1.3 cursor pagination"
labels: [backend, feature:catalog, valkey, search, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["02-catalog/01-product-read-model", "06-full-text-search/01-index-and-settings", "06-full-text-search/02-query-builder"]
---
## Context

[02-catalog](../../design/features/02-catalog.md) section 3.2 "Listings". `GET /api/products`, `/api/categories/:id/products`, `/api/vendors/:id/products` run `FT.AGGREGATE idx:products <query> LOAD 1 @__key SORTBY 4 @<field> <dir> @__key ASC MAX 1000 WITHCURSOR COUNT <limit> MAXIDLE 120000`, then `FT.CURSOR READ`. `FT.SEARCH ... WITHCURSOR` is not used because GLIDE 2.6.0 cannot decode its reply. Opaque API cursor `{v, c, o, t, h}`; offset fallback with `LIMIT <o> <limit>` when the server cursor is gone. Cards from `JSON.MGET <keys> '$["id","name","slug","brand","price","ratings","images","status"]'`.

## Tests to write first (red)

- [ ] Unit: cursor encode/decode; mismatched `h` raises `InvalidCursor`; `o` outside 0 to 999 raises.
- [ ] Unit: `parse_listing_params` rejects `minPrice > maxPrice`, `attr.style`, `limit` 0 and 101.
- [ ] Integration `test_sortby_without_max_stops_at_10` (guards the `MAX` argument).
- [ ] Integration `test_cursor_pages_are_disjoint_and_complete` for `newest`, `price_asc`, `price_desc`, `rating`.
- [ ] Integration `test_listing_filters_price_brand_color_material_vendor`: each equals a Python filter over `products.json`.
- [ ] Integration `test_expired_cursor_falls_back_to_offset` (`MAXIDLE 1000`, read after 1.5 s).
- [ ] Integration `test_last_page_returns_null_cursor` (server returns cursor `0`).
- [ ] Integration `test_pagination_is_stable_under_writes`: archiving a product after page 1 drops it from page 2 without duplicates.
- [ ] Integration `test_brand_filter_attack_string_matches_nothing` (`brand=x} | @status:{archived}`).
- [ ] Contract: response `{items, nextCursor, total}`; `404` for an unknown category or vendor; `Cache-Control: no-store`.

## Implementation (green)

- [ ] `features/catalog/listing.py` using `search/query.py` `Filters` and `filter_clause`.
- [ ] First page in one non-atomic `Batch`: `FT.AGGREGATE ... WITHCURSOR` and `FT.SEARCH <query> LIMIT 0 0`.
- [ ] `ops/valkey/valkey-state.conf`: `search.cursor-max-idle-ms 300000` (with 06-full-text-search/01).

## Acceptance criteria

- [ ] Filtering by price range, brand and category (parent categories include descendants) is correct on the seed.
- [ ] Pagination returns each product of a listing exactly once.
- [ ] `search_num_cursors` returns to its starting value after the test suite.

## Out of scope

Text queries (06-full-text-search/03).
