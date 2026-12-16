---
title: "[Catalog] POST and PATCH /api/products with vendor ownership, optimistic versions, translations, price overrides and outbox"
labels: [backend, feature:catalog, postgres, api, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/05-outbox-relay", "01-auth/02-sessions-and-csrf", "17-global-commerce/01-reference-data-and-config"]
estimate: 4
start: 2027-02-26
due: 2027-03-03
---
## Context

[02-catalog](../../design/features/02-catalog.md) sections 3.1, 4 and 5.1 to 5.2. Writes go to PostgreSQL and `shop.outbox` in one transaction; the response reads PostgreSQL. A vendor's `vendor_id` comes from `users.vendor_id`. `PATCH` checks ownership and `If-Match` inside the `UPDATE` and returns `text_changed` through PostgreSQL 18 `RETURNING old/new`.

Global model: prices are integers in minor units of the catalog currency (`products.currency` is set from `CATALOG_CURRENCY`, never from the body). `POST` and `PATCH` accept `prices` (currency to `{amount, compareAt}`, `null` deletes) for enabled currencies other than the catalog currency, `translations` (locale to `{name, shortDescription, description, features}`, `null` deletes) for locales in `ENABLED_LOCALES` other than `defaultLocale`, and `POST` accepts `defaultLocale`. Translation and price rows run after the ownership-checked `UPDATE` in the same transaction; the always-firing `touch_row()` gives one new version per request. They add `translations` and `prices` to the outbox `changed` list and never set `text_changed` (07 embeds the default-locale text only).

## Tests to write first (red)

- [ ] Integration (PG) `test_create_product_rejects_parent_category` and `test_create_product_in_leaf_returns_version_1`.
- [ ] Integration (PG) `test_vendor_cannot_patch_other_vendors_product`, `test_patch_with_stale_version_returns_no_row`, `test_patch_reports_text_changed` (price only `false`, name `true`).
- [ ] Integration `test_patch_price_reaches_read_model` within 1 s; outbox payload `changed` lists `price`.
- [ ] Contract `test_customer_cannot_create_product` (403), `test_vendor_cannot_set_vendor_id` (403), `test_admin_must_pass_vendor_id`.
- [ ] Contract `test_patch_errors`: 404 unknown, 403 other vendor, 409 `version_conflict`, 400 parent category, `compareAt: null` clears the value.
- [ ] Contract `test_duplicate_sku_returns_409_sku_taken`.
- [ ] Integration (PG) `test_create_product_with_translations_and_prices` (rows written, outbox `changed` lists `translations` and `prices`), `test_translation_for_default_locale_is_refused`, `test_price_override_rejects_unknown_currency_and_duplicate`, `test_patch_translations_and_prices_bumps_version_once`, `test_patch_null_deletes_translation_and_price`, `test_other_vendor_translation_patch_changes_nothing`.
- [ ] Contract `test_write_validation_global`: `400 unsupported_locale`, `400 unsupported_currency` (disabled currency, or the catalog currency in `prices`), `400 validation_error` for `compareAt <= amount` (also inside `prices`), amounts above 10^11, a body that sets `currency`.
- [ ] Integration `test_translation_edit_does_not_enqueue_embed_job`.
- [ ] Contract `test_unsafe_methods_require_csrf`.
- [ ] Static `test_api_never_writes_read_models`: no `JSON.SET` on `product:` in `features/catalog`.

## Implementation (green)

- [ ] `features/catalog/repo.py` with the SQL of section 3.1 (bound parameters only).
- [ ] Pydantic request models with the limits of section 7; slug generation from the name.
- [ ] `ETag: "<version>"` on responses; `If-Match` parsing.

## Acceptance criteria

- [ ] Every write produces exactly one outbox row in the same transaction (killed transaction: no row, no event).

## Out of scope

Images (02-catalog/05), category and vendor management, machine translation (issue 17-global-commerce/12), a vendor UI for translations, base prices in other currencies.
