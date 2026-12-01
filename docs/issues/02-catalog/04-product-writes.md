---
title: "[Catalog] POST and PATCH /api/products with vendor ownership, optimistic versions and outbox"
labels: [backend, feature:catalog, postgres, api, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/05-outbox-relay", "01-auth/02-sessions-and-csrf"]
---
## Context

[02-catalog](../../design/features/02-catalog.md) sections 3.1, 4 and 5.1 to 5.2. Writes go to PostgreSQL and `shop.outbox` in one transaction; the response reads PostgreSQL. A vendor's `vendor_id` comes from `users.vendor_id`. `PATCH` checks ownership and `If-Match` inside the `UPDATE` and returns `text_changed` through PostgreSQL 18 `RETURNING old/new`.

## Tests to write first (red)

- [ ] Integration (PG) `test_create_product_rejects_parent_category` and `test_create_product_in_leaf_returns_version_1`.
- [ ] Integration (PG) `test_vendor_cannot_patch_other_vendors_product`, `test_patch_with_stale_version_returns_no_row`, `test_patch_reports_text_changed` (price only `false`, name `true`).
- [ ] Integration `test_patch_price_reaches_read_model` within 1 s; outbox payload `changed` lists `price`.
- [ ] Contract `test_customer_cannot_create_product` (403), `test_vendor_cannot_set_vendor_id` (403), `test_admin_must_pass_vendor_id`.
- [ ] Contract `test_patch_errors`: 404 unknown, 403 other vendor, 409 `version_conflict`, 400 parent category, `compareAt: null` clears the value.
- [ ] Contract `test_duplicate_sku_returns_409_sku_taken`.
- [ ] Contract `test_unsafe_methods_require_csrf`.
- [ ] Static `test_api_never_writes_read_models`: no `JSON.SET` on `product:` in `features/catalog`.

## Implementation (green)

- [ ] `features/catalog/repo.py` with the SQL of section 3.1 (bound parameters only).
- [ ] Pydantic request models with the limits of section 7; slug generation from the name.
- [ ] `ETag: "<version>"` on responses; `If-Match` parsing.

## Acceptance criteria

- [ ] Every write produces exactly one outbox row in the same transaction (killed transaction: no row, no event).

## Out of scope

Images (02-catalog/05), category and vendor management.
