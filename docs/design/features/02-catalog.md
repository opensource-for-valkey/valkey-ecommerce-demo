# 02. Product catalog

> HACKATHON.md: Challenge 2. Depends on: 00-platform (outbox, projector, job queue, clients), 01-auth (session, roles), 06-full-text-search (owns `idx:products`; this feature reuses it for listings), 17-global-commerce (money and FX in 17/02, viewer context in 17/03, reference data in 17/01; [ADR 0016](../adr/0016-global-commerce.md)).

## 1. Goal and scope

Shoppers browse the catalog: a category tree with breadcrumbs, product lists filtered by category (including subcategories), price range, brand, colour, material and vendor, and a product detail page. Vendors create and edit their own products and upload images; admins can edit any product.

PostgreSQL owns products, categories, vendors, brands, images, inventory, translations and per-currency price overrides (`schema.sql`). Reads come from the Valkey read models the projector builds (`product:<uuid>`, `product_i18n:<uuid>`, `category:<uuid>`, `category_i18n:<uuid>`, `vendor:<uuid>`, `category_tree`). Listings run on the shared search index `idx:products` (ADR 0007). Writes go to PostgreSQL and the outbox in one transaction; a write's own response reads PostgreSQL (read-your-writes).

The shop serves shoppers anywhere (ADR 0016). Each product has a **base price** in the catalog currency (`CATALOG_CURRENCY`, `INR` for the seed) and a language (`default_locale`). The API shows the price in the viewer's currency: an explicit `product_prices` row when the vendor set one, otherwise the base price converted with the FX rates (17/02). Names and descriptions come from `product_translations` in the viewer's language, falling back to the product's own text. The viewer's currency and locale come from `platform/viewer.py` (17/03): `Context(country, currency, locale, timezone)`.

Out of scope for v1:

- Category and vendor management endpoints. Categories change through `flask seed catalog` and SQL migrations; vendors are created by seller approval ([feature 28](28-sellers.md)) or the seed. Both are, followed by `flask projections rebuild category` and `flask projections rebuild product`.
- Stock changes. Inventory belongs to Challenge 10. The stored read model has no `inventory`; the API adds the available quantity from `stock:<productId>` when it returns a product (section 3.2).
- Search, suggestions and facets endpoints (06), semantic search and similar products (07).
- Translating text with a machine service, and a vendor UI for translations. The write API accepts translations; where they come from is the vendor's concern.
- Prices in a base currency other than `CATALOG_CURRENCY` (ADR 0016 section 3; backlog).
- Currency-aware sorting of overrides: sorting by price uses the base price (section 3.2).

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Store each product as a JSON document with `JSON.SET` | Projector writes `product:<uuid>` with `project_json.lua` (`JSON.SET key $ <doc>` behind a version guard), section 3 | `test_product_read_model_matches_contract` |
| Partial updates with `JSON.SET` on nested paths | Not used on read models: a nested `JSON.SET` from the API would bypass PostgreSQL and be lost on rebuild. `PATCH /api/products/:id` updates the PostgreSQL row; the projector rewrites the document. Section 6 explains why | `test_patch_price_reaches_read_model` |
| Category hierarchy, breadcrumbs, Path Hash | `category_tree` Path Hash (`PHSET`, `PHPREFIXES`, `PHPATHSCAN`, `PHPATHCOUNT`); `category:<uuid>` JSON | `test_breadcrumbs_deepest_first` |
| Category tree supports 2+ levels | `categories.path` has no depth limit; the shipped tree has 2 levels (14 top, 34 leaf); tests use 3 | `test_three_level_tree_round_trip` |
| Filter by category, price range, brand, attributes, vendor | `idx:products` fields `ancestorIds`, `price`, `brand`, `color`, `material`, `vendorId` (section 3.2). Price bounds arrive in the viewer's currency and are converted into the catalog currency | `test_listing_filters_*`, `test_price_filter_in_viewer_currency` |
| Filtering by price range, brand and category works correctly | Parent categories match their descendants through `ancestorIds` (verified: 60 products under `/furniture`, 0 with `categoryId`) | `test_parent_category_lists_descendants` |
| Cursor-based or offset pagination; Search 1.3 cursors | Listings: `FT.AGGREGATE ... WITHCURSOR`, opaque API cursor, offset fallback when the server cursor expired | `test_cursor_pages_are_disjoint_and_complete` |
| Pagination returns consistent results | Server cursors are snapshots (verified: a product archived after page 1 still appears on page 2 with its old values); ties broken by `@__key` | `test_pagination_is_stable_under_writes` |
| `GET /api/products` | Section 4 | contract test |
| `GET /api/products/:id` | Section 4 | contract test |
| `GET /api/categories` (tree) | Section 4 | contract test |
| `GET /api/categories/:id/products` | Section 4 | contract test |
| `GET /api/vendors/:id/products` | Section 4 | contract test |
| `POST /api/products` (vendor/admin) | Section 4, 5.1 | `test_vendor_creates_product_in_own_vendor` |
| `PATCH /api/products/:id` | Section 4, 5.2 | `test_vendor_cannot_patch_other_vendors_product` |
| Products stored with all fields from the contract | Read model = HACKATHON product contract + `ancestorIds`, `categoryPath`, `filterAttrs`, `defaultLocale`, `priceOverrides`, `version`; `price` is in minor units of the base currency (ADR 0016) | `test_product_read_model_matches_contract` |
| (global) Prices in the shopper's currency | `price` in the response is the override or the converted base price, with the base price next to it (section 3.2, "Viewer price") | `test_price_for_viewer_*` |
| (global) Product text in the shopper's language | `product_translations` projected to `product_i18n:<uuid>`; locale resolution exact → language → default (section 3.2, "Translations") | `test_resolve_locale`, `test_detail_in_german_falls_back_to_default` |

## 3. Data model

### 3.1 PostgreSQL

Tables from [`schema.sql`](../schema.sql), quoted in part:

```sql
CREATE TABLE categories (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  parent_id    uuid REFERENCES categories (id),
  name         text NOT NULL,
  slug         text NOT NULL,
  path         text NOT NULL UNIQUE CHECK (path ~ '^(/[a-z0-9-]+)+$'),  -- '/electronics/smartphones'
  ...
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  UNIQUE (parent_id, slug),
  CHECK (parent_id IS DISTINCT FROM id)
);

CREATE TABLE products (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  sku                  text NOT NULL UNIQUE,
  name                 text NOT NULL,
  slug                 text NOT NULL UNIQUE,
  description          text NOT NULL DEFAULT '',
  short_description    text NOT NULL DEFAULT '',
  features             jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(features) = 'array'),
  category_id          uuid NOT NULL REFERENCES categories (id),
  vendor_id            uuid NOT NULL REFERENCES vendors (id),
  brand_id             uuid NOT NULL REFERENCES brands (id),
  default_locale       text NOT NULL DEFAULT 'en',                       -- language of name/description
  price_amount         bigint NOT NULL CHECK (price_amount >= 0),       -- minor units of `currency` (the base price)
  compare_at_amount    bigint CHECK (compare_at_amount >= 0),
  currency             char(3) NOT NULL REFERENCES currencies (code),   -- base currency of the price
  attributes           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  tags                 text[] NOT NULL DEFAULT '{}',
  popularity           real NOT NULL DEFAULT 0 CHECK (popularity BETWEEN 0 AND 1),
  rating_average       numeric(3,2) NOT NULL DEFAULT 0 CHECK (rating_average BETWEEN 0 AND 5),
  rating_count         integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  embedding            bytea,                -- 07-vector-search
  embedding_model      text,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  ...
  version              bigint NOT NULL DEFAULT 1
);

CREATE TABLE product_images (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id   uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  object_key   text NOT NULL,
  alt          text NOT NULL DEFAULT '',
  is_primary   boolean NOT NULL DEFAULT false,
  position     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX product_images_one_primary ON product_images (product_id) WHERE is_primary;

CREATE TABLE product_prices (             -- optional explicit price in another currency
  product_id         uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  currency           char(3) NOT NULL REFERENCES currencies (code),
  amount             bigint NOT NULL CHECK (amount >= 0),
  compare_at_amount  bigint CHECK (compare_at_amount >= 0),
  ...
  PRIMARY KEY (product_id, currency)
);

CREATE TABLE product_translations (
  product_id         uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  locale             text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),   -- BCP 47: 'de', 'pt-BR', 'zh-Hans'
  name               text NOT NULL,
  short_description  text NOT NULL DEFAULT '',
  description        text NOT NULL DEFAULT '',
  features           jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(features) = 'array'),
  machine_translated boolean NOT NULL DEFAULT false,   -- true until a person reviews it
  ...
  PRIMARY KEY (product_id, locale)
);

CREATE TABLE category_translations (
  category_id  uuid NOT NULL REFERENCES categories (id) ON DELETE CASCADE,
  locale       text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  name         text NOT NULL,
  PRIMARY KEY (category_id, locale)
);
```

Also read: `vendors`, `brands`, `inventory`, `warehouses`, `currencies`, `users.role` and `users.vendor_id` (`CHECK ((role = 'vendor') = (vendor_id IS NOT NULL))`). `product_prices`, `product_translations` and `category_translations` have no `version` column and no `touch_row()` trigger, so the service bumps the owning product or category itself (below).

Rules the service enforces on top of the schema:

