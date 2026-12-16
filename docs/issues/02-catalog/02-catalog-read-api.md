---
title: "[Catalog] GET /api/products/:id with breadcrumbs, GET /api/categories tree, cards in the viewer's currency and language"
labels: [backend, feature:catalog, api, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["02-catalog/01-product-read-model", "00-platform/01-backend-skeleton", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context"]
estimate: 5
start: 2027-02-22
due: 2027-02-26
---
## Context

[02-catalog](../../design/features/02-catalog.md) sections 3.2 and 4. Detail reads `JSON.GET product:<uuid>` with an explicit path list that excludes `$.embedding`, plus `GET stock:<productId>` in the same non-atomic `Batch` for `inventory.quantity` (`null` when the key is missing; the stored document has no `inventory`); breadcrumbs come from `PHPREFIXES category_tree <categoryPath> WITHVALUES`. The tree is assembled from `PHPATHSCAN` (string cursor, loop until `0`) plus one pipelined `Batch` of `PHGETALL`, cached 60 s as `cache:v1:categories:<sha256(query + currency + locale + country)>` on `valkey-cache`.

Global model: `features/catalog/present.py` (`viewer_price`, `resolve_locale`) and `features/catalog/cards.py` (`cards(state, keys, locale, currency, exp)`) turn read models into cards with `price` in the viewer's currency (override, else converted, else base when the currency has no rate), `priceBase`, `priceSource` and the name in the viewer's language (exact locale, language, default). Every product-listing endpoint of 02, 06, 07 and 13 calls `cards()`. The detail adds `product_i18n:<uuid>` (`JSON.GET` with the exact locale and language paths) and `HGETALL fx:rates` to the same `Batch`; category and breadcrumb names come from `category_i18n:<uuid>`. Responses carry `Content-Language` and `Vary: Cookie, Accept-Language, X-Currency`.

## Tests to write first (red)

- [ ] Contract `test_get_product_returns_contract_without_embedding`, including `breadcrumbs` root first.
- [ ] Contract `test_get_product_404_for_archived_and_unknown`; `test_get_product_draft_visible_to_owner_only`.
- [ ] Contract `test_get_product_400_for_wrong_domain_id` (`category:<uuid>` as a product ID).
- [ ] Integration `test_three_level_tree_round_trip`: a seeded `/a/b/c` comes back nested.
- [ ] Integration `test_category_tree_scan_follows_string_cursor` with `COUNT 3`.
- [ ] Integration `test_category_tree_served_when_cache_down` (valkey-cache stopped).
- [ ] Integration `test_product_detail_overlays_stock`: `inventory.quantity` equals `GET stock:<productId>`; `null` when the key is missing.
- [ ] Contract `test_cache_control_private_when_signed_in`: on both endpoints `Cache-Control: private, max-age=30` with a session, `public, max-age=30` without, `Vary: Cookie, Accept-Language, X-Currency` and `Content-Language` on both.
- [ ] Unit `test_resolve_locale` (`pt-BR` to `pt-BR`, `pt`, default) and `test_price_for_viewer_base_override_converted` (`89900` INR with `compareAt` `99900` is `{1560, 1733}` in JPY, `967` in USD, override `900` wins, no rate gives the base price with source `base`); `test_viewer_price_agrees_with_money_price_for_viewer`.
- [ ] Integration `test_cards_localised_and_priced`: the five viewer cases of 02-catalog section 3.2 (German with a USD override, `zh-Hans` JPY, `pt-BR` EUR, `fr-CA` INR, an unknown currency); archived and missing keys are dropped.
- [ ] Integration `test_card_field_missing_raises` (a document without `priceOverrides`: the shifted `JSON.MGET` array raises instead of showing a wrong price).
- [ ] Integration `test_detail_in_german_falls_back_to_default` and `test_category_tree_localised` (`/lighting/lamps` is `Lampen` in `de`, unchanged in `en`; breadcrumbs too).
- [ ] Integration `test_fx_rates_missing_returns_base_price` and `test_unsupported_currency_is_400`.

## Implementation (green)

- [ ] `features/catalog/api.py`: blueprint routes; `service.py`: `get_product`, `category_tree`.
- [ ] `DETAIL_PATHS` constant listing every contract path except `$.embedding` and `$.priceOverrides`.
- [ ] `features/catalog/present.py`, `features/catalog/cards.py` (code in 02-catalog section 3.2); metrics `catalog_price_source_total{source}` and `catalog_locale_fallback_total{wanted_language}`.

## Acceptance criteria

- [ ] Both endpoints answer from Valkey only (PostgreSQL stopped in the test).

## Out of scope

Listings (02-catalog/03). Translation and price-override writes (02-catalog/04).
