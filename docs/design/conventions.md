# Design conventions

Every design document, ADR and issue in `docs/` follows this file. When a feature document disagrees with this file, this file wins and the feature document is a bug.

The facts marked **verified** were run against the container images listed below on 2026-11-30. Everything else is a design decision, recorded in an ADR.

## 1. Versions

| Component | Version | Image or package | Notes |
|-----------|---------|------------------|-------|
| Python | 3.14 | `python:3.14-slim` (Debian) | GLIDE has no musl wheels, so no Alpine for Python images. 3.14 has `uuid.uuid7()` in the standard library. |
| Flask | 3.1.3 | `flask` | Application factory, one blueprint per feature. |
| Gunicorn | 27.0.1 | `gunicorn` | `gthread` worker class (verified present). |
| Valkey GLIDE (sync) | 2.6.0 | `valkey-glide-sync` | Import name `glide_sync`. Wheels: manylinux x86_64/aarch64 and macOS, CPython 3.9 to 3.14. |
| Pydantic | 2.14.4 | `pydantic`, `pydantic-settings` 2.16.3 | Request/response models and settings. |
| SQLAlchemy | 2.1.9 | `sqlalchemy` | Core + ORM, `psycopg` 3.3.9 driver (`postgresql+psycopg://`). |
| Alembic | 1.20.1 | `alembic` | Schema migrations. |
| boto3 | 1.44.15 | `boto3` | S3 API with `endpoint_url` for RustFS. |
| bcrypt | 5.0.0 | `bcrypt` | Raises `ValueError` for passwords over 72 bytes (verified). |
| falkordb (Python) | 1.8.2 | `falkordb` | Graph client for the recommendations graph. |
| fastembed | 0.9.1 | `fastembed` (onnxruntime 1.32.0) | `sentence-transformers/all-MiniLM-L6-v2`, 384 dimensions. aarch64 wheels exist for Python 3.14. |
| numpy | 2.5.5 | `numpy` | `float16` query vectors. |
| phonenumbers | 9.0.44 | `phonenumbers` | E.164 parsing and validation of phone numbers. |
| defusedxml | 0.7.1 | `defusedxml` | Parses the ECB FX feed without XML entity attacks. |
| fpdf2 | 2.9.0 | `fpdf2` | Invoice PDFs (feature 27), with Noto Sans, Noto Sans JP and Noto Sans Devanagari (OFL). Latest on PyPI 2026-12-16. |
| cryptography | 51.0.1 | `cryptography` | SNS message signature check for SES feedback (feature 25). Latest on PyPI 2026-12-16. |
| Mailpit | 1.35.1 | `axllent/mailpit:v1.35.1` | Local SMTP sink and UI for email (feature 25, ADR 0017). |
| httpx | 0.29.0 | `httpx` | LLM and OpenSearch-adjacent HTTP calls. |
| prometheus-client | 0.26.0 | `prometheus-client` | Multiprocess mode under Gunicorn. |
| OpenTelemetry SDK | 1.45.2 | `opentelemetry-sdk`, `opentelemetry-instrumentation-flask` 0.66b2, `opentelemetry-instrumentation-sqlalchemy` 0.66b2 | Traces. |
| opensearch-py | 3.2.0 | `opensearch-py` | Log forwarder. |
| pytest | 9.2.0 | `pytest`, `pytest-cov` 7.1.0, `hypothesis` 6.170.27 | Tests. |
| testcontainers | 4.15.0 | `testcontainers` | Integration tests start real containers. |
| ruff | 0.17.6 | `ruff` | Lint and format. |
| mypy | 2.4.1 | `mypy` | `--strict` on `src/`. |
| uv | 0.13.10 | `uv` | Lock file `backend/uv.lock`. |
| Valkey | 9.2.0 | `valkey/valkey-bundle:9.2-alpine` | Bundle modules: search 1.3.0 (`66304`), json 1.1.0 (`10100`), bf 1.0.1 (`10001`), ldap. Valkey 9.2.1 (2026-11-25, urgency moderate) fixes a crash when `PHGET` reads a large Path Hash during a forkless save; the bundle image still ships 9.2.0 on 2026-11-30. Until it ships 9.2.1, keep forkless snapshots off (defaults `forkless-infrastructure-enabled no`, `forkless-policy require-fork`, verified) and pin the image by digest (`valkey/valkey-bundle@sha256:005117314f1af146684ecf55ac3d0553135917048b2572f8d0c34e41007b6cb0` on 2026-11-30). |
| PostgreSQL | 18.7 | `postgres:18` | Native `uuidv7()` and `uuid_extract_timestamp()` (verified). |
| FalkorDB | 6.2.1 on Valkey 9.2.0 | `falkordb/falkordb:6.2.1-valkey` | Separate instance. Module `graph` version `60201` (verified). |
| RustFS | 1.0.7 | `rustfs/rustfs:1.0.7` | S3-compatible store for local development and CI. Amazon S3 in AWS. |
| k3s | v1.37.2+k3s1 | | Single-node cluster on EC2 Graviton (ARM64). |
| CloudNativePG | 1.30.2 | operator, `plugin-barman-cloud` 0.16.0 | PostgreSQL in k3s, backups to S3. |
| OpenSearch | 3.10.1 | `opensearchproject/opensearch:3.10.1` | Log store (Challenge 9). |
| Prometheus | 3.16.0 | `prom/prometheus:v3.16.0` | Scrapes `/metrics` (Challenge 8). |
| Grafana | 13.3.2 | `grafana/grafana:13.3.2` | Dashboards. |
| d3 | 7.9.2 | vendored in `docs/design/diagrams/d3.v7.min.js` | Interactive diagrams. |
| Mermaid CLI | 12.2.0 | `@mermaid-js/mermaid-cli` | Validates every mermaid block in CI. |

Pin exact versions in `backend/pyproject.toml` and `uv.lock`. Upgrade with a Dependabot PR, never inside a feature PR.

## 2. Architecture decisions

