---
title: "[Catalog] GET /api/products/:id with breadcrumbs and GET /api/categories tree"
labels: [backend, feature:catalog, api, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["02-catalog/01-product-read-model", "00-platform/01-backend-skeleton"]
---
## Context

[02-catalog](../../design/features/02-catalog.md) sections 3.2 and 4. Detail reads `JSON.GET product:<uuid>` with an explicit path list that excludes `$.embedding`, plus `GET stock:<productId>` in the same non-atomic `Batch` for `inventory.quantity` (`null` when the key is missing; the stored document has no `inventory`); breadcrumbs come from `PHPREFIXES category_tree <categoryPath> WITHVALUES`. The tree is assembled from `PHPATHSCAN` (string cursor, loop until `0`) plus one pipelined `Batch` of `PHGETALL`, cached 60 s as `cache:v1:categories:<sha256("")>` on `valkey-cache`.

## Tests to write first (red)

- [ ] Contract `test_get_product_returns_contract_without_embedding`, including `breadcrumbs` root first.
- [ ] Contract `test_get_product_404_for_archived_and_unknown`; `test_get_product_draft_visible_to_owner_only`.
- [ ] Contract `test_get_product_400_for_wrong_domain_id` (`category:<uuid>` as a product ID).
- [ ] Integration `test_three_level_tree_round_trip`: a seeded `/a/b/c` comes back nested.
- [ ] Integration `test_category_tree_scan_follows_string_cursor` with `COUNT 3`.
- [ ] Integration `test_category_tree_served_when_cache_down` (valkey-cache stopped).
- [ ] Integration `test_product_detail_overlays_stock`: `inventory.quantity` equals `GET stock:<productId>`; `null` when the key is missing.
- [ ] Contract `test_cache_control_private_when_signed_in`: on both endpoints `Cache-Control: private, max-age=30` with a session, `public, max-age=30` without, `Vary: Cookie` on both.

## Implementation (green)

- [ ] `features/catalog/api.py`: blueprint routes; `service.py`: `get_product`, `category_tree`.
- [ ] `DETAIL_PATHS` constant listing every contract path except `$.embedding`.

## Acceptance criteria

- [ ] Both endpoints answer from Valkey only (PostgreSQL stopped in the test).

## Out of scope

Listings (02-catalog/03).
