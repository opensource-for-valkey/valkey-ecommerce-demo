---
title: "[Catalog] Product and category read models: ancestorIds, categoryPath, filterAttrs, category_tree"
labels: [backend, feature:catalog, valkey, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/06-projector", "00-platform/04-catalog-seed-postgres"]
---
## Context

[02-catalog](../../design/features/02-catalog.md) section 3. The projector's product mapper adds `ancestorIds` (own category first, joined with `,`), `categoryPath` and `filterAttrs` (`color`, `material`, normalised) to the HACKATHON product contract and omits `source` and `inventory` (the API reads available units from `stock:<productId>`, 02-catalog/02). Image URLs are `ASSETS_BASE_URL + "/" + object_key`, where `ASSETS_BASE_URL` is the site origin with no path and keys never start with `/` (`media/products/...` for uploads, `assets/products/<file>` for seeded images). Category events write `category:<uuid>` and the `category_tree` Path Hash.

## Tests to write first (red)

- [ ] Unit `test_filter_attrs`: `{"color": "White, Black", "material": "Metal"}` becomes `{"color": "white,black", "material": "metal"}`; duplicates, empty values and values over 64 characters are dropped.
- [ ] Unit `test_ancestor_ids_order`: API IDs, deepest first.
- [ ] Integration `test_projection_query_returns_ancestors_and_images` (PG): `ancestor_ids` deepest first, images primary first (query in 02-catalog section 3.1).
- [ ] Integration `test_product_read_model_matches_contract`: Pydantic contract plus the added fields; no `source`, no `inventory`.
- [ ] Unit `test_image_url_has_one_slash`: `assets/products/abo/x.jpg` and `media/products/<id>/<uuid>.jpg` give `<origin>/<key>`; a key starting with `/` raises.
- [ ] Integration `test_invalid_document_is_not_written`: a price that is not an integer is rejected by the mapper before `JSON.SET` (under `search.emulate-release 1.3.0` such a key would be dropped from the index).
- [ ] Integration `test_category_tree_projection`: `PHPATHCOUNT category_tree` is 48 after the seed; `PHPREFIXES category_tree /furniture/chairs WITHVALUES` returns chairs then furniture.
- [ ] Integration `test_parent_category_lists_descendants`: `@ancestorIds:{<furniture>}` returns 60, `@categoryId:{<furniture>}` 0.

## Implementation (green)

- [ ] `features/catalog/mappers.py`: row to read model, `filter_attrs`, `image_url(settings.assets_base_url, object_key)`.
- [ ] Category handler: `JSON.SET category:<uuid>`, `PHSET category_tree <path> FIELDS 4 id <id> name <name> icon <icon> sortOrder <n>`, `PHDEL` of old paths on a move.
- [ ] Typed wrappers used: `phset`, `phprefixes`, `phpathscan`, `phpathcount` (00-platform/03).

## Acceptance criteria

- [ ] `flask projections rebuild product` and `rebuild category` produce documents equal to a fresh projection.
- [ ] Product documents pass the contract test for all 408 seeded products.

## Out of scope

The `embedding` field (07-vector-search/01-embedding-pipeline).
