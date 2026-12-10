---
title: "[Platform] Seed the ABO catalog into PostgreSQL (idempotent, keeps IDs)"
labels: [backend, feature:platform, catalog, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/02-postgres-migrations", "17-global-commerce/01-reference-data-and-config"]
estimate: 5
start: 2027-01-04
due: 2027-01-08
---
## Context

`frontend/public/data/catalog/{products,categories,vendors,brands}.json` (408 products, 48 categories, Amazon Berkeley Objects, CC BY 4.0) become PostgreSQL rows. The JSON prices are whole Indian rupees; the seed stores them as minor units of the catalog currency (`CATALOG_CURRENCY = INR`, exponent 2): `price.amount * 10^exponent`, so 899 becomes 89900. Reference data (`docs/design/reference-data.sql`: currencies, countries, tax and shipping rates, FX rates) is loaded first; the demo vendors and warehouses are in country `IN`. IDs in the files are `domain:uuidv7`; PostgreSQL stores the UUID part. Images stay where they are for now; `product_images.object_key` stores the current path without the leading slash (`/assets/products/abo/x.jpg` becomes `assets/products/abo/x.jpg`), so `ASSETS_BASE_URL + "/" + object_key` has one slash. The site bucket serves these keys; 02-catalog/05 can optionally move them to `media/products/`.

## Tests to write first (red)

- [ ] `tests/integration/test_seed_catalog.py`: after `flask seed catalog`, PostgreSQL has 408 products, 48 categories and 6 vendors.
- [ ] A second run inserts and updates 0 rows (`version` stays 1).
- [ ] `products.id` equals the UUID part of the JSON `id`; `categories.path` equals the JSON `path`.
- [ ] Every seeded product produces one `outbox` row (`product.created`) on the first run and none on the second.
- [ ] Brands: one `brands` row per distinct product `brand` value (`brands.json` lists only the 12 brands with logos; 124 products use other brands), with `logo_key` set for those 12. IDs for brands are generated with `uuid.uuid7()` on first insert and found by `slug` afterwards.
- [ ] `product_images.object_key` never starts with `/` (`test_seeded_image_keys_have_no_leading_slash`).
- [ ] Brand spellings that differ only in case or punctuation become one brand (`Whole Foods Market`/`WHOLE FOODS MARKET`, `Solimo`/`SOLIMO`, `Find`/`find.`); the seed keeps the spelling used by most products, and `brands_name_lower_key` rejects a second row.
- [ ] Prices are multiplied by `10^exponent` of `CATALOG_CURRENCY` (`test_seed_prices_are_minor_units`: the JSON price 99 becomes 9900, 85699 becomes 8569900); `compareAt` likewise; every product has `currency = CATALOG_CURRENCY`; the seed refuses a catalog whose currency is not in `currencies`.
- [ ] `category_translations` are seeded for the 48 categories in `de`, `fr`, `ja` and `zh-Hans` from `tests/fixtures/category_translations.json` (machine-drafted demo translations; a native speaker should review them before launch), and `tests/fixtures/translations.json` holds the product translations used by the language tests (02-catalog, 06, 07).
- [ ] Vendors and warehouses get `country = 'IN'` and a `countries` row must exist (the seed fails with a clear message otherwise).
- [ ] Warehouses `HYD-WH-01` to `HYD-WH-03` exist before inventory is seeded; a product whose `inventory.warehouse` is unknown fails the seed with a message naming the product.

## Implementation (green)

- [ ] `flask seed reference` loads `docs/design/reference-data.sql` equivalent data idempotently (`ON CONFLICT DO NOTHING`); `flask seed catalog` calls it first when the tables are empty.
- [ ] `flask seed catalog [--path]` CLI command using `INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE <columns differ>`.
- [ ] Inventory rows: one per product in the warehouse named by `inventory.warehouse`, `on_hand` from `inventory.quantity`, `reserved = 0`.
- [ ] Warehouse coordinates (demo data, Hyderabad, from HACKATHON.md Challenge 11) (`HYD-WH-01` 17.4156, 78.4347; `HYD-WH-02` 17.4435, 78.3772; `HYD-WH-03` 17.3850, 78.4867).

## Acceptance criteria

- [ ] `scripts/seed-valkey.sh` is replaced in the docs by `flask seed catalog` + projector rebuild for the backend path; the existing script stays for teams that only use Valkey.

## Out of scope

Moving the seeded images into the assets bucket (`media/products/`); a later script.
