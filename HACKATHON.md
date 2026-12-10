# Hackathon Challenge Areas

This document provides a detailed technical breakdown of each challenge area for the **Build Beyond Limits** hackathon. Each section describes the subsystem, the Valkey data structures and modules to use, expected API contracts, and implementation guidance.

This guide targets **Valkey 9.2** and **Valkey Search 1.3**. Both ship in the [valkey-bundle](https://github.com/valkey-io/valkey-bundle) Docker image, together with JSON and Bloom:

```bash
docker run -d --name valkey -p 127.0.0.1:6379:6379 valkey/valkey-bundle:9.2-alpine
```

The port is published on `127.0.0.1` only. The image has no password by default, so don't publish it on all interfaces.

Check the versions:

```bash
docker exec valkey valkey-cli INFO server | grep valkey_version   # valkey_version:9.2.x
docker exec valkey valkey-cli MODULE LIST                         # search ver 66304 = 1.3.0
```

`MODULE LIST` reports versions as `major*65536 + minor*256 + patch`, so `66304` is Search 1.3.0.

> **Amounts and tax.** The examples below use whole Indian rupees with GST included, to stay readable. The reference backend is global ([ADR 0016](docs/design/adr/0016-global-commerce.md)): amounts are integers in the currency's minor unit with a currency code (₹899 is `89900` INR), tax is chosen by destination.

> **Reference backend design.** This guide keeps every entity in Valkey so each challenge works on its own. The reference backend in [`docs/design/`](docs/design/README.md) (Python 3.14 + Flask) makes PostgreSQL 18 the system of record and uses Valkey for read models, search, sessions, carts, counters, queues, caches and the rest. Its [conventions](docs/design/conventions.md#7-verified-valkey-command-forms) list the examples below that need care in production code (for example `HGETEX` re-times only the fields you list). The tracked work is in [`docs/issues/`](docs/issues/).

---

## What's New in Valkey 9.2 and Valkey Search 1.3

The 9.2 and 1.3 examples in this guide were run against `valkey/valkey-bundle:9.2-alpine` (Valkey 9.2.0, Search 1.3.0). The table lists the new features and the challenges that use them.

### Valkey 9.2 (core)

| Feature | What it does | Used in |
|---------|--------------|---------|
| `INCREX` | Increment and set the expiration in one atomic command, with optional lower/upper bounds. Replaces `INCR` + `EXPIRE` pairs and most counter Lua scripts. | Auth, Cart, Ads, Analytics, Checkout, Rate Limiting |
| `EXEC IFEQ / IFNE / NX / XX` | Run a `MULTI` transaction only if a key holds (or doesn't hold) a value. Optimistic locking without `WATCH`. | Cart, Checkout |
| `DELEX key IFEQ value` | Delete a key only if its value matches. Safe lock release without Lua. | Checkout |
| `SET ... IFNE` | `SET` already had `IFEQ`; 9.2 adds `IFNE`. | Checkout |
| Path Hash (`PH*` commands) | A radix-tree data type: exact lookup, longest-prefix match (`PHPREFIXES`) and prefix traversal (`PHPATHSCAN`) over paths. | Catalog, Delivery, Rate Limiting |
| `XACKDEL` / `XDELEX` | Acknowledge and delete stream entries in one call. `ACKED` mode deletes an entry only after every consumer group is done with it. | Observability |
| `HOTKEYS GET` | Server-side top-K hottest keys with estimated QPS. Enable with `hotkeys-top-k`. | Trending, Analytics, Observability |
| ACL roles (`ACL SETROLE`, `role=`) | Define a permission set once and assign it to many users. | General Guidelines |
| B+ tree sorted sets | Large sorted sets use 36% to 43% less memory per member. No code changes. | Trending, Recommendations |
| Listpack hashes with field TTLs | Small hashes that use `HSETEX`/`HEXPIRE` stay compact. | Auth, Cart, Checkout, Delivery |
| Forkless snapshots, compressed replication | Ops features: `forkless-policy`, `repl-compression`. | General Guidelines (optional) |

Hash field expiration (`HSETEX`, `HGETEX`, `HEXPIRE`, `HTTL`) arrived in 9.0 and `MSETEX` in 9.1. This guide uses them too.

### Valkey Search 1.3

| Feature | What it does | Used in |
|---------|--------------|---------|
| BM25STD scoring | Full-text results are ranked by relevance. `WITHSCORES` returns the score, `$weight` boosts clauses, `SCORE_FIELD` adds a per-document boost. | Full-Text Search |
| `FT.HYBRID` | Runs a text/tag/numeric search and a vector search over one index and fuses the two rankings (`RRF`, `LINEAR` or a custom `FUNCTION`). | Vector Search, Agentic Search |
| Vector range queries | `@field:[VECTOR_RANGE radius $vec]` returns everything within a distance. | Vector Search, Recommendations, Agentic Search |
| `FLOAT16` / `BFLOAT16` vectors | About half the memory of `FLOAT32` per vector. | Vector Search, Agentic Search |
| Shared vector memory | Vectors in `HASH` documents are stored once, not duplicated in the index. | Vector Search |
| Cursors | `WITHCURSOR` on `FT.SEARCH` / `FT.AGGREGATE` / `FT.HYBRID`, then `FT.CURSOR READ`. | Catalog, Full-Text Search |
| `FILTER` on `FT.CREATE` | Index only the keys that match an expression (for example active products). | Full-Text Search |
| `INKEYS` on `FT.SEARCH` | Restrict a query to a given set of keys. | Recommendations |
| 12 stemming languages | `LANGUAGE` on `FT.CREATE`: English, French, German, Spanish, Italian, Portuguese, Russian, Swedish, Turkish, Dutch, Indonesian, Arabic. | Full-Text Search |
| New `FT.AGGREGATE` reducers | `QUANTILE`, `COUNT_DISTINCTISH`, `TOLIST`, `FIRST_VALUE`, `RANDOM_SAMPLE`. | Full-Text Search, Analytics |
| `HYBRID_POLICY` | Choose how a filtered KNN query runs: `ADHOC_BF` (filter first, exact distances) or `BATCHES`. | Vector Search |

Sources: [Valkey 9.2 release blog](https://valkey.io/blog/valkey-9.2-release/), [Valkey Search 1.3.0 release notes](https://github.com/valkey-io/valkey-search/releases/tag/1.3.0), [command reference](https://valkey.io/commands/).

### Things that trip people up

- **No `FT.SUGADD` / `FT.SUGGET`.** Valkey Search has no suggestion dictionary. Build autocomplete with a prefix query (`@name:gal*`), see Challenge 6.
- **No field `WEIGHT` in `FT.CREATE`.** Only `1.0` is accepted. Boost at query time with `=>{$weight: 3.0}`.
- **A JSON array is not a TAG field.** A TAG field reads one string and splits it on `SEPARATOR`. Keep a comma-joined copy of the tags (`searchTags` in the product contract) and index that.
- **Store timestamps as numbers to sort by them.** Index `createdAtTs` (Unix seconds) as `NUMERIC SORTABLE`, not the ISO `createdAt` string.
- **Escape punctuation in TAG queries.** IDs contain `:`, so query `@categoryId:{category\:0192d4e2-...}`.
- **`FT.SEARCH` without `SORTBY` is ordered by relevance in 1.3.** Add `SORTBY` when you need a fixed order.
- **`FT.AGGREGATE` names JSON groups by path.** `GROUPBY 1 @brand` on a JSON index returns the group under `$.brand`.
- **Query vectors must match the index type.** A `FLOAT16` index expects 2 bytes per dimension (`numpy.float16(...).tobytes()`); a `FLOAT32` index expects 4.
- **Bare `(` is no longer a score bound.** `ZRANGEBYSCORE key ( 10` is an error in 9.2; use `(5` or `-inf`.
- **Some Search 1.3 fixes are opt-in.** `search.emulate-release` defaults to `1.0.0`; set it to `1.3.0` to enable the breaking compatibility fixes listed in the [release notes](https://github.com/valkey-io/valkey-search/releases/tag/1.3.0).
- **Lua + JSON paths.** `JSON.GET key '$.inventory.quantity'` returns `[150]` (an array), so `tonumber()` on it gives `nil`. Use `INCREX` counters (Challenge 10) or decode the array.

---

## ID Strategy

All entity IDs use **UUIDv7** (RFC 9562) with a **domain prefix** in the format `domain:uuidv7`. UUIDv7 embeds a Unix timestamp in the most significant bits, which provides:

- **Monotonic ordering**: IDs are naturally sortable by creation time without a separate `createdAt` index.
- **K-sortable**: Valkey Sorted Sets with UUIDv7 as members are inherently time-ordered.
- **No coordination**: Generate IDs client-side without a central sequence.
- **Indexing efficiency**: Lexicographic sorting of UUIDv7 strings matches chronological order, making `ZRANGEBYLEX` and prefix scans efficient.
- **Self-describing**: The domain prefix makes IDs unambiguous — you always know what entity type an ID refers to without additional context.

### Format

```
{domain}:{uuidv7}
```

| Domain | Entity | Example |
|--------|--------|---------|
| `user` | User account | `user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e` |
| `product` | Product | `product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f` |
| `category` | Category | `category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b` |
| `vendor` | Vendor/Seller | `vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f` |
| `order` | Order | `order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b` |
| `addr` | Address | `addr:0192d4e1-a2c8-7d4b-8f3e-1a9b5c7d2e4f` |
| `ad` | Advertisement | `ad:0192d4e9-6f7a-7d8e-9b0c-3d4e5f6a7b8c` |
| `session` | Auth session | `session:0192d4f0-1a2b-7c3d-8e4f-5a6b7c8d9e0f` |

### Example generation (Node.js):
```js
import { v7 as uuidv7 } from 'uuid'; // npm install uuid@^9

function createId(domain) {
  return `${domain}:${uuidv7()}`;
}

const userId = createId('user');       // "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e"
const productId = createId('product'); // "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f"
const orderId = createId('order');     // "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b"
```

### Parsing
```js
function parseId(id) {
  const colonIndex = id.indexOf(':');
  const domain = id.substring(0, colonIndex);
  const uuid = id.substring(colonIndex + 1);
  return { domain, uuid };
}

const { domain, uuid } = parseId('user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e');
// domain = "user", uuid = "0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e"
```

---

## Sample Data Contracts

The following JSON structures define the shared data contracts all teams should follow. This ensures frontend and backend teams can work in parallel with consistent schemas.

A ready-made catalog of 408 products that follows these contracts is in `frontend/public/data/catalog/` (from the Amazon Berkeley Objects dataset, CC BY 4.0). Load it into Valkey with `scripts/seed-valkey.sh`; see the README. Its products have no `embedding` yet: generate one per product for Challenge 7.

All `id` fields follow the `domain:uuidv7` format. The monotonic property of UUIDv7 means you can sort entities by ID to get chronological order — no need for a separate timestamp index in most cases. The domain prefix makes every ID self-describing.

### Users

```json
{
  "id": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "email": "priya.sharma@example.com",
  "passwordHash": "$2b$12$LJ3m4x...",
  "firstName": "Priya",
  "lastName": "Sharma",
  "phone": "+91-9876543210",
  "avatar": "/assets/avatars/priya.jpg",
  "role": "customer",
  "addresses": [
    {
      "id": "addr:0192d4e1-a2c8-7d4b-8f3e-1a9b5c7d2e4f",
      "label": "Home",
      "street": "42 MG Road, Banjara Hills",
      "city": "ValkeyLand",
      "state": "ValkeyLand",
      "postalCode": "500034",
      "country": "IN",
      "lat": 17.4156,
      "lng": 78.4347,
      "isDefault": true
    }
  ],
  "preferences": {
    "currency": "INR",
    "language": "en",
    "notifications": true
  },
  "createdAt": "2025-01-15T10:30:00Z",
  "lastLoginAt": "2025-05-20T14:22:00Z"
}
```

### Categories

```json
[
  {
    "id": "category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b",
    "name": "Electronics",
    "slug": "electronics",
    "icon": "desktop",
    "parentId": null,
    "children": ["category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c", "category:0192d4e2-4c8d-7a2e-9f1b-3d5c7e8a0b4f", "category:0192d4e2-5d9e-7b3f-8a2c-4e6d1f9b0c5a", "category:0192d4e2-6eaf-7c4a-9b3d-5f7e2a0c1d6b"]
  },
  {
    "id": "category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c",
    "name": "Smartphones",
    "slug": "smartphones",
    "icon": "device-mobile",
    "parentId": "category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b",
    "children": []
  },
  {
    "id": "category:0192d4e3-7b1c-7d4e-8a2f-9c3b5d6e0f1a",
    "name": "Fashion",
    "slug": "fashion",
    "icon": "t-shirt",
    "parentId": null,
    "children": ["category:0192d4e3-8c2d-7e5f-9b3a-0d4c6e7f1a2b", "category:0192d4e3-9d3e-7f6a-8c4b-1e5d7f0a2b3c", "category:0192d4e3-ae4f-7a7b-9d5c-2f6e8a1b3c4d"]
  },
  {
    "id": "category:0192d4e4-1a2b-7c3d-8e4f-5a6b7c8d9e0f",
    "name": "Home & Kitchen",
    "slug": "home-kitchen",
    "icon": "house",
    "parentId": null,
    "children": ["category:0192d4e4-2b3c-7d4e-9f5a-6b7c8d9e0f1a", "category:0192d4e4-3c4d-7e5f-8a6b-7c8d9e0f1a2b", "category:0192d4e4-4d5e-7f6a-9b7c-8d9e0f1a2b3c"]
  },
  {
    "id": "category:0192d4e5-5e6f-7a7b-8c8d-9e0f1a2b3c4d",
    "name": "Sports & Outdoors",
    "slug": "sports-outdoors",
    "icon": "basketball",
    "parentId": null,
    "children": ["category:0192d4e5-6f7a-7b8c-9d9e-0f1a2b3c4d5e", "category:0192d4e5-7a8b-7c9d-8e0f-1a2b3c4d5e6f", "category:0192d4e5-8b9c-7d0e-9f1a-2b3c4d5e6f7a"]
  }
]
```

### Products

```json
{
  "id": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f",
  "sku": "ELEC-PHN-SAM-001",
  "name": "Galaxy Ultra Pro 256GB",
  "slug": "galaxy-ultra-pro-256gb",
  "description": "Flagship smartphone with 200MP camera, 6.8\" AMOLED display, and 5000mAh battery.",
  "shortDescription": "200MP camera, 6.8\" AMOLED, 5000mAh",
  "categoryId": "category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c",
  "vendorId": "vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f",
  "brand": "Samsung",
  "price": {
    "amount": 89999,
    "currency": "INR",
    "compareAt": 99999
  },
  "images": [
    {
      "url": "/assets/products/galaxy-ultra-front.jpg",
      "alt": "Galaxy Ultra Pro front view",
      "isPrimary": true
    },
    {
      "url": "/assets/products/galaxy-ultra-back.jpg",
      "alt": "Galaxy Ultra Pro back view",
      "isPrimary": false
    }
  ],
  "attributes": {
    "color": "Phantom Black",
    "storage": "256GB",
    "ram": "12GB",
    "display": "6.8 inch AMOLED",
    "battery": "5000mAh",
    "os": "Android 15"
  },
  "tags": ["smartphone", "5g", "flagship", "camera", "samsung"],
  "searchTags": "smartphone,5g,flagship,camera,samsung",
  "inventory": {
    "quantity": 150,
    "reserved": 12,
    "warehouse": "HYD-WH-01"
  },
  "ratings": {
    "average": 4.6,
    "count": 2341
  },
  "embedding": [0.023, -0.156, 0.891, 0.445, ...],
  "popularity": 0.82,
  "status": "active",
  "createdAt": "2025-03-01T08:00:00Z",
  "createdAtTs": 1740816000,
  "updatedAt": "2025-05-18T12:30:00Z"
}
```

Three fields exist for Valkey Search:

- `searchTags`: the tags as one comma-separated string. A TAG field can't index a JSON array.
- `popularity`: a 0.0 to 1.0 boost read by `SCORE_FIELD`. Recompute it from sales or trending data.
- `createdAtTs`: `createdAt` as Unix seconds, so results can be sorted by date.

### Vendors

```json
{
  "id": "vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f",
  "name": "TechWorld Electronics",
  "slug": "techworld-electronics",
  "email": "support@techworld.in",
  "phone": "+91-4012345678",
  "logo": "/assets/vendors/techworld-logo.png",
  "rating": 4.7,
  "totalProducts": 342,
  "totalSales": 15420,
  "address": {
    "street": "Plot 15, HITEC City",
    "city": "ValkeyLand",
    "state": "ValkeyLand",
    "postalCode": "500081",
    "country": "IN",
    "lat": 17.4435,
    "lng": 78.3772
  },
  "verified": true,
  "joinedAt": "2024-06-15T00:00:00Z"
}
```

### Orders

```json
{
  "id": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "userId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "status": "confirmed",
  "items": [
    {
      "productId": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f",
      "sku": "ELEC-PHN-SAM-001",
      "name": "Galaxy Ultra Pro 256GB",
      "quantity": 1,
      "price": 89999,
      "vendorId": "vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f"
    }
  ],
  "subtotal": 89999,
  "discount": 5000,
  "couponCode": "VALKEY10",
  "tax": 15300,
  "shipping": 0,
  "total": 100299,
  "shippingAddress": {
    "street": "42 MG Road, Banjara Hills",
    "city": "ValkeyLand",
    "state": "ValkeyLand",
    "postalCode": "500034",
    "country": "IN",
    "lat": 17.4156,
    "lng": 78.4347
  },
  "payment": {
    "method": "upi",
    "transactionId": "txn_abc123",
    "status": "captured"
  },
  "delivery": {
    "estimatedAt": "2025-05-25T18:00:00Z",
    "trackingId": "DEL-HYD-98765",
    "currentLat": 17.4300,
    "currentLng": 78.4100,
    "status": "in_transit"
  },
  "createdAt": "2025-05-22T09:15:00Z",
  "createdAtTs": 1747905300,
  "updatedAt": "2025-05-22T10:00:00Z"
}
```

---

## Challenge 1: User Authentication

### Objective
Implement user registration, login, and session management using Valkey as the session store.

### Technical Requirements

- **Registration**: Hash passwords with bcrypt (cost factor 12+), store user JSON in Valkey using `JSON.SET`.
- **Login**: Validate credentials, generate a session token (UUID v4 or JWT), store it in Valkey with a TTL.
- **Session Management**: Store each session as a hash whose fields expire (`HSETEX`). Refresh the TTL on each authenticated request with `HGETEX`.
- **Logout**: Delete the session key from Valkey.

### Valkey Commands & Data Structures

```
# Store user profile (key = userId, e.g. "user:0192d4e0-...")
JSON.SET {userId} $ '{...user JSON...}'

# Create session: a hash whose fields expire in 24 hours (HSETEX, Valkey 9.0+)
HSETEX session:{token} EX 86400 FIELDS 3 userId {userId} csrf {csrfToken} ip {clientIp}

# Validate the session and slide its 24h window in one call (HGETEX)
HGETEX session:{token} EX 86400 FIELDS 1 userId
# Null reply → session expired or unknown

# Track concurrent sessions per user
SADD user_sessions:{userId} {token}
# On read, drop tokens whose session key no longer exists

# Logout
DEL session:{token}
SREM user_sessions:{userId} {token}

# Failed login attempts: count and set the 15-minute window atomically (INCREX, Valkey 9.2)
INCREX login_attempts:{email} EX 900 ENX UBOUND 5
# Reply: [attempts, applied]. applied = 0 → 5 attempts already used: reject the login.
# ENX sets the TTL only when the counter is created, so failed retries don't extend the window.
# On successful login:
DEL login_attempts:{email}
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/auth/register` | Create new user account |
| POST | `/api/auth/login` | Authenticate and return session token |
| POST | `/api/auth/logout` | Invalidate session |
| GET | `/api/auth/me` | Get current user from session |
| POST | `/api/auth/refresh` | Refresh session TTL |

### Acceptance Criteria
- Passwords are never stored in plaintext
- Sessions expire after 24 hours of inactivity
- Failed login attempts are rate-limited (max 5 per 15 minutes per account; the reference backend also allows 30 per 15 minutes per IP, because carrier and corporate NAT shares addresses worldwide)
- Concurrent sessions per user are tracked

---

## Challenge 2: Product Catalog

### Objective
Build a product catalog service that stores and retrieves products, categories, and vendor information using Valkey JSON.

### Technical Requirements

- **Product Storage**: Store each product as a JSON document using `JSON.SET`. Support partial updates with `JSON.SET` on nested paths.
- **Category Hierarchy**: Model parent-child category relationships. Support breadcrumb navigation. A Path Hash (Valkey 9.2) stores the whole tree in one key.
- **Filtering**: Filter products by category, price range, brand, attributes, and vendor.
- **Pagination**: Implement cursor-based or offset pagination for product listings. Search 1.3 cursors (`WITHCURSOR`) page through large result sets.

### Valkey Commands & Data Structures

```
# Store product (key = productId, e.g. "product:0192d4e6-...")
JSON.SET {productId} $ '{...product JSON...}'

# Get product
JSON.GET {productId}

# Get specific fields
JSON.GET {productId} $.name $.price $.ratings

# Update inventory
JSON.SET {productId} $.inventory.quantity 138

# Store category (key = categoryId, e.g. "category:0192d4e2-...")
JSON.SET {categoryId} $ '{...category JSON...}'

# Category-to-products index (sorted by creation date)
ZADD category_products:{categoryId} {timestamp} {productId}

# Get products in category (paginated, newest first)
ZREVRANGEBYSCORE category_products:{categoryId} +inf -inf LIMIT 0 20

# Brand index
SADD brand_products:{brand} {productId}

# Price range index (score = price in paise)
ZADD price_index 8999900 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
ZRANGEBYSCORE price_index 5000000 10000000

# Category tree as a Path Hash (Valkey 9.2): one key, one path per category slug
PHSET category_tree /electronics FIELDS 2 id category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b name Electronics
PHSET category_tree /electronics/smartphones FIELDS 2 id category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c name Smartphones

# Breadcrumbs: every stored ancestor of a path, deepest first
PHPREFIXES category_tree /electronics/smartphones FIELDS 1 name
# → /electronics/smartphones Smartphones, /electronics Electronics

# All descendants for a menu (lexicographic; follow the returned cursor until it is 0)
PHPATHSCAN category_tree 0 PREFIX /electronics/ COUNT 50

# Number of subcategories
PHPATHCOUNT category_tree PREFIX /electronics/

# Filtered listings with the search index from Challenge 6, paged with a cursor (Search 1.3)
FT.SEARCH idx:products "@categoryId:{category\:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c} @price:[50000 100000]"
  SORTBY createdAt DESC
  WITHCURSOR COUNT 20
# The reply ends with a cursor id; fetch the next page with:
FT.CURSOR READ idx:products {cursorId}
# A cursor is a snapshot of the results at query time. Delete it early with FT.CURSOR DEL.
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/products` | List products (with filters, pagination) |
| GET | `/api/products/:id` | Get single product |
| GET | `/api/categories` | List all categories (tree) |
| GET | `/api/categories/:id/products` | Products in category |
| GET | `/api/vendors/:id/products` | Products by vendor |
| POST | `/api/products` | Create product (vendor/admin) |
| PATCH | `/api/products/:id` | Update product fields |

### Acceptance Criteria
- Products are stored as JSON documents with all fields from the contract
- Category tree supports 2+ levels of nesting
- Filtering by price range, brand, and category works correctly
- Pagination returns consistent results

---

## Challenge 3: Shopping Cart with Coupons

### Objective
Implement a persistent shopping cart with coupon/discount code support using Valkey Hashes and JSON.

### Technical Requirements

- **Cart Storage**: Each user has a cart stored as a Valkey Hash where field = productId and value = quantity, or as a JSON document for richer data.
- **Cart Operations**: Add item, remove item, update quantity, clear cart.
- **Coupon System**: Store coupon definitions with rules (percentage off, fixed amount, minimum order, expiry date, usage limits).
- **Coupon Validation**: Check expiry, minimum order value, usage count, and applicable categories.
- **Guest Carts**: Support anonymous carts tied to a session ID, merged on login.

### Valkey Commands & Data Structures

```
# Cart as Hash (simple: productId -> quantity)
HSET cart:{userId} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f 2
HSET cart:{userId} product:0192d4e6-3d5f-7b8c-9e0a-1b2c3d4e5f6a 1

# Get full cart
HGETALL cart:{userId}

# Update quantity
HSET cart:{userId} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f 3

# Remove item
HDEL cart:{userId} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f

# Clear cart
DEL cart:{userId}

# Cart expiry (abandon after 7 days)
EXPIRE cart:{userId} 604800

# Coupon definition
JSON.SET coupon:{code} $ '{
  "code": "VALKEY10",
  "type": "percentage",
  "value": 10,
  "minOrderAmount": 50000,
  "maxDiscount": 10000,
  "validFrom": "2025-05-01T00:00:00Z",
  "validUntil": "2025-06-30T23:59:59Z",
  "usageLimit": 1000,
  "usedCount": 342,
  "applicableCategories": ["category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b", "category:0192d4e3-7b1c-7d4e-8a2f-9c3b5d6e0f1a"],
  "active": true
}'

# Track coupon usage per user
SADD coupon_used:{code} {userId}
SISMEMBER coupon_used:{code} {userId}

# Global usage limit, enforced atomically (INCREX, Valkey 9.2)
INCREX coupon_uses:{code} BYINT 1 UBOUND 1000
# Reply: [uses, applied]. applied = 0 → usageLimit reached: reject the coupon.
# Mirror the count into the coupon JSON for display:
JSON.NUMINCRBY coupon:{code} $.usedCount 1

# Price lock: hold the quoted price for 15 minutes as a field on the cart (hash field expiration)
HSETEX cart:{userId} EX 900 FIELDS 1 price_lock:{productId} 89999
HTTL cart:{userId} FIELDS 1 price_lock:{productId}
# Only the price_lock field expires; the quantity fields stay.

# Merge the guest cart on login, only if the guest cart still exists (EXEC conditions, Valkey 9.2)
MULTI
HSET cart:{userId} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f 2
DEL cart:{sessionId}
EXEC XX cart:{sessionId}
# Null reply → the guest cart is gone (already merged or expired): nothing to do
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/cart` | Get current user's cart |
| POST | `/api/cart/items` | Add item to cart |
| PATCH | `/api/cart/items/:productId` | Update item quantity |
| DELETE | `/api/cart/items/:productId` | Remove item from cart |
| DELETE | `/api/cart` | Clear entire cart |
| POST | `/api/cart/coupon` | Apply coupon code |
| DELETE | `/api/cart/coupon` | Remove applied coupon |

### Acceptance Criteria
- Cart persists across browser sessions for logged-in users
- Guest carts merge into user cart on login
- Coupons validate all rules before applying
- A user cannot use the same coupon twice
- Cart shows real-time price calculations with discount

---

## Challenge 4: Trending Products

### Objective
Track product views, purchases, and interactions in real-time to surface trending products using Valkey Sorted Sets.

### Technical Requirements

- **Event Tracking**: Record product views, add-to-cart events, and purchases with timestamps.
- **Trending Score**: Calculate a weighted score: `views * 1 + addToCart * 3 + purchases * 5`.
- **Time Decay**: Trending scores should decay over time. Use sliding windows (last 1 hour, 6 hours, 24 hours).
- **Category Trending**: Track trending per category in addition to global trending.

### Valkey Commands & Data Structures

```
# Increment product score on view
ZINCRBY trending:global:1h 1 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
ZINCRBY trending:global:24h 1 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f

# Increment on add-to-cart
ZINCRBY trending:global:1h 3 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
ZINCRBY trending:global:24h 3 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f

# Increment on purchase
ZINCRBY trending:global:1h 5 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
ZINCRBY trending:global:24h 5 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f

# Category-specific trending
ZINCRBY trending:category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b:1h 1 product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f

# Get top 10 trending products
ZREVRANGE trending:global:1h 0 9 WITHSCORES

# Time-series for granular analytics (Sorted Set: score = timestamp, member = productId)
ZADD product_views:{date} {timestamp} {productId}
# Count views in last hour
ZCOUNT product_views:{date} {timestamp - 3600} {timestamp}

# Expire hourly buckets (auto-cleanup)
EXPIRE trending:global:1h 3600

# Cross-check with the server's own view of the hottest keys (Valkey 9.2)
CONFIG SET hotkeys-top-k 50
HOTKEYS GET
# Each entry: key, db, estimated qps over the last completed window (default 1 s, 1% sampling).
# Hot product:{id} keys are the products shoppers are opening right now.
```

Valkey 9.2 stores large sorted sets in a B+ tree, which uses 36% to 43% less memory per member than the old skiplist. Trending sets with many members benefit without code changes.

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/trending` | Get global trending products |
| GET | `/api/trending/:categoryId` | Trending in category |
| POST | `/api/events/view` | Record product view |
| POST | `/api/events/add-to-cart` | Record add-to-cart |
| POST | `/api/events/purchase` | Record purchase event |

### Acceptance Criteria
- Trending list updates in real-time as events come in
- Different time windows return different results
- Scores reflect weighted interactions (purchase > add-to-cart > view)
- Stale products naturally fall off trending lists

---

## Challenge 5: Ads

### Objective
Build an ad placement and targeting system that serves relevant ads based on user context (current category, search query, browsing history) using Valkey.

### Technical Requirements

- **Ad Storage**: Store ad creatives with targeting rules (categories, keywords, user segments).
- **Ad Selection**: Given a context (page, category, search term), select the most relevant ad with highest bid.
- **Impression Tracking**: Count impressions and clicks per ad. Enforce daily budget limits.
- **Frequency Capping**: Limit how many times a user sees the same ad per session/day.

### Valkey Commands & Data Structures

```
# Store ad creative (key = adId, e.g. "ad:0192d4e9-...")
JSON.SET {adId} $ '{
  "id": "ad:0192d4e9-6f7a-7d8e-9b0c-3d4e5f6a7b8c",
  "vendorId": "vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f",
  "title": "Summer Electronics Sale",
  "imageUrl": "/assets/ads/summer-sale.jpg",
  "targetUrl": "/shop?sale=summer",
  "targetCategories": ["category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b", "category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c"],
  "targetKeywords": ["phone", "laptop", "gadget"],
  "bidAmount": 500,
  "dailyBudget": 50000,
  "status": "active"
}'

# Index ads by category (sorted by bid)
ZADD ads:category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b 500 ad:0192d4e9-6f7a-7d8e-9b0c-3d4e5f6a7b8c

# Track impressions and clicks today (INCREX sets the TTL in the same command, Valkey 9.2)
INCREX ad_impressions:{adId}:{date} EX 172800 ENX
INCREX ad_clicks:{adId}:{date} EX 172800 ENX

# Frequency cap: at most 3 impressions per user per ad per day
INCREX ad_freq:{userId}:{adId}:{date} EX 86400 ENX UBOUND 3
# Reply: [count, applied]. applied = 0 → cap reached: serve another ad.

# Daily budget: charge the bid only if it still fits under the budget
INCREX ad_spend:{adId}:{date} BYINT {bidAmount} UBOUND {dailyBudget} EX 172800 ENX
# applied = 0 → budget exhausted: stop serving this ad today
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/ads?context=category&value=category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b` | Get relevant ads |
| POST | `/api/ads/:adId/impression` | Record impression |
| POST | `/api/ads/:adId/click` | Record click |
| POST | `/api/ads` | Create ad (vendor) |
| GET | `/api/ads/:adId/stats` | Get ad performance |

### Acceptance Criteria
- Ads are served based on relevance to current page context
- Higher bids get priority placement
- Ads stop serving when daily budget is exhausted
- Users don't see the same ad more than 3 times per session
- Click-through rate (CTR) is trackable

---

## Challenge 6: Full-Text Search

### Objective
Implement product search with full-text capabilities using the Valkey Search module (1.3). Support relevance ranking, autocomplete, typo tolerance, and faceted filtering.

### Technical Requirements

- **Index Creation**: Create a search index on product JSON documents covering name, description, brand, tags, category, and price.
- **Query Support**: Full-text queries with stemming, prefix matching, and fuzzy matching, ranked by BM25STD relevance.
- **Faceted Search**: Return aggregated counts by category, brand, and price range alongside results.
- **Autocomplete**: Provide search suggestions as the user types (prefix query on the product name).
- **Sorting**: Support sorting by relevance, price (asc/desc), rating, and newest.

### Valkey Commands & Data Structures

```
# Create search index on JSON documents (Valkey Search 1.3)
FT.CREATE idx:products ON JSON PREFIX 1 product:
  FILTER "@status == 'active'"
  SCORE_FIELD $.popularity
  LANGUAGE ENGLISH
  SCHEMA
    $.name AS name TEXT
    $.description AS description TEXT
    $.brand AS brand TAG SORTABLE
    $.searchTags AS tags TAG SEPARATOR ","
    $.categoryId AS categoryId TAG
    $.price.amount AS price NUMERIC SORTABLE
    $.ratings.average AS rating NUMERIC SORTABLE
    $.status AS status TAG
    $.createdAtTs AS createdAt NUMERIC SORTABLE
# FILTER: only active products are indexed (FT.INFO reports the rest as filter_rejected_keys)
# SCORE_FIELD: per-product boost (0.0-1.0) multiplied into the relevance score
# LANGUAGE: stemming and stop words; 12 languages are supported

# Full-text search, ranked by BM25STD relevance (the default order when there is no SORTBY)
FT.SEARCH idx:products "galaxy phone" WITHSCORES LIMIT 0 20

# Matches in the name count three times as much as matches in the description
FT.SEARCH idx:products "(@name:galaxy)=>{$weight: 3.0} | @description:galaxy" WITHSCORES LIMIT 0 20

# Search with filters (escape the ':' in IDs inside TAG queries)
FT.SEARCH idx:products "@name:galaxy @categoryId:{category\:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c} @price:[50000 100000]"
  SORTBY price ASC
  LIMIT 0 20

# Tag filter: any of several tags
FT.SEARCH idx:products "@tags:{5g | flagship}" LIMIT 0 20

# Fuzzy search (typo tolerance): one % per allowed edit, up to search.fuzzy-max-distance (default 3)
FT.SEARCH idx:products "%galxy%" LIMIT 0 10
FT.SEARCH idx:products "%%glxy%%" LIMIT 0 10

# Faceted aggregation: count, price spread and categories per brand
FT.AGGREGATE idx:products "phone"
  GROUPBY 1 @brand
  REDUCE COUNT 0 AS count
  REDUCE QUANTILE 2 @price 0.5 AS medianPrice
  REDUCE COUNT_DISTINCTISH 1 @categoryId AS categories
  SORTBY 2 @count DESC
# On a JSON index the group key is reported under its path ($.brand)

# Autocomplete: prefix query on the name. Relevance (with the popularity boost) orders the results.
FT.SEARCH idx:products "@name:gal*" RETURN 1 name LIMIT 0 5

# Deep result sets: page with a cursor instead of large LIMIT offsets
FT.SEARCH idx:products "phone" WITHCURSOR COUNT 20 RETURN 2 name price
FT.CURSOR READ idx:products {cursorId}
```

Valkey Search has no `FT.SUGADD` / `FT.SUGGET` and doesn't accept field `WEIGHT` values other than `1.0`. Use prefix queries and `$weight` as shown above.

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/search?q=galaxy&category=category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c&minPrice=50000&maxPrice=100000&sort=price_asc&page=1` | Search products |
| GET | `/api/search/suggest?q=gal` | Autocomplete suggestions |
| GET | `/api/search/facets?q=phone` | Get facet counts |

### Response Format

```json
{
  "query": "galaxy phone",
  "total": 47,
  "page": 1,
  "pageSize": 20,
  "results": [
    { "id": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f", "name": "Galaxy Ultra Pro 256GB", "score": 0.95, "...": "..." }
  ],
  "facets": {
    "brands": [{ "name": "Samsung", "count": 23 }, { "name": "Apple", "count": 12 }],
    "priceRanges": [{ "range": "50000-100000", "count": 18 }],
    "categories": [{ "id": "category:0192d4e2-3a7b-7e1f-8c4d-2b6a9f0e5d7c", "name": "Smartphones", "count": 35 }]
  }
}
```

### Acceptance Criteria
- Search returns relevant results within 50ms
- Typos in queries still return useful results
- Facets accurately reflect the filtered result set
- Autocomplete responds within 20ms
- Results can be sorted by multiple criteria

---

## Challenge 7: Vector Similarity Search

### Objective
Implement semantic product search using vector embeddings stored in Valkey. Users can search by meaning rather than exact keywords (e.g., "something to keep my coffee warm" → finds thermoses and insulated mugs).

### Technical Requirements

- **Embedding Generation**: Generate vector embeddings for product descriptions using a pre-trained model (e.g., sentence-transformers, OpenAI embeddings). Index them as `FLOAT16` (Search 1.3) to halve vector memory, or `FLOAT32` for full precision.
- **Vector Index**: Create a vector similarity index using HNSW or FLAT algorithm.
- **Hybrid Search**: Combine vector similarity with traditional filters (category, price range), and fuse keyword and semantic rankings with `FT.HYBRID`.
- **Similar Products**: Given a product, find visually or semantically similar products.

### Valkey Commands & Data Structures

```
# Create vector index on product embeddings (text fields included so FT.HYBRID can use them)
FT.CREATE idx:product_vectors ON JSON PREFIX 1 product:
  SCHEMA
    $.name AS name TEXT
    $.description AS description TEXT
    $.categoryId AS categoryId TAG
    $.price.amount AS price NUMERIC
    $.embedding AS embedding VECTOR HNSW 6
      TYPE FLOAT16
      DIM 384
      DISTANCE_METRIC COSINE
# JSON documents keep the embedding as a normal array of numbers.
# Query vectors are raw little-endian bytes of the index type: 2 bytes per dimension for FLOAT16
# (numpy.array(vec, dtype=numpy.float16).tobytes()).

# KNN search (find 10 most similar products to query vector)
FT.SEARCH idx:product_vectors
  "*=>[KNN 10 @embedding $query_vec AS dist]"
  PARAMS 2 query_vec "\x00\x00..."
  SORTBY dist
  RETURN 4 name dist price categoryId
  DIALECT 2

# Filtered KNN: vector search inside one category.
# HYBRID_POLICY ADHOC_BF filters first, then computes exact distances (good for selective filters).
FT.SEARCH idx:product_vectors
  "(@categoryId:{category\:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b})=>[KNN 10 @embedding $query_vec HYBRID_POLICY ADHOC_BF AS dist]"
  PARAMS 2 query_vec "\x00\x00..."
  SORTBY dist
  DIALECT 2

# Keyword + semantic fusion (FT.HYBRID, Search 1.3): both rankings count, unlike a filtered KNN
FT.HYBRID idx:product_vectors
  SEARCH "thermos | insulated | mug"
  VSIM @embedding $query_vec KNN 2 K 20
  COMBINE RRF 4 CONSTANT 60 YIELD_SCORE_AS rrf
  LOAD 3 @__key @name @price
  LIMIT 0 10
  PARAMS 2 query_vec "\x00\x00..."
# KNN 2 K 20: the count (2) covers "K 20". RRF 4 covers "CONSTANT 60 YIELD_SCORE_AS rrf".
# Without LIMIT, FT.HYBRID returns at most 10 rows. Don't LOAD the YIELD_SCORE_AS alias; it's added for you.
# Use COMBINE LINEAR 4 ALPHA 0.7 BETA 0.3 to weigh text (alpha) against vector (beta) scores instead.

# Similar products above a similarity threshold (VECTOR_RANGE, Search 1.3)
# 1. Get the product embedding
JSON.GET product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f $.embedding
# 2. Return everything within cosine distance 0.2, closest first (drop the product itself in your code)
FT.SEARCH idx:product_vectors
  "@embedding:[VECTOR_RANGE 0.2 $query_vec]=>{$YIELD_DISTANCE_AS: dist}"
  PARAMS 2 query_vec "\x00\x00..."
  SORTBY dist
  LIMIT 0 20
  DIALECT 2
```

For large catalogs, consider storing vectors in `HASH` documents: Search 1.3 keeps a single copy of a `HASH` vector shared between the keyspace and the index, instead of a second copy inside the index.

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/search/semantic?q=keep coffee warm` | Semantic search |
| GET | `/api/products/:id/similar` | Find similar products |
| POST | `/api/search/by-image` | Search by image embedding |

### Acceptance Criteria
- Semantic queries return contextually relevant results even without keyword matches
- Vector search completes within 100ms for 10K+ products
- Similar products endpoint returns genuinely related items
- Hybrid search correctly applies filters on top of vector results
- `FT.HYBRID` results rank products that match both the keywords and the meaning above products that match only one

---

## Challenge 8: Analytics with Prometheus

### Objective
Instrument the application with metrics and expose them in Prometheus format. Track business KPIs and system performance using Valkey core data structures for real-time dashboards.

### Technical Requirements

- **Business Metrics**: Track orders per minute, revenue per hour, active users, cart abandonment rate.
- **System Metrics**: Track API response times, Valkey command latency, error rates.
- **Metrics Storage**: Use Valkey Sorted Sets (score = timestamp), Hashes, and HyperLogLog for metrics aggregation.
- **Prometheus Endpoint**: Expose `/metrics` in Prometheus exposition format.
- **Time Bucketing**: Use time-bucketed keys (per minute, per hour) with TTL for automatic cleanup.

### Valkey Commands & Data Structures

```
# Orders counter (per-minute bucket, auto-expires): one command with INCREX (Valkey 9.2)
INCREX metrics:orders:count:{minute_timestamp} EX 86400 ENX

# Revenue tracking (per-hour bucket)
INCREX metrics:revenue:{hour_timestamp} BYINT 100299 EX 604800 ENX

# API latency tracking (Sorted Set: score = latency, member = requestId)
ZADD metrics:api_latency:{minute_timestamp} 45 {requestId}
EXPIRE metrics:api_latency:{minute_timestamp} 3600

# Calculate percentiles from sorted set
ZCARD metrics:api_latency:{minute_timestamp}                    # total count
ZRANGEBYSCORE metrics:api_latency:{minute_timestamp} -inf +inf  # all values sorted
# p50 = element at index count/2, p95 = element at index count*0.95

# Active users (HyperLogLog for unique count)
PFADD active_users:{date}:{hour} {userId}
PFCOUNT active_users:{date}:{hour}

# Gauge-style metrics (current value in a Hash)
HSET metrics:gauges cart_abandonment_rate 0.23
HSET metrics:gauges active_sessions 1542
HSET metrics:gauges items_in_stock 48230

# Counter-style metrics (atomic increment with TTL)
INCREX metrics:counters:http_requests:{status_code}:{minute_timestamp} EX 86400 ENX
INCREX metrics:counters:valkey_commands:{minute_timestamp} EX 86400 ENX
INCREX metrics:counters:errors:{service}:{minute_timestamp} EX 86400 ENX

# Query metrics for a time range (scan matching keys)
# Application code iterates over minute buckets between from/to timestamps
# e.g., GET metrics:orders:count:1716372600, GET metrics:orders:count:1716372660, ...

# Histogram buckets for latency distribution
HINCRBY metrics:latency_histogram:{minute_timestamp} "le_10" 1   # <= 10ms
HINCRBY metrics:latency_histogram:{minute_timestamp} "le_50" 1   # <= 50ms
HINCRBY metrics:latency_histogram:{minute_timestamp} "le_100" 1  # <= 100ms
HINCRBY metrics:latency_histogram:{minute_timestamp} "le_500" 1  # <= 500ms
HINCRBY metrics:latency_histogram:{minute_timestamp} "le_inf" 1  # <= +Inf
EXPIRE metrics:latency_histogram:{minute_timestamp} 86400

# Order KPIs straight from the order documents (Search 1.3 reducers)
FT.CREATE idx:orders ON JSON PREFIX 1 order:
  SCHEMA
    $.total AS total NUMERIC
    $.userId AS userId TAG
    $.status AS status TAG
    $.createdAtTs AS createdAt NUMERIC SORTABLE
FT.AGGREGATE idx:orders "@createdAt:[{from} {to}]"
  GROUPBY 0
  REDUCE COUNT 0 AS orders
  REDUCE SUM 1 @total AS revenue
  REDUCE QUANTILE 2 @total 0.95 AS p95_order_value
  REDUCE COUNT_DISTINCTISH 1 @userId AS buyers
# QUANTILE and COUNT_DISTINCTISH are approximate, which is fine for dashboards

# Hot keys as a system metric (Valkey 9.2)
CONFIG SET hotkeys-top-k 20
HOTKEYS GET
# Export as: valkey_hot_key_qps{key="product:0192d4e6-..."} 297
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/metrics` | Prometheus exposition format |
| GET | `/api/analytics/dashboard` | Real-time dashboard data |
| GET | `/api/analytics/revenue?from=&to=&interval=1h` | Revenue over time |
| GET | `/api/analytics/orders?from=&to=` | Order count over time |
| GET | `/api/analytics/active-users` | Unique active users |

### Prometheus Exposition Format Example

```
# HELP http_requests_total Total HTTP requests
# TYPE http_requests_total counter
http_requests_total{method="GET",status="200"} 1542
http_requests_total{method="POST",status="201"} 312

# HELP http_request_duration_seconds HTTP request latency
# TYPE http_request_duration_seconds histogram
http_request_duration_seconds_bucket{le="0.01"} 800
http_request_duration_seconds_bucket{le="0.05"} 1200
http_request_duration_seconds_bucket{le="0.1"} 1400
http_request_duration_seconds_bucket{le="0.5"} 1520
http_request_duration_seconds_bucket{le="+Inf"} 1542

# HELP active_users_total Current unique active users
# TYPE active_users_total gauge
active_users_total 1542
```

### Acceptance Criteria
- Prometheus can scrape the `/metrics` endpoint successfully
- Metrics are bucketed by time with automatic TTL-based cleanup
- Dashboard shows real-time updates (< 5 second delay)
- At least 5 business metrics and 3 system metrics are tracked
- Latency percentiles (p50, p95, p99) are calculable from stored data

---

## Challenge 9: Observability with OpenSearch

### Objective
Implement structured logging, distributed tracing, and error tracking. Forward logs to OpenSearch for centralized search and visualization.

### Technical Requirements

- **Structured Logging**: All logs in JSON format with correlation IDs, timestamps, severity levels, and context.
- **Request Tracing**: Assign a trace ID to each incoming request. Propagate through all internal calls.
- **Error Tracking**: Capture and aggregate errors with stack traces, frequency, and affected users.
- **Log Buffering**: Use Valkey Streams as a buffer before forwarding to OpenSearch (prevents log loss during OpenSearch downtime).

### Valkey Commands & Data Structures

```
# Buffer logs in a Valkey Stream
XADD logs:app * level "error" service "cart-service" traceId "trc_abc123"
  message "Failed to apply coupon" userId "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e"
  timestamp "2025-05-22T09:15:00Z" stack "Error: Invalid coupon..."

# Read logs (consumer group for reliable processing)
XGROUP CREATE logs:app log-forwarder $ MKSTREAM
XREADGROUP GROUP log-forwarder worker-1 COUNT 100 BLOCK 5000 STREAMS logs:app >

# Acknowledge processed logs
XACK logs:app log-forwarder {messageId}

# Two consumer groups on one stream (forwarder + alerting): acknowledge and delete in one call,
# but delete the entry only after every group is done with it (XACKDEL ACKED, Valkey 9.2)
XGROUP CREATE logs:app alerting $
XACKDEL logs:app log-forwarder ACKED IDS 1 {messageId}
# Reply per ID: 1 = acknowledged and deleted, 2 = acknowledged but kept (another group still needs it),
# -1 = not pending in this group

# Trim old logs (keep last 100K entries)
XTRIM logs:app MAXLEN ~ 100000

# Error aggregation
ZINCRBY errors:24h 1 "cart-service:InvalidCoupon"
EXPIRE errors:24h 86400

# Request tracing (store span data)
JSON.SET trace:{traceId} $ '{
  "traceId": "trc_abc123",
  "spans": [
    {"service": "api-gateway", "operation": "POST /cart/coupon", "duration": 45},
    {"service": "cart-service", "operation": "validateCoupon", "duration": 12},
    {"service": "valkey", "operation": "JSON.GET coupon:VALKEY10", "duration": 2}
  ],
  "totalDuration": 45,
  "status": "error"
}'
EXPIRE trace:{traceId} 3600

# Which keys are taking the traffic right now (Valkey 9.2); useful in the health endpoint
HOTKEYS GET
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/observability/logs?level=error&service=cart-service&limit=50` | Query recent logs |
| GET | `/api/observability/traces/:traceId` | Get full trace |
| GET | `/api/observability/errors` | Top errors (last 24h) |
| GET | `/api/observability/health` | Service health status |

### Acceptance Criteria
- All API requests have a unique trace ID in response headers (`X-Trace-Id`)
- Logs are buffered in Valkey Streams and forwarded to OpenSearch
- No logs are lost during brief OpenSearch outages
- Errors are aggregated and ranked by frequency
- Trace data shows the full request lifecycle across services

---

## Challenge 10: Checkout with Inventory Tracking

### Objective
Implement a checkout flow with atomic inventory reservation, payment processing, and order creation. Prevent overselling using Valkey transactions.

### Technical Requirements

- **Inventory Reservation**: When a user starts checkout, reserve inventory atomically. Release if checkout is abandoned (TTL-based).
- **Atomic Decrement**: Ensure inventory never goes negative. `INCREX` with `LBOUND 0` does this in one command (Valkey 9.2); Lua scripts and transactions also work.
- **Order Creation**: Create order document on successful payment. Update inventory permanently.
- **Idempotency**: Prevent duplicate orders from double-clicks or retries using idempotency keys.

### Valkey Commands & Data Structures

```
# Available stock as its own counter (the product JSON keeps a display copy)
SET stock:{productId} 138

# Reserve 2 units only if at least 2 are left (INCREX, Valkey 9.2): no Lua script needed
INCREX stock:{productId} BYINT -2 LBOUND 0
# Reply: [remaining, applied]. applied = 0 → not enough stock: reject. Stock never goes below 0.

# Remember what this order reserved, for 10 minutes (hash field expiration)
HSETEX reservation:{orderId} EX 600 FIELDS 1 {productId} 2

# Per-user checkout lock against double submits, released only by its owner (DELEX, Valkey 9.2)
SET lock:checkout:{userId} {requestId} NX EX 30
DELEX lock:checkout:{userId} IFEQ {requestId}

# Order status as a string key so transactions can check it
SET order_status:{orderId} pending

# On successful payment: confirm only if the order is still pending (EXEC conditions, Valkey 9.2)
MULTI
SET order_status:{orderId} paid
JSON.SET {orderId} $.status '"confirmed"'
DEL reservation:{orderId}
EXEC IFEQ order_status:{orderId} pending
# Null reply → another request already moved the order on: don't charge or confirm twice

# On abandoned checkout: a worker finds pending orders older than 10 minutes, then
MULTI
SET order_status:{orderId} cancelled
INCREX stock:{productId} BYINT 2
EXEC IFEQ order_status:{orderId} pending
# The same guard stops a late payment and the cleanup from both succeeding

# Idempotency key
SET idempotency:{key} {orderId} NX EX 86400

# Store order
JSON.SET {orderId} $ '{...order JSON...}'

# Order history index
ZADD user_orders:{userId} {timestamp} {orderId}
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/checkout/start` | Reserve inventory, create pending order |
| POST | `/api/checkout/payment` | Process payment |
| POST | `/api/checkout/confirm` | Confirm order after payment |
| POST | `/api/checkout/cancel` | Cancel and release inventory |
| GET | `/api/orders` | User's order history |
| GET | `/api/orders/:id` | Order details |

### Acceptance Criteria
- Inventory never goes negative even under concurrent checkouts
- Abandoned reservations auto-release after 10 minutes
- Duplicate payment submissions are safely rejected
- Order is only created after successful payment confirmation
- Full order history is queryable per user

---

## Challenge 11: Delivery with Geolocation

### Objective
Implement delivery tracking with real-time geolocation updates using Valkey Geospatial commands. Support delivery radius queries and ETA calculations.

### Technical Requirements

- **Geospatial Indexing**: Store delivery agent locations and warehouse positions using Valkey GEO commands.
- **Real-time Updates**: Delivery agents push location updates every 10 seconds.
- **Proximity Queries**: Find nearest warehouse to customer, nearest delivery agent to warehouse.
- **ETA Calculation**: Estimate delivery time based on distance and average speed.
- **Delivery Zones**: Define serviceable areas and validate delivery addresses.

### Valkey Commands & Data Structures

```
# Store warehouse locations
GEOADD warehouses 78.4347 17.4156 "HYD-WH-01"
GEOADD warehouses 78.3772 17.4435 "HYD-WH-02"
GEOADD warehouses 78.4867 17.3850 "HYD-WH-03"

# Store delivery agent locations (updated every 10s)
GEOADD delivery_agents 78.4100 17.4300 "agent_raj_001"
GEOADD delivery_agents 78.4500 17.4200 "agent_kumar_002"

# Find nearest warehouse to customer (within 15km)
GEOSEARCH warehouses FROMLONLAT 78.4347 17.4156 BYRADIUS 15 km ASC COUNT 3

# Find nearest delivery agent to warehouse
GEOSEARCH delivery_agents FROMLONLAT 78.4347 17.4156 BYRADIUS 5 km ASC COUNT 1

# Distance between agent and delivery address (both must be members of the same key)
GEOADD delivery_agents 78.4100 17.4300 "drop:DEL-HYD-98765"
GEODIST delivery_agents "agent_raj_001" "drop:DEL-HYD-98765" km

# Online agents: a field per agent that disappears if the agent stops reporting (hash field expiration)
HSETEX agents:online EX 30 FIELDS 1 agent_raj_001 {timestamp}
# Filter GEOSEARCH results with HMGET agents:online ... and skip agents with no field

# Serviceable zones keyed by geohash prefix (Path Hash, Valkey 9.2).
# A 4-character geohash cell is about 39 x 20 km, a 5-character cell about 5 x 5 km.
PHSET delivery_zones tepg FIELDS 2 zone HYD-METRO slaMinutes 120
PHSET delivery_zones tepg0 FIELDS 2 zone HYD-BANJARA slaMinutes 30

# Geohash of the customer address (11 characters)
GEOADD customer_locations 78.4347 17.4156 addr:0192d4e1-a2c8-7d4b-8f3e-1a9b5c7d2e4f
GEOHASH customer_locations addr:0192d4e1-a2c8-7d4b-8f3e-1a9b5c7d2e4f
# → "tepg0f6mhy0"

# Most specific zone covering the address; an empty reply means "not serviceable"
PHPREFIXES delivery_zones tepg0f6mhy0 COUNT 1 WITHVALUES
# → tepg0 zone HYD-BANJARA slaMinutes 30

# Store delivery tracking info (key = trackingId)
JSON.SET {trackingId} $ '{
  "trackingId": "DEL-HYD-98765",
  "orderId": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "agentId": "agent_raj_001",
  "status": "in_transit",
  "pickupLocation": {"lat": 17.4156, "lng": 78.4347},
  "dropLocation": {"lat": 17.4300, "lng": 78.4100},
  "currentLocation": {"lat": 17.4200, "lng": 78.4200},
  "estimatedArrival": "2025-05-22T11:30:00Z",
  "history": [
    {"status": "picked_up", "timestamp": "2025-05-22T10:00:00Z", "lat": 17.4156, "lng": 78.4347},
    {"status": "in_transit", "timestamp": "2025-05-22T10:15:00Z", "lat": 17.4200, "lng": 78.4200}
  ]
}'

# Pub/Sub for real-time location updates to frontend
PUBLISH delivery:location:{trackingId} '{"lat": 17.4250, "lng": 78.4150, "eta": "11:25"}'
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/delivery/:trackingId` | Get delivery status and location |
| GET | `/api/delivery/:trackingId/track` | SSE stream for real-time updates |
| POST | `/api/delivery/:trackingId/location` | Agent pushes location update |
| GET | `/api/delivery/check-serviceability?lat=&lng=` | Check if address is serviceable |
| GET | `/api/delivery/eta?from=&to=` | Estimate delivery time |

### Acceptance Criteria
- Delivery location updates in real-time on the frontend map
- Nearest warehouse selection is correct based on customer location
- ETA updates as delivery agent moves
- Non-serviceable areas are correctly rejected
- Location history is preserved for the full delivery lifecycle

---

## Challenge 12: Rate Limiting

### Objective
Implement API rate limiting to protect services from abuse. Support multiple strategies: fixed window, sliding window, and token bucket.

### Technical Requirements

- **Per-User Limits**: Authenticated users get higher limits than anonymous users.
- **Per-Endpoint Limits**: Different endpoints have different rate limits (e.g., search: 30/min, checkout: 5/min).
- **Sliding Window**: Use a sliding window algorithm for smooth rate limiting without burst edges.
- **Response Headers**: Return `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` headers.
- **Graceful Degradation**: Return 429 Too Many Requests with retry-after information.

### Valkey Commands & Data Structures

```
# Fixed Window in one atomic command (INCREX, Valkey 9.2)
INCREX ratelimit:{userId}:{endpoint}:{window} EX 60 ENX UBOUND {limit}
# Reply: [count, applied]. applied = 0 → over the limit: return 429.
# X-RateLimit-Remaining = limit - count. ENX sets the TTL only on the first request of the window.

# Sliding Window Log (precise but memory-intensive)
ZADD ratelimit:sliding:{userId}:{endpoint} {timestamp} {requestId}
ZREMRANGEBYSCORE ratelimit:sliding:{userId}:{endpoint} 0 {timestamp - windowSize}
ZCARD ratelimit:sliding:{userId}:{endpoint}
# Check: if count > limit, reject

# Token Bucket (Lua script for atomicity)
EVAL "
  local key = KEYS[1]
  local now = tonumber(ARGV[1])
  local rate = tonumber(ARGV[2])
  local capacity = tonumber(ARGV[3])
  local requested = tonumber(ARGV[4])

  local bucket = redis.call('HMGET', key, 'tokens', 'last_refill')
  local tokens = tonumber(bucket[1]) or capacity
  local last_refill = tonumber(bucket[2]) or now

  local elapsed = now - last_refill
  local refill = math.floor(elapsed * rate)
  tokens = math.min(capacity, tokens + refill)

  if tokens >= requested then
    tokens = tokens - requested
    redis.call('HMSET', key, 'tokens', tokens, 'last_refill', now)
    redis.call('EXPIRE', key, math.ceil(capacity / rate) + 1)
    return {1, tokens}
  end
  return {0, tokens}
" 1 ratelimit:bucket:{userId}:{endpoint} {now} {rate} {capacity} 1

# IP-based rate limiting for anonymous users
INCREX ratelimit:ip:{clientIp}:{endpoint}:{minute} EX 60 ENX UBOUND {limit}

# Per-endpoint limits by longest matching path prefix (Path Hash, Valkey 9.2)
PHSET ratelimit:rules /api FIELDS 3 anonymous 30 authenticated 100 window 60
PHSET ratelimit:rules /api/search FIELDS 3 anonymous 20 authenticated 60 window 60
PHSET ratelimit:rules /api/cart FIELDS 3 anonymous 10 authenticated 30 window 60
PHPREFIXES ratelimit:rules /api/cart/items/product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f COUNT 1 WITHVALUES
# → /api/cart anonymous 10 authenticated 30 window 60
```

The rules in the configuration below can be loaded into `ratelimit:rules`; store `/api/cart/*` as the path `/api/cart`.

### Rate Limit Configuration

```json
{
  "endpoints": {
    "/api/search": { "anonymous": 20, "authenticated": 60, "window": 60 },
    "/api/checkout/start": { "anonymous": 0, "authenticated": 5, "window": 60 },
    "/api/auth/login": { "anonymous": 5, "authenticated": 5, "window": 900 },
    "/api/products": { "anonymous": 30, "authenticated": 100, "window": 60 },
    "/api/cart/*": { "anonymous": 10, "authenticated": 30, "window": 60 }
  }
}
```

### API Response Headers

```
HTTP/1.1 429 Too Many Requests
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1716372600
Retry-After: 45
Content-Type: application/json

{"error": "rate_limit_exceeded", "message": "Too many requests. Try again in 45 seconds."}
```

### Acceptance Criteria
- Rate limits are enforced per user and per endpoint
- Anonymous users have stricter limits than authenticated users
- Response headers accurately reflect remaining quota
- 429 responses include actionable retry information
- Rate limiting does not add more than 2ms latency to requests

---

## Challenge 13: Real-time Recommendations

### Objective
Build a recommendation engine that suggests products based on user behavior (collaborative filtering), browsing history, and purchase patterns using Valkey data structures.

### Technical Requirements

- **Browsing History**: Track recently viewed products per user. Use this for "Recently Viewed" and "Continue Shopping" sections.
- **Collaborative Filtering**: "Users who bought X also bought Y" — use co-purchase matrices stored in Sorted Sets.
- **Category Affinity**: Track which categories a user browses most. Weight recommendations toward preferred categories.
- **Real-time Updates**: Recommendations update immediately as new interactions occur.
- **Diversity**: Avoid recommending the same items repeatedly. Mix familiar categories with discovery.

### Valkey Commands & Data Structures

```
# Recently viewed (capped list, newest first)
LPUSH user_history:{userId} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
LTRIM user_history:{userId} 0 49

# Co-purchase matrix: "bought with" relationships
# When user buys productA and productB together:
ZINCRBY copurchase:{productA} 1 {productB}
ZINCRBY copurchase:{productB} 1 {productA}

# Get top co-purchased products
ZREVRANGE copurchase:{productId} 0 9 WITHSCORES

# Category affinity (weighted by recency and action type)
ZINCRBY user_affinity:{userId} 1 category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b    # view
ZINCRBY user_affinity:{userId} 3 category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b    # add to cart
ZINCRBY user_affinity:{userId} 5 category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b    # purchase

# Get user's top categories
ZREVRANGE user_affinity:{userId} 0 4 WITHSCORES

# "Frequently bought together" for product page
ZREVRANGE copurchase:product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f 0 4

# Personalized feed: combine affinity + trending + history
# Use ZUNIONSTORE with weights for blended scoring
ZUNIONSTORE recommendations:{userId} 3
  user_affinity:{userId}
  trending:global:24h
  copurchase:{lastViewedProduct}
  WEIGHTS 3 1 2

# Exclude already purchased (user_purchased:{userId} is a sorted set: score = purchase time)
ZADD user_purchased:{userId} {timestamp} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
ZDIFF 2 recommendations:{userId} user_purchased:{userId} WITHSCORES

# Keep only candidates that pass catalog filters, using the search index (INKEYS, Search 1.3)
FT.SEARCH idx:products "@price:[0 {maxPrice}]" INKEYS 3 {productA} {productB} {productC} RETURN 2 name price

# "More like this": products within a similarity threshold of the last viewed one (Challenge 7)
FT.SEARCH idx:product_vectors "@embedding:[VECTOR_RANGE 0.2 $vec]=>{$YIELD_DISTANCE_AS: dist}"
  PARAMS 2 vec {embedding of last viewed product} SORTBY dist LIMIT 0 10 DIALECT 2

# Session-based recommendations (for anonymous users)
LPUSH session_history:{sessionId} product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f
EXPIRE session_history:{sessionId} 1800
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/recommendations/personalized` | Personalized product feed |
| GET | `/api/recommendations/similar/:productId` | "Customers also bought" |
| GET | `/api/recommendations/recently-viewed` | User's browsing history |
| GET | `/api/recommendations/trending-for-you` | Trending in user's preferred categories |
| POST | `/api/recommendations/events` | Record interaction event |

### Acceptance Criteria
- Recommendations are personalized based on actual user behavior
- New interactions immediately influence recommendations
- "Bought together" suggestions are based on real co-purchase data
- Anonymous users get session-based recommendations
- Already-purchased items are excluded from suggestions

---

## Challenge 14: Agentic Search

### Objective
Build an AI-powered search experience that understands natural language queries, maintains conversation context, and can perform multi-step reasoning to find products. Combine full-text search, vector search, and structured filters into an intelligent agent.

### Technical Requirements

- **Natural Language Understanding**: Parse queries like "I need a birthday gift for my 10-year-old nephew who likes science" into structured search parameters.
- **Multi-step Reasoning**: The agent can refine results by asking clarifying questions or combining multiple searches.
- **Conversation Memory**: Maintain search context across multiple turns using Valkey (e.g., "show me cheaper options" refers to the previous search).
- **Tool Use**: The agent has access to tools: `search_products`, `filter_by_price`, `get_reviews`, `check_availability`, `get_similar`.
- **Result Explanation**: Explain why each product was recommended in the context of the user's query.

### Valkey Commands & Data Structures

```
# Store conversation context
JSON.SET conversation:{sessionId} $ '{
  "sessionId": "sess_abc123",
  "userId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "turns": [
    {
      "role": "user",
      "content": "I need a birthday gift for my 10-year-old nephew who likes science",
      "timestamp": "2025-05-22T10:00:00Z"
    },
    {
      "role": "agent",
      "content": "Here are some science-themed gifts...",
      "searchParams": {
        "categories": ["category:0192d4e5-9c0d-7e1f-8a2b-3c4d5e6f7a8b", "category:0192d4e5-ad1e-7f2a-9b3c-4d5e6f7a8b9c"],
        "tags": ["science", "educational", "kids"],
        "priceRange": [500, 5000],
        "ageGroup": "8-12"
      },
      "results": ["product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f", "product:0192d4e6-3d5f-7b8c-9e0a-1b2c3d4e5f6a", "product:0192d4e6-4e6a-7c9d-8f1b-2c3d4e5f6a7b"],
      "timestamp": "2025-05-22T10:00:01Z"
    }
  ],
  "context": {
    "intent": "gift_search",
    "recipient": "nephew",
    "age": 10,
    "interests": ["science"],
    "budget": null
  }
}'
EXPIRE conversation:{sessionId} 1800

# Agent tool results cache (avoid re-running expensive searches)
SET agent_cache:{queryHash} '{...results...}' EX 300

# Semantic cache: reuse an answer when a new question means the same as a cached one
FT.CREATE idx:semcache ON HASH PREFIX 1 semcache:
  SCHEMA
    embedding VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE
    model TAG
HSET semcache:{queryHash} model {modelName} answer '{...agent response...}' embedding {float16 bytes}
EXPIRE semcache:{queryHash} 3600
FT.SEARCH idx:semcache "@model:{modelName} @embedding:[VECTOR_RANGE 0.08 $q]=>{$YIELD_DISTANCE_AS: dist}"
  SORTBY dist LIMIT 0 1 RETURN 2 answer dist
  PARAMS 2 q {float16 bytes of the new question}
  DIALECT 2
# A hit returns the cached answer; a miss runs the agent and stores the result.
# Tune the radius (0.08 here) on real questions: too high returns wrong answers.

# The search_products tool: keyword and semantic ranking fused in one call (FT.HYBRID, Challenge 7)
FT.HYBRID idx:product_vectors
  SEARCH "@description:(science | experiment | telescope)"
  VSIM @embedding $q KNN 2 K 30 FILTER "@price:[500 5000]"
  COMBINE RRF 4 CONSTANT 60 YIELD_SCORE_AS rrf
  LOAD 3 @__key @name @price
  PARAMS 2 q {float16 bytes}

# Search intent classification (pre-computed embeddings for intent matching)
FT.SEARCH idx:intent_vectors
  "*=>[KNN 1 @embedding $query_vec AS score]"
  PARAMS 2 query_vec {encoded_query}
  DIALECT 2

# User preference learning (long-term)
JSON.SET user_preferences:{userId} $ '{
  "pricePreference": "mid-range",
  "favoriteCategories": ["category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b", "category:0192d4e5-ad1e-7f2a-9b3c-4d5e6f7a8b9c"],
  "brandPreferences": ["Samsung", "Sony"],
  "avoidCategories": ["category:0192d4e3-7b1c-7d4e-8a2f-9c3b5d6e0f1a"]
}'
```

### Agent Tools Definition

```json
{
  "tools": [
    {
      "name": "search_products",
      "description": "Search products by keywords, category, and filters",
      "parameters": {
        "query": "string",
        "categories": "string[]",
        "tags": "string[]",
        "minPrice": "number",
        "maxPrice": "number",
        "minRating": "number"
      }
    },
    {
      "name": "semantic_search",
      "description": "Find products by meaning using vector similarity",
      "parameters": { "naturalLanguageQuery": "string", "limit": "number" }
    },
    {
      "name": "get_product_details",
      "description": "Get full details including reviews for a specific product",
      "parameters": { "productId": "string" }
    },
    {
      "name": "check_availability",
      "description": "Check if product is in stock and deliverable",
      "parameters": { "productId": "string", "postalCode": "string" }
    },
    {
      "name": "find_similar",
      "description": "Find products similar to a given product",
      "parameters": { "productId": "string", "limit": "number" }
    },
    {
      "name": "ask_clarification",
      "description": "Ask the user a clarifying question",
      "parameters": { "question": "string", "options": "string[]" }
    }
  ]
}
```

### API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/agent/search` | Send natural language query to agent |
| GET | `/api/agent/conversation/:sessionId` | Get conversation history |
| POST | `/api/agent/feedback` | User feedback on results (thumbs up/down) |

### Request/Response Example

```json
// Request
{
  "sessionId": "sess_abc123",
  "message": "I need a birthday gift for my 10-year-old nephew who likes science"
}

// Response
{
  "sessionId": "sess_abc123",
  "response": "Here are some great science gifts for a 10-year-old! I focused on educational toys and experiment kits:",
  "results": [
    {
      "productId": "product:0192d4e6-5f7b-7d0e-8a2c-3d4e5f6a7b8c",
      "name": "National Geographic Science Kit",
      "price": 2499,
      "reason": "Highly rated science experiment kit designed for ages 8-12"
    },
    {
      "productId": "product:0192d4e6-6a8c-7e1f-9b3d-4e5f6a7b8c9d",
      "name": "Kids Starter Telescope",
      "price": 3999,
      "reason": "Perfect for a budding astronomer, includes star chart"
    }
  ],
  "followUp": "Would you like me to filter by a specific budget, or show options in a particular science area (chemistry, astronomy, robotics)?",
  "context": { "intent": "gift_search", "refinements_available": true }
}
```

### Acceptance Criteria
- Agent correctly interprets natural language queries into search parameters
- Conversation context is maintained across multiple turns
- "Show me cheaper options" correctly references the previous search
- Agent uses multiple tools in sequence when needed
- Results include explanations relevant to the user's stated needs
- Response time is under 3 seconds for the full agent pipeline

---

## General Guidelines

### Valkey Connection

All services should connect to Valkey at `localhost:6379` by default, configurable via environment variable:

```
VALKEY_URL=redis://localhost:6379
```

### Access Control with ACL Roles (Valkey 9.2)

Give each service its own user, and define its permissions once as a role:

```
ACL SETROLE cart-service ~cart:* ~coupon:* ~coupon_uses:* +@read +@write +@hash -@dangerous -ft.create -ft.dropindex
ACL SETUSER cart-svc on >{password from your .env} role=cart-service
```

Changing the role updates every user that holds it. A user can add permissions on top of a role but can't remove any. Keep passwords in environment variables, not in code.

`-@dangerous` does not cover the search admin commands: `FT.CREATE` and `FT.DROPINDEX` are only in `@write` and `@search`. A role that grants `+@write` or `+@search` should also add `-ft.create -ft.dropindex` unless the service manages indexes.

### Cluster Mode

Multi-key commands and `EXEC` conditions need all their keys in one hash slot. Put the shared part of the key in braces, for example `order_status:{order:0192d4e8-...}` and `reservation:{order:0192d4e8-...}`.

### Optional: Operations Features in 9.2

- **Forkless snapshots**: `forkless-infrastructure-enabled yes` (startup only, 4 extra bytes per key) and `forkless-policy prefer-forkless`. `BGSAVE` then runs on a background thread without fork memory overhead.
- **Compressed replication**: `repl-compression` with LZ4 cut replication bandwidth by 52% in the release benchmark.
- **Priority connections**: `priority-subnets` and `maxclients-reserved` keep admin connections available under load.

### Key Naming Convention

Since entity IDs already include the domain prefix (`user:uuid`, `product:uuid`), Valkey keys for primary entities **use the ID directly as the key**. For derived/secondary data structures, append qualifiers:

```
# Primary entity storage — the key IS the entity ID
user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e          → user JSON document
product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f       → product JSON document
order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b         → order JSON document

# Derived data — use {purpose}:{entityId} or {purpose}:{qualifier}
cart:user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e     → user's cart hash
session:0192d4f0-1a2b-7c3d-8e4f-5a6b7c8d9e0f       → session token
trending:global:1h                                   → global trending sorted set
trending:category:0192d4e2-1f5a-7c3d-9b2e-8a4f6d0c1e3b:1h → category trending
ratelimit:user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e:/api/search:1716372600
```

This means `JSON.SET` and `JSON.GET` use the entity ID directly as the key:
```
JSON.SET product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f $ '{...}'
JSON.GET user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e
```

Because UUIDv7 is lexicographically sortable by time, you can use `SCAN` with a prefix pattern to find all keys for entities created in a time range, or use `ZRANGEBYLEX` on sorted sets containing prefixed UUIDv7 members.

### Error Handling

All API responses should follow this error format:

```json
{
  "error": "error_code",
  "message": "Human-readable description",
  "details": {}
}
```

### Performance Targets

| Operation | Target Latency |
|-----------|---------------|
| Key-value read | < 1ms |
| JSON document read | < 5ms |
| Full-text search | < 10ms |
| Vector search (10K docs) | < 10ms |
| Geospatial query | < 5ms |
| Rate limit check | < 2ms |

Good luck building! 🚀
