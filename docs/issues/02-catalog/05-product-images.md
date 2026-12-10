---
title: "[Catalog] Product image uploads with presigned PUT, confirm step and optional migration of shipped images"
labels: [backend, feature:catalog, s3, security, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["02-catalog/04-product-writes", "00-platform/09-local-dev-stack"]
estimate: 3
start: 2027-03-12
due: 2027-03-16
---
## Context

ADR 0003 and [02-catalog](../../design/features/02-catalog.md) sections 5.4 and 5.5. `POST /api/products/:id/images` returns a presigned `PUT` (300 s) that signs `Content-Type` and `Content-Length` (jpeg, png, webp, at most 5 MB); keys `media/products/<productId>/<uuidv7>.<ext>` in the assets bucket, served by the CloudFront behaviour `/media/*` (locally the CRA dev server proxies `/media` to RustFS). `POST /api/products/:id/images/confirm` runs `HEAD`, reads bytes 0 to 11 for the magic number (jpeg, png, webp), inserts `product_images`, bumps the product version and writes the outbox. Seeded images keep keys `assets/products/<file>` (no leading `/`) and are served by the site bucket; `flask assets migrate-product-images` is an optional move of those into `media/products/`.

## Tests to write first (red)

- [ ] Integration (RustFS 1.0.7) `test_presigned_put_rejects_other_content_type_and_size` (403 for both, 200 for the declared values).
- [ ] Integration `test_confirm_rejects_wrong_magic_bytes` (object deleted, `400 upload_mismatch`).
- [ ] Integration `test_confirm_rejects_key_outside_product_prefix` (anything not under `media/products/<productId>/`) and `test_confirm_missing_object_400_upload_missing`.
- [ ] Integration (PG) `test_first_confirmed_image_is_primary`, `test_concurrent_first_images_keep_one_primary` (unique violation retried once).
- [ ] Integration `test_other_vendor_cannot_request_upload_or_confirm` (403).
- [ ] Integration `test_migrate_product_images_is_idempotent` (moves rows starting `assets/products/` to `media/products/<productId>/`; second run uploads 0 files; read model URLs are `ASSETS_BASE_URL + "/" + object_key` with one slash).
- [ ] Integration `test_orphan_cleanup_deletes_unreferenced_keys_older_than_24h` (lists `media/products/`).

## Implementation (green)

- [ ] `clients/s3.py` presign and head helpers; `features/catalog/images.py`.
- [ ] CronJob `assets-orphans` (nightly).
- [ ] CLI `flask assets migrate-product-images [--dry-run]`.

## Acceptance criteria

- [ ] Anonymous `GET` of an uploaded object is denied by the bucket; images reach browsers through CloudFront.

## Out of scope

Image embeddings (07, v2), resizing.