| Topic | Decision | ADR |
|-------|----------|-----|
| Backend | Python 3.14 + Flask modular monolith; separate process types from one image | [0001](adr/0001-python-flask-modular-monolith.md) |
| System of record | PostgreSQL 18 | [0002](adr/0002-postgresql-system-of-record.md) |
| Assets | S3 API: Amazon S3 in AWS, RustFS locally | [0003](adr/0003-s3-compatible-object-store.md) |
| Valkey deployment | Two instances: `valkey-state` (AOF, `noeviction`) and `valkey-cache` (`allkeys-lru`, no persistence) | [0004](adr/0004-valkey-instances-and-roles.md) |
| Valkey client | `valkey-glide-sync` 2.6.0, one client per process | [0005](adr/0005-valkey-glide-client.md) |
| PG to Valkey | Transactional outbox, Valkey Streams, version-guarded projections | [0006](adr/0006-outbox-streams-projections.md) |
| Search | One Valkey Search index over product read models (text, tags, numerics, vector) | [0007](adr/0007-search-read-model.md) |
| Graph | FalkorDB as a separate service for multi-hop recommendations | [0008](adr/0008-falkordb-recommendation-graph.md) |
| Large objects | `valkey-large-object` evaluated, not adopted in v1 | [0009](adr/0009-valkey-large-object-evaluation.md) |
| Background work | Valkey Streams queues, delayed jobs in a sorted set, Kubernetes CronJobs | [0010](adr/0010-queues-and-background-jobs.md) |
| Runtime | k3s on one EC2 Graviton instance; CloudFront in front | [0011](adr/0011-k3s-on-graviton-runtime.md) |
| CI/CD | GitHub Actions, OIDC to AWS, GHCR images, deploy through SSM | [0012](adr/0012-ci-cd-github-actions-oidc.md) |
| IDs, money, time | UUIDv7 in PG, `domain:uuidv7` in the API, integer rupees | [0013](adr/0013-ids-money-and-time.md) |
| Testing | TDD, test pyramid, real containers for integration tests | [0014](adr/0014-tdd-test-strategy.md) |
| Auth sessions | Opaque random token, hashed key in Valkey, cookie + CSRF | [0015](adr/0015-session-tokens.md) |
| Global commerce | Minor-unit money + currency, destination tax, multilingual search and embeddings, opt-in consent | [0016](adr/0016-global-commerce.md) |

## 3. Where data lives

The rule: **PostgreSQL owns every fact the business can't lose. Valkey holds state that is either derived from PostgreSQL (and can be rebuilt), short-lived, or approximate.** Objects (images, exports) live in the S3 store, and PostgreSQL holds their keys.

| Data | Owner | Valkey copy | Rebuild path |
|------|-------|-------------|--------------|
| Users, addresses, roles | PG | `user:<uuid>` JSON (no password hash, addresses, email or phone) | Projector rebuild |
| Products, categories, vendors, brands | PG | `product:<uuid>`, `category:<uuid>`, `vendor:<uuid>` JSON (the product document has no `inventory`; the API overlays available stock from `stock:<productId>`); `category_tree` Path Hash | Projector rebuild |
| Inventory on hand and reserved | PG | `stock:<productId>` available counter (admission gate) | Reconciler job |
| Coupons and redemptions | PG | `coupon:<CODE>` JSON, `coupon_uses:<CODE>` counter | Projector rebuild |
| Orders, order items, payments | PG | `order:<uuid>` JSON summary (no address, no payment data) | Projector rebuild |
| Ads (creatives, bids, budgets) | PG | `ad:<uuid>` JSON, `ads:category:<categoryId>` sorted sets | Projector rebuild |
| Ad spend, impressions, clicks | Valkey (daily counters), rolled up to PG nightly | | Not rebuilt; PG holds daily totals |
| Deliveries, status history | PG | `delivery:<trackingId>` JSON | Projector rebuild |
| Delivery location pings | Valkey stream while in transit, archived to PG on completion | | |
| Sessions, login attempts, rate limits | Valkey | | Not rebuilt (users sign in again) |
| Carts, guest carts, price locks | Valkey (`valkey-state`, AOF `everysec`) | | Not rebuilt; RPO 1 s |
| Trending, leaderboards, affinity, history, co-purchase | Valkey | | Rebuilt from `order_items` where possible (co-purchase, sales leaderboards) |
| Conversations (agent) | Valkey, 30 min TTL | | Not rebuilt |
| Notifications | Valkey stream per user (last 200), PG for durable ones (order status) | | |
| Logs buffer | Valkey stream `logs:app` | | Forwarded to OpenSearch |
| Product images, ad creatives, avatars | S3 store | | |

## 4. Identifiers

- PostgreSQL primary keys are `uuid` columns with `DEFAULT uuidv7()`. Never store the `domain:` prefix in PostgreSQL.
- The API and Valkey use `<domain>:<uuid>` strings, as HACKATHON.md specifies. The domains are `user`, `product`, `category`, `vendor`, `order`, `addr`, `ad`, `coupon`, `delivery`, `notification`, `payment`, and for M6 `review`, `deal`, `invoice`, `return`, `refund`, `sellerapp`, `subscriber`, `contact`.
- `backend/src/shop/ids.py` owns the conversion. `parse_id("product", s)` rejects a wrong domain, a malformed UUID, and any UUID whose version is not 7, with `400 invalid_id`.
- Python generates IDs only where the row doesn't exist yet in PostgreSQL (for example the outbox relay never does). Use `uuid.uuid7()` (Python 3.14) or let PostgreSQL default it.
- Coupon codes are upper-case `[A-Z0-9]{3,32}`; the Valkey key uses the code (`coupon:VALKEY10`), PostgreSQL has a unique index on `code`.
- Tracking IDs keep the HACKATHON format `DEL-<CITY>-<n>` for display; the PostgreSQL key is still a UUIDv7.
- Session tokens are not UUIDs. See section 8.

## 5. Money, tax, time, text (global: ADR 0016)

