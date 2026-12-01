---
title: "[Platform] Seed the ABO catalog into PostgreSQL (idempotent, keeps IDs)"
labels: [backend, feature:platform, catalog, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/02-postgres-migrations"]
---
## Context

`frontend/public/data/catalog/{products,categories,vendors,brands}.json` (408 products, 48 categories, Amazon Berkeley Objects, CC BY 4.0) become PostgreSQL rows. IDs in the files are `domain:uuidv7`; PostgreSQL stores the UUID part. Images stay where they are for now; `product_images.object_key` stores the current path without the leading slash (`/assets/products/abo/x.jpg` becomes `assets/products/abo/x.jpg`), so `ASSETS_BASE_URL + "/" + object_key` has one slash. The site bucket serves these keys; 02-catalog/05 can optionally move them to `media/products/`.

## Tests to write first (red)

- [ ] `tests/integration/test_seed_catalog.py`: after `flask seed catalog`, PostgreSQL has 408 products, 48 categories and 6 vendors.
- [ ] A second run inserts and updates 0 rows (`version` stays 1).
- [ ] `products.id` equals the UUID part of the JSON `id`; `categories.path` equals the JSON `path`.
- [ ] Every seeded product produces one `outbox` row (`product.created`) on the first run and none on the second.
- [ ] Brands: one `brands` row per distinct product `brand` value (`brands.json` lists only the 12 brands with logos; 124 products use other brands), with `logo_key` set for those 12. IDs for brands are generated with `uuid.uuid7()` on first insert and found by `slug` afterwards.
- [ ] `product_images.object_key` never starts with `/` (`test_seeded_image_keys_have_no_leading_slash`).
- [ ] Brand spellings that differ only in case or punctuation become one brand (`Whole Foods Market`/`WHOLE FOODS MARKET`, `Solimo`/`SOLIMO`, `Find`/`find.`); the seed keeps the spelling used by most products, and `brands_name_lower_key` rejects a second row.
- [ ] Warehouses `HYD-WH-01` to `HYD-WH-03` exist before inventory is seeded; a product whose `inventory.warehouse` is unknown fails the seed with a message naming the product.

## Implementation (green)

- [ ] `flask seed catalog [--path]` CLI command using `INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE <columns differ>`.
- [ ] Inventory rows: one per product in the warehouse named by `inventory.warehouse`, `on_hand` from `inventory.quantity`, `reserved = 0`.
- [ ] Warehouse coordinates from HACKATHON.md Challenge 11 (`HYD-WH-01` 17.4156, 78.4347; `HYD-WH-02` 17.4435, 78.3772; `HYD-WH-03` 17.3850, 78.4867).

## Acceptance criteria

- [ ] `scripts/seed-valkey.sh` is replaced in the docs by `flask seed catalog` + projector rebuild for the backend path; the existing script stays for teams that only use Valkey.

## Out of scope

Moving the seeded images into the assets bucket (`media/products/`); a later script.