- Products reference **leaf** categories only (all 408 shipped products do). Parent listings include descendants through `ancestorIds`.
- Amounts are integers in the minor unit of their currency (ADR 0016 section 1): `899900` with `INR` is ₹8,999.00, `1560` with `JPY` is ¥1,560. The service validates `0 <= amount <= 10^11` (below JavaScript's 2^53 for every exponent up to 4) and that the currency is enabled.
- `compare_at_amount`, when set, is greater than `price_amount`. The same rule holds for a `product_prices` row.
- `products.currency` equals `CATALOG_CURRENCY` in v1 (ADR 0016 section 3). A `product_prices` row is allowed only for an enabled currency other than `products.currency`.
- `machine_translated` is `false` for any translation a vendor or admin writes through this API. Only the translate job (issue 17/12) writes `true`, through the same write service, and a vendor PATCH of a translation sets it back to `false`. The product detail response carries `"translation": {"locale": "es", "machine": true|false}` when the text is not in the product's own language.
- `product_translations.locale` must be in `ENABLED_LOCALES` and is stored in canonical BCP 47 case (`pt-BR`, `zh-Hans`); the product's own text stays in `products` under `default_locale`, so a translation row for `default_locale` is refused (`400 validation_error`). Text is NFC-normalised and stripped of control characters before it is stored.
- Brand names are 1 to 80 characters without a comma, because `brand` is a TAG field whose separator is `,`. `brands_name_lower_key` (`schema.sql`) makes brand names unique without regard to case, so the seed merges `Solimo`/`SOLIMO` and `Whole Foods Market`/`WHOLE FOODS MARKET` into 61 brands.

The statements below were run against `postgres:18` (databases `design_b` and, for the global changes, `global_b`; schema loaded from `schema.sql`, then `reference-data.sql`) through SQLAlchemy 2.1.9 + psycopg 3.3.9. Parameters are bound (`:name`), never formatted into SQL.

Create a product. The `INSERT ... SELECT` returns no row when the category is missing, archived or not a leaf, which the service maps to `400 invalid_category` (verified: parent category returned no row, leaf returned `(id, 1)`):

```sql
INSERT INTO shop.products (sku, name, slug, description, short_description, features, category_id, vendor_id,
                           brand_id, default_locale, price_amount, compare_at_amount, currency, attributes, tags, status)
SELECT :sku, :name, :slug, :description, :short_description, CAST(:features AS jsonb), c.id, :vendor_id,
       :brand_id, :default_locale, :price_amount, :compare_at_amount, :catalog_currency, CAST(:attributes AS jsonb),
       CAST(:tags AS text[]), :status
FROM shop.categories c
WHERE c.id = :category_id
  AND c.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM shop.categories ch WHERE ch.parent_id = c.id)
RETURNING id, version;

INSERT INTO shop.inventory (product_id, warehouse_id, on_hand)
SELECT :id, w.id, :on_hand FROM shop.warehouses w WHERE w.code = :warehouse_code;

-- one row per translation and per price override of the request body, in the same transaction
INSERT INTO shop.product_translations (product_id, locale, name, short_description, description, features)
VALUES (:id, :locale, :t_name, :t_short, :t_description, CAST(:t_features AS jsonb));
INSERT INTO shop.product_prices (product_id, currency, amount, compare_at_amount)
VALUES (:id, :price_currency, :price_amount_override, :price_compare_at_override);

INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload)
VALUES ('product', :id, :event_type, :version, CAST(:payload AS jsonb));
```

`:vendor_id` is the caller's `users.vendor_id` for a vendor; an admin must pass `vendorId` in the body. `:catalog_currency` is `settings.catalog_currency`, never taken from the body. The outbox payload carries `{"changed": [...]}` (for example `["name", "description", "translations", "prices"]`) so the projector knows whether to enqueue an embedding job (07) and which documents to rewrite. Verified on `global_b`: the leaf category returned `(id, 1)`, the parent category no row, a translation with locale `English` was refused by `product_translations_locale_check`, a price in currency `XXX` by the foreign key, and a second `USD` price for the same product by the primary key.

Leaf check for a `PATCH` that moves the product (returns no row for a parent category):

```sql
SELECT c.id FROM shop.categories c
WHERE c.id = :category_id AND c.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM shop.categories ch WHERE ch.parent_id = c.id);
```

Patch with ownership and an optional optimistic version check. `RETURNING old.* / new.*` is PostgreSQL 18 syntax; `text_changed` tells the projector to re-embed (verified: price-only patch returned `false`, name patch `true`; another vendor's patch and a stale `expected_version` returned no row):

```sql
UPDATE shop.products p
SET name              = COALESCE(:name, p.name),
    short_description = COALESCE(:short_description, p.short_description),
    description       = COALESCE(:description, p.description),
    category_id       = COALESCE(:category_id, p.category_id),
    price_amount      = COALESCE(:price_amount, p.price_amount),
    compare_at_amount = CASE WHEN :clear_compare_at THEN NULL
                             ELSE COALESCE(:compare_at_amount, p.compare_at_amount) END,
    attributes        = COALESCE(CAST(:attributes AS jsonb), p.attributes),
    tags              = COALESCE(CAST(:tags AS text[]), p.tags),
    status            = COALESCE(:status, p.status)
WHERE p.id = :id
  AND (:is_admin OR p.vendor_id = :actor_vendor_id)
  AND (CAST(:expected_version AS bigint) IS NULL OR p.version = :expected_version)
RETURNING new.id, new.version,
          (old.name, old.description, old.category_id) IS DISTINCT FROM
          (new.name, new.description, new.category_id) AS text_changed;
```

When it returns no row, one more read decides the error: no row means `404 not_found`, another `vendor_id` means `403 forbidden`, a different `version` means `409 version_conflict`:

```sql
SELECT p.vendor_id, p.version FROM shop.products p WHERE p.id = :id;
```

**Translations and price overrides in a `PATCH`.** They run after the `UPDATE` above returned a row, so ownership and `If-Match` are already checked, and in the same transaction. `translations` and `prices` in the body are maps; a `null` value deletes that entry. The tables have no `version`, but the `UPDATE` above always fires `touch_row()` (a `COALESCE` that changes nothing still writes the row), so the product gets exactly one new version for the whole request, also when only a translation changes. Verified on `global_b`: one request with a translation upsert, a translation delete, a price upsert and a price delete moved the version from 1 to 2; another vendor's patch returned no row.

```sql
INSERT INTO shop.product_translations (product_id, locale, name, short_description, description, features)
VALUES (:id, :locale, :name, :short_description, :description, CAST(:features AS jsonb))
ON CONFLICT (product_id, locale) DO UPDATE
  SET name = EXCLUDED.name, short_description = EXCLUDED.short_description, description = EXCLUDED.description,
      features = EXCLUDED.features, updated_at = now();
DELETE FROM shop.product_translations WHERE product_id = :id AND locale = :locale;

INSERT INTO shop.product_prices (product_id, currency, amount, compare_at_amount)
VALUES (:id, :currency, :amount, :compare_at_amount)
ON CONFLICT (product_id, currency) DO UPDATE
  SET amount = EXCLUDED.amount, compare_at_amount = EXCLUDED.compare_at_amount, updated_at = now();
DELETE FROM shop.product_prices WHERE product_id = :id AND currency = :currency;
```

A translation or a price changes `changed` in the outbox payload (`translations`, `prices`) but not `text_changed`: the embedding text is the product's own default-locale text (07), so these edits never queue an embed job. A category rename in one locale is `INSERT ... ON CONFLICT` on `category_translations` plus `UPDATE shop.categories SET updated_at = now() WHERE id = :id` (version 1 → 2, verified), which the projector turns into a new `category_i18n:<uuid>` document and a `category_tree` refresh.

Confirm an uploaded image (ADR 0003). The first image becomes primary; the `UPDATE` bumps the product `version` through `touch_row()` so the projector picks up the new image (verified: versions 5 and 6 for two images, no row for another vendor):

```sql
WITH img AS (
  INSERT INTO shop.product_images (product_id, object_key, alt, is_primary, position)
  SELECT p.id, :object_key, :alt,
         NOT EXISTS (SELECT 1 FROM shop.product_images x WHERE x.product_id = p.id AND x.is_primary),
         coalesce((SELECT max(x.position) + 1 FROM shop.product_images x WHERE x.product_id = p.id), 0)
  FROM shop.products p
  WHERE p.id = :product_id AND (:is_admin OR p.vendor_id = :actor_vendor_id)
  RETURNING product_id
)
UPDATE shop.products p SET updated_at = now()
FROM img WHERE p.id = img.product_id
RETURNING p.id, p.version;
```

Two concurrent confirms for a product without images could both try `is_primary = true`; `product_images_one_primary` rejects the second with a unique violation, and the service retries it once (it then inserts `is_primary = false`).

The projector loads the current row with everything the read model needs (verified: `ancestor_ids` deepest first, images primary first; on `global_b` `i18n` came back as `{"de": {...}, "fr": {...}}` and `price_overrides` as `{"USD": {"amount": 9500, "compareAt": null}}`):

```sql
SELECT p.*, b.name AS brand_name, c.path AS category_path,
       (SELECT coalesce(jsonb_object_agg(t.locale, jsonb_build_object('name', t.name, 'shortDescription', t.short_description,
                                                                       'description', t.description, 'features', t.features)), '{}')
          FROM shop.product_translations t WHERE t.product_id = p.id) AS i18n,
       (SELECT coalesce(jsonb_object_agg(x.currency, jsonb_build_object('amount', x.amount, 'compareAt', x.compare_at_amount)), '{}')
          FROM shop.product_prices x WHERE x.product_id = p.id) AS price_overrides,
       (SELECT array_agg(a.id ORDER BY length(a.path) DESC)
          FROM shop.categories a
         WHERE c.path = a.path OR c.path LIKE a.path || '/%') AS ancestor_ids,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('objectKey', i.object_key, 'alt', i.alt, 'isPrimary', i.is_primary)
                                  ORDER BY i.is_primary DESC, i.position, i.id), '[]')
          FROM shop.product_images i WHERE i.product_id = p.id) AS images
FROM shop.products p
JOIN shop.brands b ON b.id = p.brand_id
JOIN shop.categories c ON c.id = p.category_id
WHERE p.id = :id;
```

### 3.2 Valkey (`valkey-state`)

Keys from the registry (conventions section 6): `product:<uuid>`, `product_i18n:<uuid>`, `category:<uuid>`, `category_i18n:<uuid>`, `vendor:<uuid>` (JSON), `category_tree` (Path Hash), `idx:products` and the per-language `product_<lang>:<uuid>` documents (index and documents owned by 06), `events:product` (outbox stream), `jobs:embed` (07), `stock:<productId>` (read only; owned by 10) and `fx:rates` (read only; written by the `fx-sync` job, 17/02). On `valkey-cache`: `cache:v1:categories:<sha256(query + currency + locale + country)>` for the assembled tree, as the response-cache rule of conventions section 6 says.

#### Product read model

The HACKATHON product contract plus six fields, without `inventory`. The projector maps the row from the query above. `price` is the **base price**: minor units of the base currency (the seed's `999` rupees is stored as `99900` INR), the same number the index sorts and filters on. Every product document carries `defaultLocale`, `price.compareAt` (`null` when unset) and `priceOverrides` (`{}` when none), because the card read below takes them by path.

Image URLs are `ASSETS_BASE_URL + "/" + object_key` (conventions section 9). `ASSETS_BASE_URL` is the site origin with no path and no trailing slash (`https://<distribution>`, locally `http://localhost:3000`), and object keys never start with `/`, so a URL has exactly one `/` between origin and key:

| Image | `object_key` | Served by | URL |
|-------|--------------|-----------|-----|
| Uploaded (section 5.4) | `media/products/<productId>/<uuidv7>.<ext>` | assets bucket, CloudFront behaviour `/media/*` (OAC, `X-Content-Type-Options: nosniff`); locally the CRA dev server proxies `/media` to RustFS | `https://<distribution>/media/products/<productId>/<uuidv7>.jpg` |
| Seeded (00-platform/04) | `assets/products/<file>`, for example `assets/products/abo/81BCjbvc-UL.jpg` | site bucket (`frontend/public/assets`) | `https://<distribution>/assets/products/abo/81BCjbvc-UL.jpg` |

`inventory` is not stored in the document. Checkout changes `inventory` without bumping `products.version`, so a stored copy would go stale and the version guard would refuse to refresh it. When the API returns a product (`GET /api/products/:id`, write responses), it adds `inventory: {"quantity": <GET stock:<productId>>}`, the available units from the checkout gate (10). A missing `stock:` key gives `"quantity": null` (the 10 reconciler seeds missing keys within 5 minutes); the API never seeds it, because reads must work with PostgreSQL down. `reserved` and `warehouse` from the HACKATHON contract are internal and not returned.

```json
{
  "id": "product:01941fe9-c577-73e7-858d-a97c4d981560",
  "sku": "ABO-B074H6QT7M",
  "name": "Whole Foods Market, Creatine Monohydrate, 8 oz",
  "slug": "whole-foods-market-creatine-monohydrate-8-oz",
  "description": "...", "shortDescription": "...", "features": ["..."],
  "categoryId": "category:018cc25a-3d18-753c-ac62-8e28b22bc08f",
  "categoryPath": "/health-beauty/vitamins",
  "ancestorIds": "category:018cc25a-3d18-753c-ac62-8e28b22bc08f,category:<uuid of /health-beauty>",
  "vendorId": "vendor:019028a4-b000-75fd-93db-c5276f543d7a",
  "brand": "Whole Foods Market",
  "defaultLocale": "en",
  "price": { "amount": 99900, "currency": "INR", "compareAt": null },
  "priceOverrides": { "USD": { "amount": 1299, "compareAt": null } },
  "images": [{ "url": "https://<distribution>/media/products/<productId>/<uuidv7>.jpg", "alt": "...", "isPrimary": true }],
  "attributes": { "color": "White, Black", "material": "Metal" },
  "filterAttrs": { "color": "white,black", "material": "metal" },
  "tags": ["vitamins"], "searchTags": "vitamins",
  "ratings": { "average": 4.8, "count": 2183 },
  "embedding": [0.0063858, -0.0067101, "... 384 numbers (07)"],
  "popularity": 0.9,
  "status": "active",
  "createdAt": "2025-01-01T03:30:01Z", "createdAtTs": 1735702201, "updatedAt": "2025-01-01T03:30:01Z",
  "version": 3
}
```

| Added field | Why | How the projector fills it |
|-------------|-----|----------------------------|
| `ancestorIds` | Products reference leaf categories. `@categoryId:{<parent>}` returns 0 products for `/furniture`; `@ancestorIds:{<parent>}` returns its 60 (verified) | `ancestor_ids` from the projection query, as API IDs joined with `,` (own category first) |
| `categoryPath` | Breadcrumbs with one `PHPREFIXES` call | `categories.path` |
| `filterAttrs` | Filterable attributes, normalised (below) | `color`, `material` from `attributes`: split on `,`, trim, lower-case, drop empty and duplicate values and values over 64 characters, join with `,`; a key with no values is left out (an empty string in a TAG field counts as an indexing failure, 06 section 3.2), and so is an empty `searchTags` |
| `defaultLocale` | Language of `name` and `description`; the end of the locale fallback chain | `products.default_locale` |
| `priceOverrides` | Explicit prices in other currencies, `{ "USD": {amount, compareAt} }` | `price_overrides` from the projection query |
| `version` | Version guard (ADR 0006) | `products.version` |

The read model deliberately omits `source` (dataset attribution stays in PostgreSQL), `inventory` (read from `stock:<productId>`, above) and the translations (`product_i18n:<uuid>`, below), so the large `embedding` document is rewritten only when the product itself changes.

**Projector additions (global).** On `product.*` events the projector also writes:

- `product_i18n:<uuid>`: `JSON.SET` of `{"<locale>": {"name", "shortDescription", "description", "features"}}` from `product_translations` (a product with no translations gets no key; a deleted last translation deletes the key), behind the same version guard;
- for every language in `SEARCH_LANGUAGES` other than the default, the search document `product_<lang>:<uuid>` (06 section 3.2), built from the translation `<lang>`, else the first `<lang>-*` translation, else the product's own text;
- `embedding` in `product:<uuid>` only when `products.embedding_model` equals `EMBED_MODEL` (07 section 6): after a model change, documents without a current vector stay indexed for keyword search and are skipped by vector search until the backfill reaches them.

On `category.*` events it writes `category_i18n:<uuid>` (`{"<locale>": {"name"}}`) beside `category:<uuid>` and the `category_tree` node, and a rename in any locale bumps `categories.version` (section 3.1), so the event fires.

**Viewer price.** A card or detail shows the price in the viewer's currency (`Context.currency`, 17/03). `features/catalog/present.py` (run; amounts below use the 2026-12-02 ECB rates of `reference-data.sql`):

```python
"""features/catalog/present.py: the viewer's price and the viewer's language for a product read model."""
from decimal import Decimal, ROUND_HALF_UP


def convert(amount: int, frm: str, to: str, per_pivot: dict[str, Decimal], exp: dict[str, int]) -> int:
    """shop/money.py (17-global-commerce/02), repeated here so the example runs on its own."""
    major = Decimal(amount) / Decimal(10) ** exp[frm]
    out = major / per_pivot[frm] * per_pivot[to] * Decimal(10) ** exp[to]
    return int(out.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def resolve_locale(wanted: str, available: set[str], default: str) -> str:
    """Exact locale, then language only, then the product's default locale: 'pt-BR' -> 'pt-BR' | 'pt' | default."""
    if wanted in available:
        return wanted
    language = wanted.split("-")[0]
    return language if language in available else default


def viewer_price(price: dict, overrides: dict, viewer: str, per_pivot: dict[str, Decimal], exp: dict[str, int]):
    """(price in the viewer's currency, source). `price` is the stored base price {amount, currency, compareAt}.
    source is 'base' (same currency, or no fresh rate for the viewer currency), 'override' or 'converted'.
    A compareAt is converted the same way, or taken from the override (None when the override has none)."""
    base_cur = price["currency"]
    if viewer == base_cur or (viewer not in overrides and viewer not in per_pivot):
        return dict(price), "base"
    if viewer in overrides:
        o = overrides[viewer]
        return {"amount": o["amount"], "currency": viewer, "compareAt": o["compareAt"]}, "override"
    def conv(x):
        return None if x is None else convert(x, base_cur, viewer, per_pivot, exp)
    return {"amount": conv(price["amount"]), "currency": viewer, "compareAt": conv(price["compareAt"])}, "converted"
```

Results: `89900` INR with `compareAt` `99900` shown in JPY is `{"amount": 1560, "currency": "JPY", "compareAt": 1733}`; shown in USD without an override, `967` cents; with a `USD` override of `900` and no `compareAt`, `{"amount": 900, "currency": "USD", "compareAt": null}`. A currency with no fresh rate in `fx:rates` (for example `AED`, which the ECB feed does not publish) returns the base price with source `base`: the response then carries the base currency, and the client must show that currency, not the one it asked for. Conversion is one way (ADR 0016 section 1); the rounding of a converted price happens once, here, never on a total. `viewer_price` is the function the cart (03) and the agent tools (14) call. 17/02's `money.price_for_viewer` states the same rule for a price object that carries its overrides; the two must agree, and `viewer_price` differs only in returning the source and in answering with the base price when the currency has no rate (`price_for_viewer` raises `UnknownCurrency` there). `test_viewer_price_agrees_with_money_price_for_viewer` compares them on every seeded price and the five currencies.

**Translations.** A card needs only the name; the detail page needs the four text fields. `JSON.MGET` takes one path per call, so a card page asks for the exact locale and the language in one non-atomic `Batch` and takes the first non-empty answer (a missing locale is `[]`, a missing key is nil; verified, also for a hyphenated key such as `$["pt-BR"]`):

```
JSON.MGET product_i18n:<a> product_i18n:<b> $["pt-BR"].name      ->  [b'["Creatina Mono-hidratada"]', b'[]']
JSON.MGET product_i18n:<a> product_i18n:<b> $["pt"].name         ->  [b'[]', b'[]']
```

`features/catalog/cards.py` is the one function every endpoint that lists products uses (listings, search 06, semantic search and similar products 07, recommendations 13): it fetches the card fields, the two name paths and `HGETALL fx:rates` in one round trip and returns cards in the viewer's language and currency (run on the container with the 408 seeded documents, the three translated fixtures and two missing keys):

```python
"""features/catalog/cards.py: list cards in the viewer's language and currency, in one round trip."""
import json
from decimal import Decimal

from glide_sync import Batch

from shop.features.catalog.present import viewer_price

CARD_PATHS = ("id", "name", "slug", "brand", "price", "priceOverrides", "ratings", "images", "status", "defaultLocale")
CARD_SELECTOR = "$[" + ",".join(f'"{p}"' for p in CARD_PATHS) + "]"


def cards(state, keys: list[str], locale: str, currency: str, exp: dict[str, int]) -> list[dict]:
    """`state` is the valkey-state GLIDE client. Rows whose key is missing or not active are dropped."""
    i18n_keys = [k.replace("product:", "product_i18n:", 1) for k in keys]
    language = locale.split("-")[0]
    batch = Batch(is_atomic=False)
    batch.custom_command(["JSON.MGET", *keys, CARD_SELECTOR])
    batch.custom_command(["JSON.MGET", *i18n_keys, f'$["{locale}"].name'])
    batch.custom_command(["JSON.MGET", *i18n_keys, f'$["{language}"].name'])   # same reply shape when equal
    batch.custom_command(["HGETALL", "fx:rates"])
    docs, by_locale, by_language, fx = state.exec(batch, raise_on_error=True)
    per_pivot = {k.decode(): Decimal(v.decode()) for k, v in fx.items() if not k.startswith(b"__")}
    out = []
    for raw, loc, lang in zip(docs, by_locale, by_language):
        if raw is None:
            continue
        values = json.loads(raw)
        if len(values) != len(CARD_PATHS):      # a path missing in the document is skipped by the server, which shifts the rest
            raise ValueError(f"read model {values[0]!r} lacks a card field")
        d = dict(zip(CARD_PATHS, values))
        if d["status"] != "active":
            continue
        name = next((json.loads(x)[0] for x in (loc, lang) if x and json.loads(x)), d["name"])
        price, source = viewer_price(d["price"], d["priceOverrides"], currency, per_pivot, exp)
        out.append({"id": d["id"], "name": name, "slug": d["slug"], "brand": d["brand"], "price": price,
                    "priceBase": d["price"], "priceSource": source, "ratings": d["ratings"],
                    "image": d["images"][0]["url"] if d["images"] else None})
    return out
```

Results on the container: `de` + USD gave the German name and the `USD` override (9900) for the lamp, and `20216` cents converted for the chair; `zh-Hans` + JPY the Chinese names with converted yen; `fr-CA` + INR the French (language) name with the base price; `en` with a currency missing from `fx:rates` the default text with the base price (source `base`); the archived and the missing key were dropped. A product document without `priceOverrides` or `defaultLocale` makes `JSON.MGET` return a shorter array (the server skips missing paths, so every later value shifts by one): the length check turns that projection bug into an error instead of a wrong price. The projector therefore always writes all ten fields.

`HGETALL fx:rates` returns `{b'EUR': b'1', b'USD': b'1.0856', ..., b'__asof': b'2026-12-02T00:00:00Z'}`; fields starting with `__` are metadata.

**Filterable attributes.** `attributes` is free-form: in the shipped catalog `color` has 148 distinct values on 265 products, `style` 133 values on 179 products (including `"0"`), `material` mixes `Metal` and `metal`. Only `color` and `material` are indexed, as normalised TAG fields. TAG matching is case-insensitive (verified: `@brand:{whole\ foods\ market}` matches `Whole Foods Market`) and a TAG field splits on its separator (verified: `"White, Black"` is found by `@color:{black}`, giving 22 matches against 21 exact values). Filtering other attributes after the query was rejected: it breaks `total`, facet counts and page sizes. Unknown `attr.*` parameters return `400 unsupported_filter`. Adding an attribute later is one schema field and an index version bump (06).

Commands (verified on `valkey/valkey-bundle:9.2-alpine`; replies through `glide_sync` 2.6.0):

| Purpose | Command | Reply |
|---------|---------|-------|
| Projector write | `EVALSHA <project_json> 1 product:<uuid> <version> <doc>` (00-platform) | `1` applied, `0` stale |
| Detail | `JSON.GET product:<uuid> $.id $.sku $.name ... $.version` (every contract path except `$.embedding`), `JSON.GET product_i18n:<uuid> '$["de-AT"]' '$["de"]'`, `GET stock:<productId>` and `HGETALL fx:rates`, in one non-atomic GLIDE `Batch` | Object keyed by path, each value an array: `{"$.id":["product:..."],"$.name":["..."],...}`, nil for a missing key; the translations as `{"$[\"de\"]":[{"name": ...}],"$[\"de-AT\"]":[]}` (an empty array for a locale the product lacks); then the stock count as bytes (`b"190"`), nil when the gate key is missing; then the rates |
| Card fields for a page | `JSON.MGET <key1> ... <keyN> '$["id","name","slug","brand","price","priceOverrides","ratings","images","status","defaultLocale"]'` and the two name lookups of `cards()` (above) | One JSON array per key in selector order, nil for a missing key (verified); a path missing from the document is skipped, so the array is shorter (`cards()` raises) |
| Category names | `JSON.MGET category_i18n:<a> category_i18n:<b> '$["de"].name'`, then the same with the language, in one `Batch`; the default-locale name is the `name` field of the `category_tree` node | `[b'["Lampen"]', b'["Beleuchtung"]']`; `[b'[]', b'[]']` where the locale is missing (verified) |

The detail read leaves out `$.embedding`: it is 14.4 KB of the 17 KB document (`MEMORY USAGE` 17032 bytes with it, 2656 without).

#### Category tree (`category_tree` Path Hash)

The projector handles `category.*` events with `PHSET` and `JSON.SET category:<uuid>`. A category move or rename changes the paths of its subtree, so the projector deletes the old paths with `PHDEL category_tree <oldPath>` and rewrites the subtree; then `flask projections rebuild product` refreshes `ancestorIds` and `categoryPath` (v1 has no category API, section 1).

| Purpose | Command (verified) | Reply |
|---------|--------------------|-------|
Every path is stored with one trailing `/` (`/furniture/chairs/`). `PHPREFIXES` matches bytes, not path segments: without the slash, a sibling whose slug starts with another's (`/home-decor/rugs` and `/home-decor/rugs-runners`) would list the shorter one as an ancestor (verified on the bundle, [modules/path-hash.md](../modules/path-hash.md)). The API strips the trailing slash, so `path` in responses stays `/furniture/chairs`.

| Purpose | Command (verified) | Reply |
|---------|--------------------|-------|
| Write a node | `PHSET category_tree /furniture/chairs/ FIELDS 4 id category:018cc251-f7e8-... name Chairs icon armchair sortOrder 0` | `OK` |
| Breadcrumbs | `PHPREFIXES category_tree /furniture/chairs/ WITHVALUES` | `[["/furniture/chairs/", {id, name, icon, sortOrder}], ["/furniture/", {...}]]`, deepest first |
| Breadcrumb names only | `PHPREFIXES category_tree /furniture/chairs/ FIELDS 1 name` | `[["/furniture/chairs/", ["Chairs"]], ["/furniture/", ["Furniture"]]]` |
| Whole tree | `PHPATHSCAN category_tree <cursor> COUNT 50` until the cursor is `0` | `[nextCursor, [paths...]]`; the cursor is an opaque string such as `1:2f6675726e...`, not a number |
| Subtree | `PHPATHSCAN category_tree 0 PREFIX /furniture/ COUNT 50` | `/furniture/` itself, then the paths under it, in lexicographic order |
| Child count | `PHPATHCOUNT category_tree PREFIX /furniture/` minus 1 | `6 - 1 = 5`: the prefix matches the node itself (48 without `PREFIX`) |
| Node payload | `PHGETALL category_tree /furniture/` | `{id, name, icon, sortOrder}` |

`GET /api/categories` runs the `PHPATHSCAN` loop, then one non-atomic GLIDE `Batch` of `PHGETALL` per path (one round trip for 48 paths), and assembles the tree. Names for the viewer's locale come from one more `Batch` of two `JSON.MGET category_i18n:...` calls (exact locale, then language; section 3.2 "Translations" applies unchanged: first non-empty answer, else the node's own `name`); with `de` the node `/lighting/lamps` is named `Lampen` and `/lighting` `Beleuchtung` (verified). The assembled JSON is cached on `valkey-cache` under `cache:v1:categories:<sha256(query + currency + locale + country)>` for 60 s; the tree itself does not depend on currency or country, so those parts only split the cache, which costs a few extra rebuilds of about 50 commands, and keeps one key rule for every cached response. Breadcrumbs (`PHPREFIXES`) get their names the same way. This is the only catalog response cached outside the read models, because it costs about 50 commands to rebuild; product detail and listings are not cached again, since they already are one or two Valkey commands.

#### Listings on `idx:products`

Listings use the same index and query builder as search (06, `search/query.py`). Filters map to clauses:

| API parameter | Clause |
|---------------|--------|
| `category=<categoryId>` or the `:id` of `/api/categories/:id/products` | `@ancestorIds:{<escaped id>}` |
| `vendor=<vendorId>` or `/api/vendors/:id/products` | `@vendorId:{<escaped id>}` |
| `brand=<name>` (repeatable, OR) | `@brand:{<a> \| <b>}` |
| `attr.color=<v>`, `attr.material=<v>` (repeatable, OR within one attribute) | `@color:{...}`, `@material:{...}` |
| `minPrice`, `maxPrice` (integer minor units of the viewer's currency) | `@price:[<min> <max>]` in the catalog currency, converted as below; missing side `-inf` / `+inf` |
| `minRating` | `@rating:[<r> +inf]` |

**Price filters in the viewer's currency.** The index holds one price per product, the base price in the catalog currency (minor units). A filter in another currency is converted into catalog units first. A displayed price is the converted price rounded half up, so the shopper's `minPrice` can be reached by a converted price half a minor unit lower; the bounds are therefore widened by half a unit before converting, then rounded down (lower bound) and up (upper bound), as ADR 0016 section 3 says (`shop/money.py`, 17/02; run):

```python
HALF = Decimal("0.5")


def catalog_range(lo, hi, viewer, catalog):
    """Bounds in the viewer's minor units (None = open) -> bounds in the catalog currency's minor units."""
    lo_c = None if lo is None else max(0, int(_raw(lo - HALF, viewer, catalog).to_integral_value(rounding=ROUND_FLOOR)))
    hi_c = None if hi is None else int(_raw(hi + HALF, viewer, catalog).to_integral_value(rounding=ROUND_CEILING))
    return lo_c, hi_c      # _raw: the unrounded conversion, the first lines of convert()
```

`catalog_range(1000, 20000, "USD", "INR")` is `(92942, 1859830)`; the same filter for a viewer in INR passes through unchanged. The search query builder (06) takes the bounds as `Money(amount, currency)` and calls this function. Checked on the 408 products and four viewer currencies (USD, JPY, GBP, EUR) over 122,400 product and range pairs per currency: the filter kept exactly the products whose displayed price was inside the range (0 missing, 0 extra); without the half-unit widening, JPY dropped 6 products whose displayed price was inside. Checked on the index with 18 random USD, JPY and GBP ranges: the `FT.SEARCH` count equalled the count of displayed prices in every case. This is exact for converted prices. A product with an explicit `product_prices` override in the viewer's currency can show a price slightly different from the converted price the filter used, so a filtered listing says "prices approximate in your currency" (the UI, 17/09); the response sets `"priceFilterApproximate": true` when the viewer currency differs from the catalog currency and a price bound is present.

First page (verified; `MAX 1000` is required, see below). Viewer in INR, `minPrice=100000` and `maxPrice=2000000` (₹1,000.00 to ₹20,000.00):

```
FT.AGGREGATE idx:products "@ancestorIds:{category\:018cc251\-f400\-794c\-aa0c\-5c9f6fe6990c} @price:[100000 2000000]"
  LOAD 1 @__key
  SORTBY 4 @price ASC @__key ASC MAX 1000
  WITHCURSOR COUNT 20 MAXIDLE 120000
```

(34 products under `/furniture`.) For a viewer in USD with `minPrice=1000` and `maxPrice=20000` the clause is `@price:[92942 1859830]` and 32 products match.

GLIDE reply: `[[{"__key": "product:...", "price": "399900"}, ...], <cursorId>]`. The sort field comes back with each row. The service then calls `JSON.MGET` with the card selector for the page's keys and drops rows whose `status` is no longer `active`.

Next page: `FT.CURSOR READ idx:products <cursorId>` returns `[[rows], <nextCursorId>]`; `0` means this was the last page and the server has already freed the cursor (verified: reading it again fails with `Cursor: not found, id: <id>`).

Sorts: `newest` (default, `@createdAt DESC`), `price_asc`, `price_desc`, `rating` (`@rating DESC`), each followed by `@__key ASC` so ties have a fixed order. Verified ordered for all four on 34 rows over two pages. **Price sorts use the base price in the catalog currency**, whatever the viewer's currency: conversion is monotonic, so the order is the same as the order of converted prices; a product with an override in the viewer's currency can sit one place off. The response returns the viewer's price, not the sort key.

**Why `FT.AGGREGATE` and not `FT.SEARCH ... WITHCURSOR`.** GLIDE 2.6.0 converts `FT.SEARCH` replies into `[total, {key: fields}]` and fails on a `WITHCURSOR` reply (`Response was of incompatible type ... not string compatible`), with or without `NOCONTENT`, on RESP3 and RESP2 (verified). `FT.AGGREGATE ... WITHCURSOR` and `FT.CURSOR READ` replies decode normally.

**Why `MAX 1000`.** Without `MAX`, `SORTBY` in `FT.AGGREGATE` keeps 10 rows, and the cursor stops after them (verified: 10 rows instead of 60, under both `search.emulate-release` settings). `MAX 1000` caps a listing at 1,000 products (50 pages of 20). A shopper who needs more refines the filters.

**Cursor lifetime.** A cursor is server state on the Valkey node. `search.cursor-max-idle-ms` defaults to 9223372036854775807 ms, so a cursor opened without `MAXIDLE` and never read to the end stays forever (verified: four such cursors were still open in `search_num_cursors` at the end of testing). The design:

- `valkey-state.conf` sets `search.cursor-max-idle-ms 300000`; it applies to cursors created after it is set.
- The service always passes `MAXIDLE 120000`. A `MAXIDLE` above the configured cap is an error (`MAXIDLE must be between 1 and 300000`, verified), not clamped.
- `search.cursor-max-count` (100000) bounds open cursors; the `api` rate limits (12) keep one client from opening many.
- v1 runs one standalone `valkey-state` node (ADR 0004), so every API pod reaches the cursor. With replicas or cluster mode, cursor reads must go to the node that created the cursor; GLIDE's default read-from-primary does that.

**API cursor.** The API returns `nextCursor = base64url(json({"v": 1, "c": <cursorId>, "o": <offset of next row>, "t": <total>, "h": <first 16 hex chars of sha256(normalised query + sort)>}))`. On the next request the service checks `h` against the request's own query and sort (`400 invalid_cursor` on mismatch), then calls `FT.CURSOR READ`. If the server cursor expired or was lost, it re-runs the query with `LIMIT <o> <limit>` instead (verified: under `search.emulate-release 1.3.0`, `LIMIT 10 5` next to `SORTBY ... MAX 1000` returns rows 11 to 15) and opens no new cursor; the response is then not a snapshot. The cursor is not signed: tampering can only change which public rows come back, and `o` is bounded to 0 to 999. This is the search-backed cursor form of conventions section 9; the `[sortValue, id]` keyset form is for PostgreSQL lists only, because Valkey Search cannot express "after this key among equal sort values".

A cursor page is a snapshot: archiving a product after page 1 still returned it on page 2 with its old price (verified). The card fields come from `JSON.MGET` at read time, so prices and status shown are current; rows that became inactive are dropped, so a page can hold fewer than `limit` rows.

### 3.3 HACKATHON.md examples this design does not copy

| HACKATHON.md (Challenge 2) | Problem | This design |
|----------------------------|---------|-------------|
| `JSON.SET <productId> $.inventory.quantity 138` ("Update inventory") | Writes the read model directly: PostgreSQL never sees it, the next projection or rebuild overwrites it, and it races the projector's version guard | Inventory changes go through PostgreSQL (Challenge 10); the read model has no `inventory`, and the API reads the available quantity from `stock:<productId>` |
| `ZADD category_products:...`, `SADD brand_products:...`, `ZADD price_index ...` | Hand-made secondary indexes duplicate `idx:products` and drift from it on every missed update | Filters run on `idx:products`; no secondary sets |
| `price: {amount: 89999}` and `price_index` "score = price in paise" (`8999900`) | The contract's `89999` meant ₹89,999 and its own "price in paise" comment meant `8999900`; the two disagree, and neither carries a currency (ADR 0016 section 1) | Minor units plus currency everywhere: `{"amount": 8999900, "currency": "INR"}`; the index holds the base price in the catalog currency's minor units, filters convert into it |
| `FT.SEARCH ... @categoryId:{<category>}` for a category listing | Products reference leaf categories; for a parent category it returns 0 (verified for `/furniture`, which has 60) | `@ancestorIds:{<category>}` |
| `FT.SEARCH ... SORTBY createdAt DESC WITHCURSOR COUNT 20` | GLIDE 2.6.0 cannot decode the reply; without `MAXIDLE` the cursor never expires (`search.cursor-max-idle-ms` defaults to the int64 maximum) | `FT.AGGREGATE ... SORTBY 4 @createdAt DESC @__key ASC MAX 1000 WITHCURSOR COUNT 20 MAXIDLE 120000` |
| `PHPATHSCAN category_tree 0 ...`: "follow the returned cursor until it is 0" | Correct, but the cursor is a string (`1:2f6675726e...`), not a number | Typed wrapper treats it as an opaque string |

## 4. API

All IDs are `domain:uuidv7` strings; a malformed or wrong-domain ID is `400 invalid_id`. Errors use `{"error","message","details"}`. Every read endpoint resolves the viewer context first (`platform/viewer.py`, 17/03: currency from `X-Currency` or `?currency=`, locale from `?locale=` or `Accept-Language`, ADR 0016 section 2) and answers in that currency and language. A `?currency=` that is not enabled, or has no fresh rate, is `400 unsupported_currency`; an unknown `?locale=` falls back along the chain of section 3.2.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/products` | none | `category`, `vendor`, `brand` (repeatable), `attr.color`, `attr.material` (repeatable), `minPrice`, `maxPrice` (minor units of the viewer's currency), `minRating`, `sort` (`newest`\|`price_asc`\|`price_desc`\|`rating`), `limit` 1 to 100 (default 20), `cursor` | `200 {"items":[card...],"nextCursor":"..."\|null,"total":34,"priceFilterApproximate":false}` | `400 invalid_id`, `400 invalid_filter` (`minPrice > maxPrice`, negative), `400 unsupported_filter`, `400 invalid_cursor`, `503 dependency_unavailable` |
| GET | `/api/products/:id` | none; vendors and admins also see their `draft` products | | `200` product contract without `embedding` and `priceOverrides`: `name`, `shortDescription`, `description`, `features` in the viewer's language, `price` in the viewer's currency, `priceBase` (base currency), `priceSource`, `locale` (the translation used), `inventory: {quantity}` from `stock:<productId>` (section 3.2), plus `breadcrumbs: [{id,name,path}]` root first with localised names | `404 not_found` (missing, archived, or draft for others) |
| GET | `/api/categories` | none | | `200 [{id,name,slug,icon,path,parentId,children:[...]}]` nested, ordered by `sortOrder` then `name` | `503` |
| GET | `/api/categories/:id/products` | none | as `/api/products` without `category` | as `/api/products`, plus `category: {id,name,path,breadcrumbs}` | `404 not_found` (unknown category), as above |
| GET | `/api/vendors/:id/products` | none | as `/api/products` without `vendor` | as `/api/products`, plus `vendor: {id,name,slug,logo,rating,verified}` | `404 not_found`, as above |
| POST | `/api/products` | session, role `vendor` or `admin`, CSRF | `{sku,name,slug?,description,shortDescription,features,categoryId,brandId,defaultLocale?,price:{amount,compareAt?},prices?:{"USD":{amount,compareAt?}},translations?:{"de":{name,shortDescription,description,features}},attributes,tags,status:"draft"\|"active",inventory:{quantity,warehouse},vendorId? (admin only)}`. `price` is in the catalog currency (minor units); `defaultLocale` defaults to `DEFAULT_LOCALE` and is the language of `name` and `description` | `201` product contract read from PostgreSQL (in the catalog currency and `defaultLocale`, with `prices` and `translations` echoed), `Location` header | `400 validation_error` (including `compareAt <= amount`, a translation for `defaultLocale`), `400 unsupported_locale`, `400 unsupported_currency` (a `prices` currency that is disabled or equals the catalog currency), `400 invalid_category`, `403 forbidden` (customer, or vendor passing another `vendorId`), `409 sku_taken` / `409 slug_taken` (unique violation) |
| PATCH | `/api/products/:id` | session, owning vendor or admin, CSRF; optional `If-Match: "<version>"` | any of `name, shortDescription, description, categoryId, price.amount, price.compareAt (null clears), prices, translations, attributes, tags, status`. `prices` and `translations` are maps from currency or locale to a value; `null` deletes the entry; entries not named stay. `defaultLocale` cannot change in v1 (it would swap the product's own text and force a re-embed) | `200` product contract read from PostgreSQL (catalog currency, `defaultLocale`), `ETag: "<version>"` | `400 validation_error`, `400 invalid_category`, `403 forbidden`, `404 not_found`, `409 version_conflict` |
| POST | `/api/products/:id/images` | owning vendor or admin, CSRF | `{contentType: "image/jpeg"\|"image/png"\|"image/webp", size: 1..5242880}` | `200 {uploadUrl, objectKey, expiresIn: 300, headers: {"Content-Type": ...}}` | `400 validation_error`, `403`, `404` |
| POST | `/api/products/:id/images/confirm` | owning vendor or admin, CSRF | `{objectKey, alt}` | `201` product contract read from PostgreSQL | `400 invalid_object_key` (not under `media/products/<productId>/`), `400 upload_missing` (HEAD 404), `400 upload_mismatch` (size, type or magic bytes differ), `403`, `404` |

Card (list item): `{id, name, slug, brand, price, priceBase, priceSource, ratings, image}`. `price` is `{amount, currency, compareAt}` in minor units of the viewer's currency (the override, else the converted base price; section 3.2), `priceBase` is the same shape in the base currency, `priceSource` is `base`, `override` or `converted`, and `image` is the URL of the first image (the projector orders the primary image first). When `priceSource` is `base` for a viewer who asked for another currency (no fresh rate), `price.currency` says which currency the number is in. `total` comes from `FT.SEARCH <query> LIMIT 0 0` (GLIDE reply `[n]`), sent with the first page in the same non-atomic GLIDE `Batch`; later pages repeat it from the cursor field `t`.

`GET /api/products/:id` and `GET /api/categories` send `Cache-Control: private, max-age=30` when the caller is signed in and `Cache-Control: public, max-age=30` otherwise, both with `Vary: Cookie, Accept-Language, X-Currency` and `Content-Language: <locale used>`, because the body depends on the viewer's language and currency and because product detail returns drafts to their vendor and admins. A shared cache (CloudFront) must key on the same headers and on `?currency=` and `?locale=`, or one shopper's currency is served to another (ci-cd and ADR 0011 own the cache policy; see the report of this change). Listings send `Cache-Control: no-store` because cursors point at server state.

`POST` accepts `status` `draft` or `active` only; `archived` is set by `PATCH` (soft delete, conventions section 10).

Write responses are not localised or converted: a vendor sees the product as stored (catalog currency, `defaultLocale`, `prices` and `translations` maps), because that is what they edit.

## 5. Flows

### 5.1 Create a product (vendor)

```mermaid
sequenceDiagram
  autonumber
  participant B as Vendor browser
  participant API as api
  participant PG as PostgreSQL
  participant R as relay
  participant P as projector
  participant V as valkey-state
  B->>API: POST /api/products (cookie, X-CSRF-Token)
  API->>API: session role vendor, vendorId = users.vendor_id, validate body
  API->>PG: BEGIN, INSERT products SELECT ... leaf category RETURNING id, version
  API->>PG: INSERT inventory, product_translations, product_prices
  API->>PG: INSERT outbox product.created changed name,description,translations,prices
  API->>PG: COMMIT
  API->>PG: SELECT projection row (read-your-writes)
  API-->>B: 201 product contract, Location /api/products/product:uuid
  R->>V: XADD events:product ... product.created
  P->>PG: SELECT projection row
  P->>V: EVALSHA project_json product:uuid version doc
  V-->>P: 1 (idx:products indexes it if status is active)
  P->>V: JSON.SET product_i18n:uuid and one product_lang:uuid document per search language
  P->>V: XADD jobs:embed (07)
```

### 5.2 Patch a product

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant PG as PostgreSQL
  participant P as projector
  participant V as valkey-state
  B->>API: PATCH /api/products/:id, If-Match "4"
  API->>PG: BEGIN, UPDATE products ... WHERE owner AND version = 4 RETURNING version, text_changed
  alt no row
    API->>PG: SELECT vendor_id, version
    API-->>B: 404, 403 or 409
  else updated
    API->>PG: INSERT outbox product.updated, COMMIT
    API-->>B: 200 product from PostgreSQL, ETag "5"
    P->>V: project_json product:uuid 5 doc
    P->>V: XADD jobs:embed only if text_changed
  end
```

### 5.3 Listing with a cursor

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant V as valkey-state
  B->>API: GET /api/categories/category:furniture/products?sort=price_asc with Accept-Language de and X-Currency USD
  API->>API: viewer context locale de, currency USD
  API->>V: JSON.GET category:uuid $.path (404 if nil)
  API->>V: Batch: FT.AGGREGATE ... WITHCURSOR COUNT 20 MAXIDLE 120000, FT.SEARCH ... LIMIT 0 0
  V-->>API: rows with __key, cursorId, total
  API->>V: Batch: JSON.MGET keys card selector, JSON.MGET i18n names, HGETALL fx:rates
  API-->>B: items with price in USD and names in German, total, nextCursor
  B->>API: GET ...?cursor=eyJ2Ijox...
  API->>V: FT.CURSOR READ idx:products cursorId
  alt cursor expired
    V-->>API: error Cursor not found
    API->>V: FT.AGGREGATE ... SORTBY ... MAX 1000 LIMIT offset 20
  end
  API->>V: Batch: JSON.MGET keys card selector, JSON.MGET i18n names, HGETALL fx:rates
  API-->>B: items, nextCursor or null
```

The cursor carries no currency or locale: the price filter was converted when the cursor was opened, and a client that changes currency between pages gets cards in the new currency from the same snapshot (the `h` check covers the query and sort, not the display currency).

### 5.4 Image upload

The flow follows ADR 0003. New uploads go to the assets bucket under `media/products/<productId>/<uuidv7>.<ext>` (conventions section 9).

```mermaid
sequenceDiagram
  autonumber
  participant B as Vendor browser
  participant API as api
  participant S3 as S3 or RustFS
  participant PG as PostgreSQL
  B->>API: POST /api/products/:id/images contentType, size
  API->>PG: SELECT vendor_id, version (owner check)
  API-->>B: presigned PUT url (300 s, signed Content-Type and Content-Length), objectKey
  B->>S3: PUT objectKey with the same Content-Type and Content-Length
  B->>API: POST /api/products/:id/images/confirm objectKey, alt
  API->>S3: HEAD objectKey, then GET Range bytes=0-11 (magic bytes)
  API->>PG: BEGIN, INSERT product_images ... UPDATE products RETURNING version, INSERT outbox, COMMIT
  API-->>B: 201 product with the new image URL
```

The presigned URL signs `content-length;content-type;host`. Verified against RustFS 1.0.7 with boto3 1.44.15: the matching upload returned 200, a different `Content-Type` 403, one extra byte 403; anonymous `GET` of the object 403. Presigned code (run):

```python
url = s3.generate_presigned_url(
    "put_object",
    Params={"Bucket": settings.s3_bucket_assets, "Key": object_key,
            "ContentType": content_type, "ContentLength": size},
    ExpiresIn=300,
)
```

The confirm step checks the first bytes because the declared `Content-Type` is the client's claim: JPEG starts `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WebP `RIFF....WEBP`. An object that fails the check is deleted and `400 upload_mismatch` is returned. Objects uploaded but never confirmed are deleted by a nightly CronJob, `assets-orphans`: it lists keys under `media/products/` older than 24 h and deletes those that no `product_images.object_key` references.

### 5.5 Moving the shipped images to the object store

The seed (00-platform/04) stores the shipped images with keys `assets/products/<file>`, without a leading `/`; the site bucket serves them, so they work without any move. `flask assets migrate-product-images` (issue 02-catalog/05) is an optional step that moves them into the assets bucket: it reads every `product_images` row whose `object_key` starts with `assets/products/`, uploads the file from `frontend/public/` + `object_key` to `media/products/<productId>/<uuidv7>.jpg`, updates `object_key`, bumps the product (`UPDATE products SET updated_at = now()`) and writes an outbox row, one product per transaction. A row already under `media/` is skipped, so the command can be re-run. The shipped files (770 in `abo/`, 84 in `abo-large/`, 9.6 MB) stay in the frontend build until every row points at `media/`.

### 5.6 Product status

```mermaid
stateDiagram-v2
  [*] --> draft: POST status draft
  [*] --> active: POST status active
  draft --> active: PATCH status active
  active --> draft: PATCH status draft
  active --> archived: PATCH status archived
  draft --> archived: PATCH status archived
  archived --> active: PATCH by admin
  note right of active: only active documents pass the index FILTER
```

Vendors cannot un-archive; admins can.

### 5.7 Seed data in the global model

`flask seed catalog` (00-platform/04) keeps the static catalog files unchanged (whole-rupee INR prices, 99 to 85,699) and writes them as base prices: `price_amount = rupees * 10^exponent` with `currency = CATALOG_CURRENCY` (`INR`, exponent 2, so `999` becomes `99900`; the largest price is `8569900`, far below 2^53). It reads the exponent from `currencies`, so the same code would seed a catalog in JPY (factor 1). `default_locale` is `en` for all 408 products, and it seeds no `product_prices` rows: every other currency is converted. Category names get translations in `category_translations` from `backend/seed/category_translations.json` (the 14 top-level and 34 leaf categories in `de`, `fr`, `ja`, `zh-Hans`; these are demo translations to be reviewed by a speaker of the language), so the language switch of the storefront changes the menu in the demo. Product translations are not seeded: the ABO dataset is English only. Tests that need translated products use `tests/fixtures/translations.json` (three real catalog products and one synthetic headphone product in `de`, `fr`, `zh`, `ja`, `ko`, `ar`, `hi`), shared with 06 and 07.

## 6. Consistency, concurrency and failure modes

| Case | Effect | Handling |
|------|--------|----------|
| API writes a nested path in the read model (`JSON.SET product:<id> $.price.amount ...`, as HACKATHON shows) | Bypasses PostgreSQL; lost on the next projection or rebuild; races with the projector's version guard | Not allowed. The `api` code path has no write access to `product:*` in tests (`test_api_never_writes_read_models` greps the blueprint for `JSON.SET`) |
| Read-your-writes | Listings lag the commit by relay + projector (target p99 under 1 s) | `POST`/`PATCH` responses read PostgreSQL; the frontend shows that response |
| Two PATCHes race | Last writer wins on each column | `If-Match` makes the second fail with `409 version_conflict`; without it, the later commit wins and both events project in version order |
| Category moved | `ancestorIds` and `categoryPath` of its products are stale | `flask projections rebuild product` after the category migration (v1 has no category API) |
| `valkey-state` down | Listings, detail, tree fail | `503 dependency_unavailable`; writes to PostgreSQL still work and are projected when Valkey returns |
| `valkey-cache` down | Category tree assembled on every request (about 50 commands in two round trips) | Cache errors count as misses (100 ms timeout) |
| PostgreSQL down | Writes fail with `503`; all reads keep working | `/healthz/write` fails, `/healthz/read` passes |
| Server cursor expired, lost on restart, or deleted | `FT.CURSOR READ` error `Cursor: not found` | Offset fallback (section 3.2) |
| A malformed value in a read model (for example a string price) | Under `search.emulate-release 1.3.0` the key is dropped from the index (verified: `hash_indexing_failures` rose, the product was not found) | The projector validates the document against the Pydantic contract before `JSON.SET`; alert on `hash_indexing_failures` increasing |
| Archived product still in an open cursor | Snapshot row | Dropped after `JSON.MGET` returns `status != active` |
| Index rebuilt with a new schema | Listings need the new index | Index versions, see 06 section 6 |
| `fx:rates` missing or a currency's rate older than 3 days (`FX_MAX_AGE_HOURS`) | Converted prices would be wrong or impossible | The currency is not offered (17/03 falls back to the country default or `DEFAULT_CURRENCY`); a card for a currency without a rate shows the base price with `priceSource: "base"`; alert `fx_rates_age_seconds` (17/02) |
| Translation missing for the viewer's locale | Name and text in another language | Locale chain exact → language → `defaultLocale`; `Content-Language` names the language actually used, `locale` in the detail response too |
| Product document lacks a card field (projector bug) | `JSON.MGET` returns a shorter array and every later field shifts | `cards()` checks the length and raises; the projector validates the document against the Pydantic contract, which lists all ten card fields |
| Vendor sets a USD override far from the converted price | Two shoppers in different currencies see inconsistent prices, and a price filter can disagree with the shown price | Accepted: overrides are the vendor's choice. The detail response shows `priceSource: "override"`; the filter note in section 3.2 applies |
| Rates change between two pages of one listing | The same product shows a different converted price on page 2 | Accepted; the order is by base price, so no product moves |

## 7. Security

- Authorization: `POST /api/products` requires role `vendor` or `admin`. A vendor's `vendor_id` comes from the session user (`users.vendor_id`), never from the body; a vendor passing `vendorId` gets `403`. `PATCH` and image endpoints check ownership inside the SQL `WHERE` clause, so there is no check-then-act gap.
- Draft products are visible only to their vendor and admins; the index `FILTER` keeps them out of listings and search.
- Input validation (Pydantic): `name` 1 to 300 characters, `description` up to 5,000, `tags` up to 20 of 1 to 40 characters without `,`, `attributes` up to 30 string values of up to 200 characters, `price.amount` and every `prices` amount an integer 0 to 10^11 (minor units), `prices` at most 20 currencies, each enabled and not the catalog currency, `translations` at most 40 locales, each in `ENABLED_LOCALES` and not `defaultLocale`, each translation `name` 1 to 300 characters, `description` up to 5,000, `features` up to 20 of up to 500 characters (limits count characters, not bytes; text is stored as typed after NFC normalisation and control-character removal, and output encoding is the client's job), `slug` `^[a-z0-9]+(-[a-z0-9]+)*$` (generated from the name when missing), `limit` 1 to 100. IDs through `ids.parse_id`.
- Query building: every filter value reaches Valkey Search as an escaped TAG value or an integer (06 section 7). The attack `brand=x} | @status:{archived}` matches nothing (verified, 0 results).
- Images: presigned `PUT` with signed `Content-Type` and `Content-Length` (5 MB cap), 5 minute expiry, key chosen by the server under `media/products/<productId>/`; magic-byte check on confirm. The bucket is private; browsers fetch through the CloudFront behaviour `/media/*` (OAC), which adds `X-Content-Type-Options: nosniff`.
- The response of `GET /api/products/:id` never includes `embedding`, `source`, vendor email or phone.
- Valkey ACL: covered by the `app-api` and `app-projector` roles in 00-platform section 7 (the only role definition); this feature needs keys `product:*`, `category:*`, `vendor:*`, `category_tree`, `stock:*` (read), `events:product` and `jobs:embed` on `valkey-state`, `cache:v1:categories:*` on `valkey-cache`, and no channels. The role line excludes `FT.DROPINDEX` and `FT.CREATE` by name, because they are in `@write @fast @search` and `-@dangerous -@admin` alone does not block them (06 section 7).

## 8. Observability

- Metrics: `catalog_price_source_total{source}` (`base`, `override`, `converted`; a rising `base` for non-catalog currencies means missing rates), `catalog_locale_fallback_total{wanted_language}` (which languages lack translations), `catalog_listing_seconds{route,sort}` histogram, `catalog_cursor_fallback_total` (expired cursor → offset), `catalog_rows_dropped_total{reason="inactive"}`, `search_open_cursors` (from `INFO search` `search_num_cursors`), `search_index_failures` (from `FT.INFO` `hash_indexing_failures`), `product_writes_total{op,result}`, `image_uploads_total{result}`.
- Logs: `product.created`, `product.updated` (product ID, actor user ID, changed fields, never values of `description`), `image.confirm_rejected` with the reason.
- Traces: spans `pg.product.write`, `valkey.ft.aggregate`, `valkey.ft.cursor_read`, `valkey.json.mget`, `s3.presign`, `s3.head`.
- Alerts: `fx_rates_age_seconds > 172800` (17/02; rates older than 3 days switch currencies off); `search_open_cursors > 10000`; `search_index_failures` increased in 10 minutes; projector lag (00-platform).

## 9. Test plan (TDD)

Write the tests in this order. Integration tests use `valkey/valkey-bundle:9.2-alpine` started with `search.emulate-release 1.3.0` and `search.cursor-max-idle-ms 300000`, `postgres:18` and `rustfs/rustfs:1.0.7`.

1. Unit: `filter_attrs({"color": "White, Black", "material": "Metal"}) == {"color": "white,black", "material": "metal"}`; drops values over 64 characters and duplicates.
2. Unit: `ancestor_ids` mapping returns API IDs, own category first, joined with `,`.
3. Unit: listing cursor encode/decode round trip; a cursor whose `h` does not match the query raises `InvalidCursor`; `o` outside 0 to 999 raises.
4. Unit: `parse_listing_params` rejects `minPrice > maxPrice`, unknown `attr.style`, `limit=0`, `limit=101`.
5. Integration (PG): `test_create_product_rejects_parent_category` (no row), `test_create_product_in_leaf_returns_version_1`.
6. Integration (PG): `test_vendor_cannot_patch_other_vendors_product`, `test_patch_with_stale_version_returns_no_row`, `test_patch_reports_text_changed` (price only `false`, name `true`).
7. Integration (PG): `test_first_confirmed_image_is_primary`, `test_concurrent_first_images_keep_one_primary`.
8. Integration (projector + Valkey): `test_product_read_model_matches_contract` (Pydantic), including `ancestorIds`, `categoryPath`, `filterAttrs`, no `source`, no `inventory`.
9. Unit: `test_image_url_has_one_slash`: `image_url("http://localhost:3000", "assets/products/abo/x.jpg") == "http://localhost:3000/assets/products/abo/x.jpg"` and the same for a `media/products/...` key; a key starting with `/` raises.
10. Integration: `test_product_detail_overlays_stock` (`inventory.quantity` equals `GET stock:<productId>`; `null` when the key is missing; PostgreSQL stopped).
11. Integration: `test_patch_price_reaches_read_model` within 1 s.
12. Integration: `test_breadcrumbs_deepest_first` (`PHPREFIXES ... WITHVALUES`), `test_three_level_tree_round_trip` (`/a/b/c/` builds a nested tree), `test_category_tree_scan_follows_string_cursor`, `test_sibling_slug_prefix_is_not_an_ancestor` (`/home-decor/rugs-runners/` does not list `/home-decor/rugs/`), `test_api_paths_have_no_trailing_slash`.
13. Integration: `test_parent_category_lists_descendants` (60 under `/furniture` with the shipped seed).
14. Integration: `test_listing_filters_price_brand_color_material_vendor`, each compared with a Python filter over `products.json`.
15. Integration: `test_cursor_pages_are_disjoint_and_complete` for all four sorts (union of pages = full result, no duplicates, ordered).
16. Integration: `test_sortby_without_max_stops_at_10` (guards the `MAX` requirement).
17. Integration: `test_expired_cursor_falls_back_to_offset` (cursor opened with `MAXIDLE 1000`, read after 1.5 s).
18. Integration: `test_pagination_is_stable_under_writes` (archive a page-2 product after page 1: it is dropped from page 2, nothing is duplicated).
19. Integration: `test_api_role_cannot_drop_index` (`NOPERM` for `FT.DROPINDEX`, `FT.CREATE`, `FT._DEBUG`).
20. Integration (RustFS): `test_presigned_put_rejects_other_content_type_and_size`, `test_confirm_rejects_wrong_magic_bytes`, `test_confirm_rejects_key_outside_product_prefix` (anything not under `media/products/<productId>/`).
21. Integration: `test_migrate_product_images_is_idempotent` (second run uploads 0 files).
22. Contract: every endpoint in section 4, success and error bodies, against Pydantic models; `GET /api/products/:id` has no `embedding` and no `priceOverrides`; `test_cache_control_private_when_signed_in` (`private` with a session, `public` without, `Vary: Cookie, Accept-Language, X-Currency` and `Content-Language` on both).
23. Unit (global): `test_viewer_price_agrees_with_money_price_for_viewer` (see section 3.2), `test_resolve_locale` (`pt-BR` → `pt-BR`, `pt`, default; `zh-TW` with only `zh-Hans` → default); `test_price_for_viewer_base_override_converted` (`89900` INR with `compareAt` `99900` → `{1560, 1733}` JPY converted; `967` USD converted; override `900` wins and `compareAt` is `null`; CHF without a rate → base with source `base`); `test_converted_compare_at_none_stays_none`.
24. Unit (global): `test_catalog_range_widens_by_half_a_unit`: `catalog_range(1000, 20000, "USD", "INR") == (92942, 1859830)`, the same viewer and catalog currency is unchanged, `lo=None` or `hi=None` stay open, a lower bound below the half unit clamps at 0.
25. Integration (global, Valkey): `test_price_filter_in_viewer_currency`: for 200 random USD, JPY, GBP and EUR ranges the `@price` filter count equals the count of products whose displayed price (`viewer_price`) is in the range (0 differences on the seed without overrides); a product with an override is the documented exception.
26. Integration (global, PG): `test_create_product_with_translations_and_prices` (rows, outbox `changed` lists `translations` and `prices`), `test_translation_for_default_locale_is_refused`, `test_price_override_rejects_unknown_currency_and_duplicate`, `test_patch_translations_and_prices_bumps_version_once`, `test_patch_null_deletes_translation_and_price`, `test_other_vendor_translation_patch_changes_nothing`.
27. Integration (global, projector): `test_product_i18n_projected_and_deleted_with_last_translation`, `test_category_i18n_projected_on_rename_in_one_locale`, `test_embedding_omitted_when_model_differs` (07), `test_every_card_field_present_in_every_document` (`defaultLocale`, `priceOverrides`, `price.compareAt` exist for all 408 seeded products).
28. Integration (global, Valkey): `test_cards_localised_and_priced` (the five viewer cases of section 3.2 with the fixtures: German + USD override, `zh-Hans` + JPY, `pt-BR` + EUR, `fr-CA` + INR, an unknown currency; archived and missing keys dropped), `test_card_field_missing_raises` (a document without `priceOverrides`), `test_detail_in_german_falls_back_to_default`, `test_category_tree_localised` (`/lighting/lamps` is `Lampen` in `de`; unchanged in `en`), `test_fx_rates_missing_returns_base_price`.
29. Integration (global): `test_seed_prices_are_minor_units` (`999` rupees seeded as `99900`, maximum `8569900`, all `currency = INR`, all `default_locale = en`), `test_seed_category_translations_cover_all_48_categories`.

## 10. Issue breakdown

See [`docs/issues/02-catalog/`](../../issues/02-catalog/):

1. [01-product-read-model](../../issues/02-catalog/01-product-read-model.md): projector mapping with `ancestorIds`, `categoryPath`, `filterAttrs`; category tree projection.
2. [02-catalog-read-api](../../issues/02-catalog/02-catalog-read-api.md): product detail with breadcrumbs, category tree.
3. [03-listings-with-cursors](../../issues/02-catalog/03-listings-with-cursors.md): `/api/products`, category and vendor listings, filters, cursor pagination.
4. [04-product-writes](../../issues/02-catalog/04-product-writes.md): `POST` and `PATCH` with ownership and outbox.
5. [05-product-images](../../issues/02-catalog/05-product-images.md): presigned uploads, confirm, image migration script.

## 11. Open questions

- Should a vendor be able to create brands, or only pick from `brands`? v1: pick only; admins add brands by migration.
- Should price sorting use the viewer's price when overrides exist? v1 sorts by the base price (section 3.2): one numeric field, and the order is right for every converted price. Sorting by an override would need one numeric field per currency (one more index version per enabled currency).
- Should `priceOverrides` appear in the vendor's read response as the default? v1 echoes them in write responses only; the vendor dashboard (not in scope) would list them.