- Amounts are **integers in the minor unit of a currency** (`bigint` in PostgreSQL, JSON numbers in the API): `89900` with `"currency": "INR"` is ₹899.00, `1560` JPY is ¥1,560 (JPY has 0 decimals), `12345` KWD is 12.345 KWD (3 decimals). The exponent comes from `shop.currencies.exponent` (ISO 4217). Column names end in `_amount`; every amount column has `CHECK (x >= 0)` and a sibling `currency char(3) NOT NULL REFERENCES currencies` with **no default**. The API always sends the pair `{"amount", "currency"}`.
- The static catalog in `frontend/public/data/catalog/` still has whole-rupee INR prices (99 to 85,699). The catalog seed multiplies them by `10^exponent` (INR: 100). The base currency of the catalog is `CATALOG_CURRENCY` (`INR`).
- Conversion between currencies uses `fx_rates` (pivot EUR) with `Decimal` and rounds half up to the target minor unit. It is lossy (INR 899.00 to EUR and back gives INR 899.46), so orders store the converted unit prices and nothing converts back. Line total = converted unit price × quantity.
- Tax is destination based and may be inclusive or added (`tax_rates`). Taxable base = `subtotal - discount + shipping`. Inclusive: `tax = (base * bps + (10000 + bps) // 2) // (10000 + bps)`. Exclusive: `tax = (base * bps + 5000) // 10000`. Order total = `subtotal - discount + shipping + (tax if exclusive)`. For 18% inclusive this equals the earlier `(total * 18 + 59) // 118`.
- Percentage discounts round **down** to a minor unit: `discount = min(max_discount, subtotal * percent // 100)`. A coupon has a currency (`coupons.currency`); a cart in another currency can't use it (`422 coupon_currency_mismatch`).
- Store times as `timestamptz` in PostgreSQL. The API returns ISO 8601 UTC strings (`2025-05-22T09:15:00Z`) and, where Valkey Search sorts on time, an integer `...Ts` field with Unix seconds.
- Time-bucketed Valkey keys use UTC: minute bucket `<epoch_seconds // 60 * 60>`, hour bucket `<epoch_seconds // 3600 * 3600>`, date `YYYYMMDD`.
- Emails are compared lower-cased (`lower(email)` unique index). Valkey keys never contain an email or a phone number: use `sha256(lower(email))` hex.
- Phone numbers are stored in E.164 (`^\+[1-9][0-9]{6,14}$`), parsed with `phonenumbers` 9.0.44 using the address country as the default region. Names are free Unicode; `last_name` may be empty. Countries are ISO 3166-1 alpha-2, currencies ISO 4217, locales BCP 47 (`de`, `pt-BR`, `zh-Hans`).
- Viewer context (country, currency, locale) is resolved per request by `platform/viewer.py` (ADR 0016 section 2). The HTTP response cache key (`cache:v1:...`) includes currency, locale and country.

## 6. Valkey key naming

Placeholders in this repository's docs are written `<name>`. HACKATHON.md writes them as `{name}`, but in Valkey cluster mode braces mark a hash tag, so these docs don't use braces for placeholders. v1 runs Valkey standalone (ADR 0004), so no key needs a hash tag yet. Each feature document lists the keys that would need one in cluster mode.

Primary read models use the API ID as the key (`product:0192d4e6-...`). Derived keys are `<purpose>:<qualifier>[:<qualifier>]`. The registry below is authoritative; a feature that needs a new key adds it here in the same PR.

### `valkey-state` (AOF `everysec`, `noeviction`)

