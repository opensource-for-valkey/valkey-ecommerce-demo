---
title: "[Catalog] Product and category read models: ancestorIds, categoryPath, filterAttrs, category_tree, translations, price overrides"
labels: [backend, feature:catalog, valkey, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/06-projector", "00-platform/04-catalog-seed-postgres", "06-full-text-search/06-text-folding", "17-global-commerce/01-reference-data-and-config"]
estimate: 5
start: 2027-02-09
due: 2027-02-15
---
## Context

[02-catalog](../../design/features/02-catalog.md) section 3. The projector's product mapper adds `ancestorIds` (own category first, joined with `,`), `categoryPath` and `filterAttrs` (`color`, `material`, normalised) to the HACKATHON product contract and omits `source` and `inventory` (the API reads available units from `stock:<productId>`, 02-catalog/02). Image URLs are `ASSETS_BASE_URL + "/" + object_key`, where `ASSETS_BASE_URL` is the site origin with no path and keys never start with `/` (`media/products/...` for uploads, `assets/products/<file>` for seeded images). Category events write `category:<uuid>` and the `category_tree` Path Hash.

Global model (ADR 0016): `price` is the base price in minor units of the base currency (`{amount, currency, compareAt}`, `compareAt` always present, `null` when unset); every document also carries `defaultLocale` and `priceOverrides` (`{}` when none), because the card read takes ten fields by path and a missing path shifts the rest. `product_translations` project to `product_i18n:<uuid>` and `category_translations` to `category_i18n:<uuid>` (02-catalog section 3.2). The document carries `nameFolded` and `descriptionFolded` (`search/fold.py`, 06/06). `filterAttrs.color`, `filterAttrs.material` and `searchTags` are left out when empty, because an empty string in a TAG field counts as an indexing failure. `$.embedding` is written only when `products.embedding_model` equals `EMBED_MODEL` (07). The seed multiplies the shipped whole-rupee prices by `10^exponent` (INR: 100) and loads `backend/seed/category_translations.json` (48 categories in `de`, `fr`, `ja`, `zh-Hans`) and `tests/fixtures/translations.json`.

## Tests to write first (red)

- [ ] Unit `test_filter_attrs`: `{"color": "White, Black", "material": "Metal"}` becomes `{"color": "white,black", "material": "metal"}`; duplicates, empty values and values over 64 characters are dropped.
- [ ] Unit `test_ancestor_ids_order`: API IDs, deepest first.
- [ ] Integration `test_projection_query_returns_ancestors_and_images` (PG): `ancestor_ids` deepest first, images primary first (query in 02-catalog section 3.1).
- [ ] Integration `test_product_read_model_matches_contract`: Pydantic contract plus the added fields; no `source`, no `inventory`.
- [ ] Unit `test_image_url_has_one_slash`: `assets/products/abo/x.jpg` and `media/products/<id>/<uuid>.jpg` give `<origin>/<key>`; a key starting with `/` raises.
- [ ] Integration `test_invalid_document_is_not_written`: a price that is not an integer is rejected by the mapper before `JSON.SET` (under `search.emulate-release 1.3.0` such a key would be dropped from the index).
- [ ] Integration `test_category_tree_projection`: `PHPATHCOUNT category_tree` is 48 after the seed; `PHPREFIXES category_tree /furniture/chairs/ WITHVALUES` returns chairs then furniture. Every stored path ends with one `/` ([modules/path-hash.md](../../design/modules/path-hash.md) trap 1).
- [ ] Integration `test_sibling_slug_prefix_is_not_an_ancestor`: with `/home-decor/rugs/` and `/home-decor/rugs-runners/` stored, the breadcrumbs of the second are `rugs-runners`, `home-decor` only.
- [ ] Integration `test_parent_category_lists_descendants`: `@ancestorIds:{<furniture>}` returns 60, `@categoryId:{<furniture>}` 0.
- [ ] Integration `test_every_card_field_present_in_every_document`: all 408 documents have `defaultLocale`, `priceOverrides`, `price.compareAt` and the other card paths.
- [ ] Integration `test_seed_prices_are_minor_units`: `999` rupees is `99900`, the maximum is `8569900`, every product has `currency INR` and `default_locale en`; `test_seed_category_translations_cover_all_48_categories`.
- [ ] Integration `test_product_i18n_projected_and_deleted_with_last_translation` and `test_category_i18n_projected_on_rename_in_one_locale` (a rename in one locale bumps `categories.version`).
- [ ] Integration `test_empty_tag_values_are_omitted`: no `hash_indexing_failures` for products without colour, material or tags.
- [ ] Integration `test_name_and_description_folded_fields_in_document` (`nameFolded` equals `fold_for_index(name)`).
- [ ] Integration `test_embedding_omitted_when_model_differs`.

## Implementation (green)

- [ ] `features/catalog/mappers.py`: row to read model, `filter_attrs`, `image_url(settings.assets_base_url, object_key)`.
- [ ] Category handler: `JSON.SET category:<uuid>`, `PHSET category_tree <path>/ FIELDS 4 id <id> name <name> icon <icon> sortOrder <n>`, `PHDEL` of old paths on a move.
- [ ] Typed wrappers used: `phset`, `phprefixes`, `phpathscan`, `phpathcount` (00-platform/03).
- [ ] Projector: `product_i18n` and `category_i18n` writers; seed changes (prices, category translations); the projection query with `i18n` and `price_overrides` (02-catalog section 3.1).

## Acceptance criteria

- [ ] `flask projections rebuild product` and `rebuild category` produce documents equal to a fresh projection.
- [ ] Product documents pass the contract test for all 408 seeded products.

## Out of scope

The `embedding` field (07-vector-search/01-embedding-pipeline); the `product_<lang>:<uuid>` search documents (06-full-text-search/07); viewer-currency prices and localisation of responses (02-catalog/02).