| Key | Type | TTL | Feature |
|-----|------|-----|---------|
| `user:<uuid>`, `product:<uuid>`, `category:<uuid>`, `vendor:<uuid>`, `order:<uuid>`, `ad:<uuid>`, `coupon:<CODE>`, `delivery:<trackingId>` | JSON read models with a `version` field | none | 00, 02, 03, 05, 10, 11 |
| `category_tree` | Path Hash, path = `/<slug>/<slug>/` (one trailing `/`, same reason as `ratelimit:rules`; the API strips it) | none | 02 |
| `product_i18n:<uuid>` | JSON `{ "<locale>": {name, shortDescription, description, features} }`, projected from `product_translations` | none | 02 |
| `category_i18n:<uuid>` | JSON `{ "<locale>": {name} }` | none | 02 |
| `product_<lang>:<uuid>` | Search document for language `<lang>` in `SEARCH_LANGUAGES` (translated and folded text plus the filter fields; no vector) | none | 06 |
| `idx:products_<lang>` | Search index on `product_<lang>:` with `LANGUAGE <lang>` (the default-locale index is `idx:products`) | | 06 |
| `fx:rates` | Hash `currency` → `per_pivot` (EUR pivot), plus fields `__asof` (the feed date, ISO) and `__synced` (time of the last successful sync, which the staleness rule uses); built as `fx:rates:new` and swapped in atomically; written by the `fx-sync` CronJob | none | 17 |
| `ref:currencies`, `ref:countries`, `ref:tax`, `ref:shipping` | JSON documents copied from the reference tables by the `ref-sync` CronJob; the API keeps them in process memory for 60 s | none | 17 |
| `idx:products` | Search index on `product:` | | 06, 07, 13, 14 |
| `idx:orders` | Search index on `order:` | | 08 |
| `session:<tokenHash>` | Hash, fields `userId csrf createdAt ip` | field TTL 24 h, sliding | 01 |
| `user_sessions:<userId>` | Hash, field = `<tokenHash>`, value = createdAt | field TTL 24 h, sliding (`HEXPIRE` with each `HGETEX` of the session) | 01 |
| `login_attempts:<emailHash>` | Counter | 15 min from first attempt | 01 |
| `cart:<ownerId>` | Hash: `<productId>` → qty, `price_lock:<productId>` → `<amount>` (field TTL 15 min, in the cart's currency), `coupon` → code, `currency` → ISO code (set with the first item); scripts `cart_upsert.lua`, `cart_requote.lua`, `cart_merge.lua` | 7 days, refreshed on write | 03 |
| `coupon_uses:<CODE>` | Counter | none | 03 |
| `stock:<productId>` | Counter (available units) | none | 10 |
| `lock:checkout:<userId>` | String (request ID) | 30 s | 10 |
| `idem:<userId>:<key>` | String | 24 h | 10 |
| `checkout:expiry` | Sorted set, score = deadline (Unix ms), member = orderId | none | 10 |
| `trending:<scope>:m5:<bucket>` / `trending:<scope>:h:<bucket>` | Sorted sets; scope = `global` or `cat:<categoryId>` | 2 h / 25 h | 04 |
| `lb:<board>:<YYYYMM>` | Sorted set leaderboards; revenue boards are in `REPORTING_CURRENCY` minor units | 400 days | 04 |
| `lb:vendor_sales:<YYYYMM>:<CUR>` | Sorted set, exact revenue per order currency | 400 days | 04 |
| `ads:category:<categoryId>`, `ads:keyword:<word>` | Sorted sets, score = bid | none | 05 |
| `ad_impressions:<adId>:<YYYYMMDD>`, `ad_clicks:...`, `ad_spend:...` | Counters | 48 h | 05 |
| `ad_freq:<viewerId>:<adId>:<YYYYMMDD>` | Counter; only with `personalization` consent | 24 h | 05 |
| `ad_token:<nonce>` | Hash, fields `imp click` (single-use impression/click proof) | 30 min | 05 |
| `metrics:orders:count:<minute>` / `metrics:orders:count:h:<hour>` | Counters | 24 h / 7 days | 08 |
| `metrics:revenue:<hour>`, `metrics:checkouts:<hour>` | Counters | 7 days | 08 |
| `metrics:buyers:<hour>`, `metrics:carts:<hour>` | HyperLogLog | 48 h | 08 |
| `metrics:latency:<minute>` | Hash (histogram buckets) | 24 h | 08 |
| `metrics:http:<class>:<minute>` | Counter | 24 h | 08 |
| `metrics:gauges` | Hash, field TTL 15 min | | 08 |
| `stock_reconcile` | Hash, field = productId, value = `<inventoryVersion>:<observedValue>` | field TTL 15 min | 10 |
| `active_users:<YYYYMMDD>:<HH>` | HyperLogLog | 48 h | 08 |
| `logs:app` | Stream, `MAXLEN ~ 100000` | none | 09 |
| `errors:h:<bucket>` | Sorted set | 25 h | 09 |
| `trace:<traceId>` | JSON | 1 h | 09 |
| `geo:warehouses`, `geo:agents`, `geo:drops` | Geo sets (drops never share a set with agents) | none | 11 |
| `geo:warehouses:new`, `delivery_zones:new` | Transient build targets, `RENAME`d over the live key | | 11 |
| `agents:online` | Hash, field TTL 30 s | | 11 |
| `delivery_zones` | Path Hash keyed by geohash prefix | none | 11 |
| `delivery:zone_countries` | Set of country codes that have delivery zones; built as `delivery:zone_countries:new`, then `RENAME`d | none | 11 |
| `geo:warehouses:<CC>` | Geo set of warehouses per country (11 uses it for the nearest-warehouse search in the destination country) | none | 11 |
| `delivery_track:<trackingId>` | Stream of location pings, `MAXLEN ~ 10000` | 7 days after delivery | 11 |
| `ratelimit:rules` | Path Hash; every path stored with one trailing `/` (`PHPREFIXES` matches bytes, so `/api/cart` would also match `/api/cartography`) | none | 12 |
| `staff_session:<sha256(token)>` | Hash `uid role csrf createdAt ip` (staff signed in through LDAP) | field TTL 8 h, slid | 18 |
| `staff_login_attempts:<sha256(uid)>` | Counter, `INCREX ... EX 900 ENX UBOUND 5` | 15 min | 18 |
| `lock:job:ldap-acl-sync` | String lock (`SET NX PX`) | 60 s | 18 |
| `rl:<subject>:<rulePath>:<windowStart>` | Counter (fixed window) | window | 12 |
| `rl:<subject>:<rulePath>:log` | Sorted set (sliding-window log) | window | 12 |
| `rl:<subject>:<rulePath>:tb` | Hash `tokens ts` (token bucket) | time to full + 1 s | 12 |
| `user_history:<userId>`, `session_history:<guestId>` | Lists (50 / 20); only with `personalization` consent | none / 30 min | 13 |
| `copurchase:<productId>` | Sorted set | none | 13 |
| `user_affinity:<userId>`, `user_purchased:<userId>` | Sorted sets (`user_affinity` only with `personalization` consent; `user_purchased` is the user's own order data and may hold the sentinel member `__none__`) | 90 days | 13 |
| `conversation:<conversationId>` | JSON | 30 min | 14 |
| `events:<aggregate>` | Outbox streams written by the relay (`product`, `category`, `vendor`, `brand`, `user`, `order`, `coupon`, `ad`, `delivery`, `inventory`, and for M6 `review`, `rating`, `deal`, `invoice`, `return`) | `MAXLEN ~ 1000000` | 00 |
| `events:interaction` | Stream written directly by the API (views, add-to-cart from the cart service); not an outbox stream | `MAXLEN ~ 1000000` | 04 |
| `jobs:<queue>`, `jobs:<queue>:dead` | Job streams | `MAXLEN ~ 100000` | 00 |
| `jobs:delayed` | Sorted set, score = run-at (Unix ms) | none | 00 |
| `notifications:<userId>` | Stream, `MAXLEN ~ 200`; `EXPIRE ... 7776000` after each `XADD` | 90 days | 00 |
| `notifications_read:<userId>` | String, last read stream ID | 90 days | 00 |
| `lock:job:<name>` | String (owner) | job timeout | 00 |
| `dedupe:<group>:<outboxId>` | String | 7 days | 00; used by the `trending`, `recs`, `analytics`, `stock`, `notify` and `privacy` groups for outbox events, never for `events:interaction` entries |
| `recs_seen:<viewerId>:<YYYYMMDD>` | Bloom filter (only with `personalization` consent), created and filled with `BF.INSERT ... CAPACITY 1000 ERROR 0.01 ITEMS ...` (`BF.RESERVE` fails on an existing filter) | 48 h | 13 |
| `reviews_top:<productId>` | JSON: rating summary and up to 5 published reviews per language (read by the agent's `get_reviews`) | none | 22, 14 |
| `review_helpful:<reviewId>`, `user_review_votes:<userId>` | Sets (one helpful vote per viewer) | none | 22 |
| `review_votes:dirty` | Set of review IDs whose vote count the `review-votes-rollup` CronJob writes to PG | none | 22 |
| `review_writes:<userId>:<YYYYMMDD>` | Counter, `INCREX ... EX ENX UBOUND` | 24 h | 22 |
| `wishlist:<ownerId>` | Sorted set, score = added at (Unix ms); guest wishlists merge on sign-in | none for users, 30 days for guests | 23 |
| `alerts:stock:<productId>` | Set of user IDs waiting for stock | none | 23 |
| `alerts:price:<productId>`, `alerts:user:<userId>` | Hashes (target price per user; the user's alerts) | none | 23 |
| `dedupe:alerts:<outboxId>:<userId>` | String | 7 days | 23 |
| `deal:<uuid>` | JSON read model with a `version` field | none | 24 |
| `deals:by_end`, `deals:product:<productId>` | Sorted sets, score = end / start (Unix ms) | none | 24 |
| `deal_left:<dealId>` | Counter of deal units left (`INCREX ... BYINT -n LBOUND 0`, released by `deal_release.lua`) | deal end + 1 day | 24 |
| `deal_user:<dealId>:<userId>` | Counter, per-user cap (`INCREX ... EX ENX UBOUND`) | deal end + 1 day | 24 |
| `deal_reconcile` | Hash, field TTL 15 min | | 24 |
| `email_token:<purpose>:<sha256(token)>` | String, JSON `{userId?, emailHash}` (single use, `GETDEL`) | 24 h verify / 30 min reset | 25 |
| `email_token_user:<purpose>:<userId or emailHash>` | String, the current token hash (a new token revokes the old one) | as the token | 25 |
| `pwreset_req:<emailHash>` | Counter, `INCREX ... EX 3600 ENX UBOUND 3` | 1 h | 25 |
| `email_resend:<userId>` | Counter | 1 h | 25 |
| `sns_msg:<MessageId>` | String (SNS redelivery dedupe) | 24 h | 25 |
| `lowstock_alerted:<productId>` | String | 24 h | 28 |
| `newsletter_confirm_sent:<emailHash>` | String | 10 min | 29 |
| `newsletter_sends:<emailHash>:<YYYYMMDD>`, `contact_sends:<emailHash>:<YYYYMMDD>` | Counters, `INCREX ... UBOUND 3` / `UBOUND 5` | 24 h | 29 |
| `contact_dedupe:<sha256(emailHash + subject + body)>` | String (message ID) | 10 min | 29 |

Pub/Sub channels (not keys): `notify:<userId>`, `delivery:location:<trackingId>`.

### `valkey-cache` (`allkeys-lru`, no persistence)

| Key | Type | TTL | Feature |
|-----|------|-----|---------|
| `cache:v1:<route>:<sha256(query + currency + locale + country)>` | String (JSON response). Exception: when the cached value is in catalog-currency minor units and the API converts it after the cache read (`recs-np`, `recs-similar`, `recs:feed`), currency, locale and country are left out of the key | 10 to 300 s | 02, 04, 05, 06, 13 |
| `cache:v1:recs-np:<sha256(productId + categoryId)>` | String (JSON), non-personalized feed | 60 s | 13 |
| `emb:<model>:<sha256(text)>` | String (float16 bytes); `<model>` is `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`; the text is NFKC, trimmed, `casefold()`ed, whitespace collapsed | 24 h | 07, 14 |
| `agent_cache:<sha256(tool + args + locale + currency + country)>` | String (JSON) | 300 s | 14 |
| `semcache:<sha256(model + "\n" + ctx + "\n" + question)>` | Hash `model ctx scope answer embedding`, where `ctx` is `locale:currency:country` | 1 h | 14 |
| `idx:semcache` | Search index on `semcache:` | | 14 |
| `recs:feed:<viewerId>` | String (JSON) | 60 s | 13 |
| `cache:v1:reviews:<hash>`, `cache:v1:deals:<hash>`, `cache:v1:vendors:<hash>` | String (JSON), same rules as the `cache:v1:<route>` row | 60 s | 22, 24, 28 |

Losing `valkey-cache` must never change a business result, only latency.

## 7. Verified Valkey command forms

Use these forms. They were run against `valkey/valkey-bundle:9.2-alpine` through `glide_sync` 2.6.0 or `valkey-cli`.

| Command | Form | Reply |
|---------|------|-------|
| `INCREX` | `INCREX key EX 900 ENX UBOUND 5`, `INCREX key BYINT -2 LBOUND 0` | `[value, change]`: the second element is the increment actually applied (`[7, -3]`, `[v, 500]` for `BYINT 500`), `0` when a bound blocked it. On a **missing** key, `INCREX ... BYINT -1 LBOUND 0` returns `[0, 0]` and creates nothing, so an unseeded stock gate looks sold out: seed it from PostgreSQL first (verified) |
| `HSETEX` | `HSETEX key EX 86400 FIELDS 2 f1 v1 f2 v2` | `1` |
| `HGETEX` | `HGETEX key EX 86400 FIELDS n f1 ... fn` | Values. **Only the listed fields get the new TTL**: list every field that must stay alive |
| `HLEN` | | Expired fields are not counted |
| `SET ... IFEQ` / `IFNE` | `SET k v2 IFEQ v1` | `OK`, or nil when the condition fails |
| `DELEX` | `DELEX key IFEQ value` | `1` deleted, `0` not |
| `EXEC IFEQ` | `MULTI ... EXEC IFEQ key value` | nil when the condition fails. **Not usable on a shared GLIDE client** (section 9) |
| `XACKDEL` | `XACKDEL key group ACKED IDS 1 <id>` | per ID: `1` deleted, `2` acked and kept, `-1` not pending |
| `XINFO GROUPS` | `lag` counts entries not yet delivered; delivered-but-unacknowledged entries are in `pending`. Backlog alerts use `lag + pending` (verified) | |
| `JSON.SET` / `JSON.MERGE` on a missing key | `JSON.SET key $.a.b ...` errors; `JSON.MERGE key $ '{...}'` creates the document (verified) | |
| `GEOHASH` | 11 characters; differs from standard geohash libraries from character 8 near cell edges and at 10 to 11. Zone prefixes are at most 7 characters (`delivery_zones` CHECK) | |
| `XADD ... MAXLEN ~ n` | 9.2 has no `ACKED`/`KEEPREF` trim mode on `XADD`/`XTRIM` (verified with `COMMAND DOCS`) | Trimming can drop entries a lagging group has not read; monitor `XINFO GROUPS` `lag` |
| `PHSET` / `PHPREFIXES` / `PHPATHSCAN` / `PHPATHCOUNT` | as in HACKATHON.md Challenges 2, 11, 12 | |
| `HOTKEYS GET` | after `CONFIG SET hotkeys-top-k <n>` (set it in `valkey.conf` at deploy time) | key, db, estimated QPS. The command is in `@admin`: grant `+hotkeys\|get` explicitly to the user that exports metrics (verified `NOPERM` otherwise) |
| `JSON.MERGE` | `JSON.MERGE key $ '{"a":null}'` | RFC 7396 merge; `null` deletes a field |
| `BF.RESERVE` / `BF.ADD` / `BF.EXISTS` / `BF.MEXISTS` / `BF.INSERT` | `BF.RESERVE key 0.01 1000`, `BF.INSERT key CAPACITY n ERROR e ITEMS ...` | |
| Lua | `server.call(...)` works; `JSON.GET key '$.x'` returns a JSON array string, decode with `cjson.decode` | |
| `FT.CREATE` | `FILTER "@status == 'active'"`, `SCORE_FIELD $.popularity`, `LANGUAGE ENGLISH`; one index may hold TEXT, TAG, NUMERIC and a `VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE` field | A document without the vector path is still indexed (verified) |
| `FT.INFO` | fields `num_docs`, `hash_indexing_failures`, `filter_rejected_keys`, `backfill_in_progress`, `state` (`ready`) | |
| `FT.HYBRID` | `SEARCH "<query>" VSIM @embedding $v KNN 2 K <k> COMBINE RRF 4 CONSTANT 60 YIELD_SCORE_AS rrf LOAD 2 @__key @name LIMIT 0 <n> PARAMS 2 v <bytes>` | rows of `__key`, `rrf`, loaded fields |
| `FT.SEARCH` vector range | `"@embedding:[VECTOR_RANGE 0.2 $v]=>{$YIELD_DISTANCE_AS: dist}" ... SORTBY dist DIALECT 2` | |
| `PHPREFIXES` | byte-prefix match, not path segments: `/api/cart` matches `/api/cartography` (verified). Store and look up paths with a trailing `/` | |
| GLIDE `custom_command` | arguments must be `str` or `bytes`; an `int` raises `TypeError: Unsupported argument type` (verified). Wrappers convert numbers with `str()` | |
| `FT.HYBRID` filters | a `VSIM ... FILTER` filters only the vector arm and a `SEARCH` clause only the keyword arm: put the same filter in **both** arms. Add `WINDOW` so that products found by both arms rank first (feature 07). Both `FILTER "<expr>"` and the counted `FILTER 3 "<expr>" POLICY ADHOC\|BATCHES` forms are accepted | |
| `FT.CREATE ... FILTER` | the filtered field must be in the `SCHEMA` | |
| `FT.SEARCH ... WITHCURSOR` | GLIDE 2.6.0 can't decode the reply (`RequestError: Array inside map must contain exactly two elements`, verified). Use `FT.AGGREGATE ... WITHCURSOR COUNT n MAXIDLE ms`, which decodes, and always set `MAXIDLE` | |
| `FT.AGGREGATE ... SORTBY` | without `MAX` it returns 10 rows; `LOAD` only accepts indexed fields (fetch other fields with `JSON.MGET` and a union selector such as `'$["id","name"]'`) | |
| `FT.SEARCH ... SORTBY` + `LIMIT` offsets | rows are lost across pages when sort values tie (397 of 408 products by price). Sorted listings use `FT.AGGREGATE` with the key as a tie-breaker | |
| `FT.ALIASADD` / `FT.ALTER` | not available in Search 1.3 (verified). Use versioned index names | |
| `JSON.ARRTRIM` | negative indexes empty the array; compute positive indexes | |
| Lua `cjson` | encodes an empty table `[]` as `{}`; avoid round-tripping empty arrays through Lua | |
| `FLUSHALL` | drops search indexes too (verified). Test fixtures recreate indexes after it | |
| ACL rule order | Rules apply left to right: `+info +hotkeys\|get -@dangerous` removes both grants again; write `-@dangerous ... +info +hotkeys\|get` (verified) | |
| ACL roles + Search | `FT.SEARCH` works for a user whose key patterns come only from a role. `FT.CREATE` from that user fails with `The user does not have permission to access the key prefix`; it succeeds once the user itself has a matching `~pattern` (verified). Indexes are created by the `ops` user. | |

Things HACKATHON.md shows that the backend must **not** copy as-is:

1. `HGETEX session:{token} EX 86400 FIELDS 1 userId` slides only `userId`; `csrf` and `ip` would still expire 24 h after login. Refresh every field (Challenge 1 doc).
2. `EXPIRE errors:24h 86400` after every `ZINCRBY` keeps the set forever and never forgets old errors. Use hourly buckets and `ZUNION` (Challenge 9 doc).
3. `EXPIRE trending:global:1h 3600` drops the whole window at once instead of sliding. Use time buckets (Challenge 4 doc).
4. `ZUNIONSTORE recommendations:{userId} 3 user_affinity:{userId} trending:global:24h copurchase:{p}` mixes category IDs (affinity members) with product IDs. Use affinity to choose category trending sets, then union product sets only (Challenge 13 doc).
5. The cancel example `MULTI; SET order_status...; INCREX stock:{productId}...; EXEC IFEQ order_status...` touches keys of two entities, which breaks in cluster mode. The design makes PostgreSQL decide the order state and only the winner releases stock (Challenge 10 doc).

## 8. Security defaults

- Bind every datastore to the cluster network only. No `NodePort`, no `hostPort`, no public `LoadBalancer` for Valkey, PostgreSQL, FalkorDB, RustFS, OpenSearch or Prometheus.
- Valkey ACL: `default` user disabled; one user per process type (`api`, `realtime`, `worker`, `projector`) holding an `ACL SETROLE` role, plus an `ops` user for migrations and `FT.CREATE`. No application user gets `@dangerous` or `@admin`, and every application role also removes `-ft.dropindex -ft.create -ft._debug -ft.internal_update`: `FT.DROPINDEX` and `FT.CREATE` are only in `@write @search` (verified), so `-@dangerous` alone lets the `api` user drop the index. Passwords come from Kubernetes Secrets, locally from `.env` (gitignored), with `.env.example` holding placeholders.
- Session token: `secrets.token_urlsafe(32)` (256 bits). The Valkey key holds `sha256(token)` so a memory dump or `MONITOR` output can't be replayed as a cookie. Cookie `__Host-session; Secure; HttpOnly; SameSite=Lax; Path=/`.
- CSRF: unsafe methods (`POST`, `PUT`, `PATCH`, `DELETE`) with a session cookie require `X-CSRF-Token` equal to the session's `csrf` field (`hmac.compare_digest`).
- Passwords: bcrypt cost 12. Accept 12 to 128 characters whose UTF-8 encoding is at most 72 bytes; reject longer input with `400 password_too_long` rather than truncating.
- Parameterized SQL only (SQLAlchemy bound parameters). Never format user input into Valkey Search queries: escape TAG values and TEXT terms with `escape_tag` / `escape_text` in `search/query.py` (feature 06) (characters `,.<>{}[]"':;!@#$%^&*()-+=~/\|?` and space, the punctuation list reported by `FT.INFO`).
- Logs never contain passwords, session tokens, CSRF tokens, full emails, card or UPI data, or precise locations. The log formatter masks the fields in `REDACT_FIELDS` (list in [09-observability](features/09-observability.md) section 7, including `lat` and `lng`).
- Staff routes read only the `__Host-staff` cookie and authorize with `require_staff(permission)` (feature 21); every staff write inserts a `shop.staff_audit_log` row in the same transaction.
- Email tokens (feature 25) are `secrets.token_urlsafe(32)`, stored only as `sha256(token)`, single use; `forgot password` answers the same way whether or not the account exists.
- Object store buckets are private. Images reach browsers through CloudFront (Origin Access Control) or presigned URLs with a 5 minute expiry.

## 9. Backend code conventions

```
backend/
  pyproject.toml          # uv project, Python 3.14
  uv.lock
  alembic.ini
  migrations/             # Alembic revisions
  src/shop/
    app.py                # create_app(settings) -> Flask
    settings.py           # pydantic-settings, reads env and .env
    ids.py  money.py  errors.py  pagination.py
    clients/              # valkey.py (state + cache), pg.py, s3.py, falkor.py, llm.py, embed.py
    platform/             # outbox.py, projector.py, queue.py, scheduler.py, notify.py, scripts/*.lua
    features/<name>/      # api.py (blueprint), service.py, repo.py, keys.py, models.py
    workers/              # entry points: projector, jobs, relay, log_forwarder
  tests/
    unit/  integration/  contract/  conftest.py
```

- **One GLIDE client per process and per Valkey instance**, created lazily on first use after Gunicorn forks (`post_fork` hook or first request). Never create clients at import time and never run Gunicorn with `--preload` while a client exists. The sync client is safe to share between `gthread` threads (verified: 16 threads x 500 `INCR` = 8000).
- **No blocking commands on the shared client.** `XREADGROUP ... BLOCK`, `BLPOP` and `BZPOPMIN` hold GLIDE's multiplexed connection: a `GET` from another thread waited 1.84 s behind `BLOCK 2000` (verified). Use a dedicated client for blocking reads, with `request_timeout` greater than the `BLOCK` time.
- **No `MULTI` through `custom_command` on a shared client**: other threads' commands would be queued into the transaction. Use a single command (`INCREX`, `SET IFEQ`, `DELEX`), a GLIDE `Batch(is_atomic=True)` (no conditions), or a Lua script through `Script` + `invoke_script(script, keys=[...], args=[...])` (verified). Lua scripts live in `platform/scripts/*.lua` and declare every key in `KEYS`.
- Valkey 9.2 commands GLIDE has no method for (`INCREX`, `DELEX`, `PH*`, `HOTKEYS`, `XACKDEL`, `JSON.MERGE`, `HSETEX`, `HGETEX` with `FIELDS`) go through `client.custom_command([...])` wrapped in a typed function in `clients/valkey.py`. Each wrapper has an integration test.
- GLIDE returns `bytes`. Wrappers decode to `str` at the boundary.
- Pub/Sub (realtime process): create the client with `pubsub_subscriptions=PubSubSubscriptions(channels_and_patterns={PubSubChannelModes.Exact: set()}, callback=dispatch, context=None)`, then `subscribe({"notify:<userId>"})` / `unsubscribe(...)` per SSE connection; `dispatch` puts each message on that connection's `queue.Queue`. GLIDE's `publish(message, channel)` takes the **message first** (verified).
- Every Valkey call has a timeout (`request_timeout=250` ms for `valkey-state`, `100` ms for `valkey-cache`). Cache failures are logged and treated as misses.
- Errors use the HACKATHON format `{"error": "<code>", "message": "...", "details": {}}`; codes are `snake_case`. `errors.py` maps exceptions to status codes.
- Pagination: opaque cursor, `limit` 1 to 100, default 20. PostgreSQL-backed lists use `base64url(json([sortValue, id]))` (keyset). Search-backed lists use `base64url(json({v, c, o, t, h}))`: format version, the server cursor ID from `FT.AGGREGATE ... WITHCURSOR ... MAXIDLE`, an offset fallback for when that cursor has expired, a timestamp and a hash of the query. Valkey Search can't express a `[sortValue, id]` keyset.
- Public image URLs are `ASSETS_BASE_URL + "/" + object_key`. `ASSETS_BASE_URL` is the site origin with no path. New uploads use keys `media/...` in the assets bucket (CloudFront `/media/*`); seeded legacy images keep `assets/products/<file>` (no leading slash) in the site bucket (ADR 0003).
- Trace context: requests that arrive through CloudFront (valid `X-Origin-Verify`) always start a new trace; a client `traceparent` is only recorded as the span attribute `client.traceparent`. Only internal callers may continue a trace. Never use a trace ID as a uniqueness key (rate-limit log members and request IDs are `uuid.uuid4().hex`).
- Every response carries `X-Trace-Id` (Challenge 9) and, on rate-limited routes, the `X-RateLimit-*` headers (Challenge 12).
- Global settings: `CATALOG_CURRENCY` (`INR` for the seed), `DEFAULT_CURRENCY` (`USD`), `REPORTING_CURRENCY` (`EUR`), `DEFAULT_LOCALE` (`en`), `ENABLED_LOCALES` (comma list, launch value `en,es`), `SEARCH_LANGUAGES` (comma list, launch value `en,es`; the first is the default-locale index), `EMBED_MODEL` (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`), `FX_PROVIDER` (`ecb`), `FX_MAX_AGE_HOURS` (72), `ORDER_RETENTION_YEARS` (7), `CONSENT_POLICY_VERSION`.
- Settings come from environment variables; `.env` locally. Names: `DATABASE_URL`, `VALKEY_STATE_URL` (alias `VALKEY_URL`), `VALKEY_CACHE_URL`, `VALKEY_<USER>_PASSWORD` for `OPS`, `API`, `REALTIME`, `WORKER`, `PROJECTOR`, `METRICS`, `SHOP_ROUTES` (`api` or `realtime`), `PROMETHEUS_MULTIPROC_DIR`, `FASTEMBED_CACHE_PATH`, `MOCK_WEBHOOK_SECRET`, `DELIVERY_AVG_SPEED_KMH` (default 20), `DELIVERY_HANDLING_SECONDS`, `FALKORDB_URL`, `S3_ENDPOINT_URL`, `S3_BUCKET_ASSETS`, `OPENSEARCH_URL`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, `EMBED_MODEL`, `SESSION_COOKIE_SECURE`, `ORIGIN_VERIFY_SECRET` (value CloudFront sends in `X-Origin-Verify`, ADR 0011), `SEMCACHE_MAX_DISTANCE` (default `0.01`, calibrated with the multilingual model: 0.08 hit 10 of 19 different-intent pairs, 0.01 hit none; it now catches case, punctuation and spacing variants, feature 14), `ADS_TOKEN_SECRET`, `ASSETS_BASE_URL`, `SEARCH_INDEX` (default `idx:products`; versioned on schema change, ADR 0007). M6 adds `PUBLIC_BASE_URL`, `APP_ENV`, `STAFF_ALLOWED_CIDRS`, `STAFF_AUDIT_RETENTION_DAYS` (730), `EMAIL_PROVIDER` (`ses` or `smtp`), `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_TLS`, `SES_REGION`, `SES_CONFIGURATION_SET`, `SES_FEEDBACK_TOPIC_ARN`, `FORGOT_MIN_RESPONSE_MS` (300), `PASSWORD_RESET_TTL_SECONDS` (1800), `KYC_PROVIDER`, `SELLER_TERMS_VERSION`, `NEWSLETTER_UNSUBSCRIBE_SECRET`, `NEWSLETTER_UNSUBSCRIBE_SECRET_PREVIOUS`, `CONTACT_RETENTION_DAYS` (365), `SUPPORT_REPLY_TO`.
- Viewer identity (`platform/viewer.py`): `viewerId` is `user:<uuid>` for a signed-in user, otherwise `guest:<guestId>` from the cookie `__Host-guest` (`secrets.token_urlsafe(16)`, `Secure; HttpOnly; SameSite=Lax; Path=/`, 30 days). The guest cart (`cart:guest:<guestId>`), guest history and ad frequency caps all use it.
- `EXPIREAT` with a time in the past deletes the key: bucket writers skip events whose bucket has already expired.

## 10. PostgreSQL conventions

- One schema, `shop`. Tables are plural `snake_case`.
- Every entity table has `id uuid PRIMARY KEY DEFAULT uuidv7()`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`, `version bigint NOT NULL DEFAULT 1`.
- The trigger `shop.touch_row()` sets `updated_at = now()` and `version = OLD.version + 1` on every `UPDATE`. Projections compare `version`.
- Status columns are `text` with a `CHECK (status IN (...))` constraint, not PostgreSQL enums, so adding a value is a one-line migration.
- Foreign keys are indexed. Deletes of catalog rows are soft (`status = 'archived'`).
- Every write that other components must see inserts an `shop.outbox` row **in the same transaction** (ADR 0006).
- Migrations are forward-only Alembic revisions, each reversible in development (`downgrade`) but never downgraded in production. Each migration PR includes a test that runs `alembic upgrade head` on an empty `postgres:18` container.

## 11. Testing conventions (TDD)

Each issue lists its tests before its implementation tasks. The pull request that closes an issue shows the tests failing first (a commit with only tests, or the CI log of that commit), then passing.

| Layer | Tool | Runs against | Budget |
|-------|------|--------------|--------|
| Unit | pytest, hypothesis | Pure functions, fakes | Whole suite under 20 s |
| Integration | pytest + testcontainers | `valkey/valkey-bundle:9.2-alpine`, `postgres:18`, `rustfs/rustfs:1.0.7`, `falkordb/falkordb:6.2.1-valkey` | Under 5 min |
| Contract | pytest | Flask test client; responses validated against Pydantic models and the HACKATHON JSON contracts | Under 1 min |
| Concurrency | pytest + threads | Real containers; for example 50 checkouts racing for 10 units | Part of integration |
| Frontend | Jest, React Testing Library | `frontend/` | Existing suite |
| Smoke | `scripts/smoke.sh` (gum) | Deployed environment | After each deploy |

- Containers start once per test session; each test runs `FLUSHALL` on Valkey (which also drops indexes, so the fixture recreates them) and runs inside a PostgreSQL transaction that is rolled back.
- No mocks for Valkey or PostgreSQL in integration tests. Mock only third parties: payment provider, LLM, OpenSearch (integration tests for the forwarder use the real OpenSearch image in a nightly job).
- Coverage gate: 85% lines on `src/shop`, enforced in CI.
- Test names state the behaviour: `test_login_is_rejected_after_five_attempts_within_15_minutes`.

## 12. Issue drafts

Issue drafts live in `docs/issues/<NN>-<feature>/<NN>-<slug>.md`, one file per GitHub issue:

```markdown
---
title: "[Auth] Sessions: create, validate with sliding TTL, logout"
labels: [backend, feature:auth, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/03-valkey-clients"]
estimate: 3
start: 2026-12-21
due: 2026-12-23
---
## Context
## Tests to write first (red)
## Implementation (green)
## Acceptance criteria
## Out of scope
```

`estimate` (working days), `start` and `due` are written by `scripts/plan-schedule.sh` ([critical-path.md](critical-path.md)); edit `estimate` by hand when the default guess (tests / 3 + implementation steps / 4, between 1 and 5 days) is wrong, then re-run the script. `scripts/create-issues.sh` reads these files and creates the issues with `gh issue create`, adding the schedule to the body and the latest `due` of each milestone as its due date. It is a dry run unless called with `--apply`.

## 13. Diagrams

- Every ADR and feature document has at least one mermaid diagram in the Markdown. CI renders each block with Mermaid CLI 12.2.0 and fails on a syntax error.
- `docs/design/diagrams/index.html` renders the same decisions as interactive d3 v7 diagrams from `diagrams.json`. Open it from a local web server (`python3 -m http.server -d docs/design/diagrams`), because browsers block `fetch` from `file://`.
