# 03. Shopping cart with coupons

> HACKATHON.md: Challenge 3. Depends on: 00-platform, 01-auth (sessions, login hook), 02-catalog (product read models). Used by: 10-checkout (reads the cart and the price function, increments and releases `coupon_uses:<CODE>`), 04-trending, 08-analytics and 13-recommendations (the `add_to_cart` entries this feature appends to `events:interaction`), 14-agentic-search (none directly).

## 1. Goal and scope

Shoppers keep a cart while browsing, signed in or not. Signed-in carts persist across browsers and devices for 7 days after the last change. A guest cart lives behind a guest cookie and merges into the user's cart on login or registration. Signed-in shoppers can apply one coupon; the cart shows the subtotal, discount, total and included GST at current prices on every read.

Decisions:

- The cart is a Valkey hash `cart:<ownerId>` on `valkey-state` (AOF, `noeviction`). It is not in PostgreSQL: a cart is not a business fact until checkout (conventions section 3, RPO 1 s).
- `ownerId` is `user:<uuid>` or `guest:<id>`, where `<id>` is `secrets.token_urlsafe(16)` from the cookie `__Host-guest`.
- Prices always come from the product read model (`product:<uuid>`), never from the client. A price lock holds the price seen when the line was added for 15 minutes; the shopper pays the lower of the locked and the current price while it lives.
- Limits: quantity 1 to 10 per line (the `order_items` CHECK), at most 50 lines per cart.
- Coupon definitions live in PostgreSQL `coupons` and are projected to `coupon:<CODE>`. Applying a coupon only checks it. Using it (incrementing `coupon_uses:<CODE>` and inserting `coupon_redemptions`) happens at checkout, designed in [10-checkout](10-checkout.md).
- This feature owns the counter `coupon_uses:<CODE>`: the coupon projector seeds it from PostgreSQL with `SET ... NX`; checkout (10) increments it at start and releases it on cancel or expiry.
- Add-to-cart interactions are recorded by the cart service, not by the browser: after `cart_upsert.lua` reports a quantity increase, the service appends one `add_to_cart` entry to `events:interaction` (feature 04's stream), so a client can't add trending points without changing a cart.

Out of scope: checkout, stock reservation, shipping cost, saved-for-later lists, multiple coupons per cart, coupon administration endpoints (coupons are seeded or inserted by operators in PostgreSQL).

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Cart as a Valkey Hash, field = productId, value = quantity | `cart:<ownerId>` hash; fields `product:<uuid>` → qty, plus `price_lock:product:<uuid>` and `coupon` | `test_add_item_writes_hash_field` |
| Add item, remove item, update quantity, clear cart | `POST /api/cart/items` (`cart_upsert.lua` mode `add`), `DELETE /api/cart/items/:productId` (`HDEL`), `PATCH` (mode `set`), `DELETE /api/cart` (`DEL`) | contract tests per endpoint |
| Coupon definitions with rules (percentage, fixed, minimum order, expiry, usage limits) | PG `coupons`; read model `coupon:<CODE>` | `test_coupon_projection_expands_categories` |
| Coupon validation: expiry, minimum order, usage count, applicable categories | `coupon_problem()` in `features/cart/pricing.py`, section 3 | `test_coupon_rules_*` (unit, one per rule) |
| Guest carts tied to a session ID, merged on login | `cart:guest:<id>` from `__Host-guest`; `cart_merge.lua` called by login and register (feature 01) | `test_login_merges_guest_cart` |
| Endpoints: GET cart, POST items, PATCH/DELETE item, DELETE cart, POST/DELETE coupon | Section 4 | contract tests |
| Cart persists across browser sessions for logged-in users | Keyed by user ID, not by cookie; 7-day TTL refreshed on every write | `test_cart_survives_new_session` |
| Guest carts merge into user cart on login | Merge rule in section 5: sum, cap 10, max 50 lines, guest deleted | `test_merge_sums_and_caps`, `test_merge_drops_lines_over_50`, `test_merge_twice_is_a_no_op` |
| Coupons validate all rules before applying | `POST /api/cart/coupon` returns `422` with the first failing rule | `test_apply_coupon_rejects_*` |
| A user cannot use the same coupon twice | Apply: `coupon_redemptions` lookup → `409 coupon_already_used` (the same status as checkout, feature 10). Guarantee: PK `(coupon_id, user_id)` on `coupon_redemptions`, inserted in the checkout transaction (feature 10) | `test_apply_coupon_already_redeemed_is_409`; feature 10 race test |
| Cart shows real-time price calculations with discount | Every `GET /api/cart` reads current prices and re-validates the coupon | `test_cart_reprices_after_product_update` |
| Price lock (HSETEX field TTL, HACKATHON example) | `price_lock:<productId>` via `HSETEX ... FNX EX 900` inside `cart_upsert.lua` | `test_price_lock_expires_after_15_minutes` |
| Global usage limit with `INCREX coupon_uses:{code} UBOUND` | Seeded by the coupon projector (`SET ... NX` from `used_count` + pending orders); read at apply time (`GET`); incremented at checkout only (feature 10) | `test_apply_coupon_exhausted_is_409`, `test_coupon_projection_seeds_uses_once` |
| Add-to-cart events for trending (Challenge 4) | The cart service appends `type add_to_cart` to `events:interaction` when `cart_upsert.lua` reports an increase (section 5) | `test_cart_add_appends_add_to_cart`, `test_set_without_increase_appends_nothing` |

## 3. Data model

### PostgreSQL

From [`schema.sql`](../schema.sql):

```sql
CREATE TABLE coupons (
  id                       uuid PRIMARY KEY DEFAULT uuidv7(),
  code                     text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{3,32}$'),
  type                     text NOT NULL CHECK (type IN ('percentage', 'fixed')),
  value                    integer NOT NULL CHECK (value > 0),
  min_order_amount         bigint NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0),
  max_discount_amount      bigint CHECK (max_discount_amount > 0),
  valid_from               timestamptz NOT NULL,
  valid_until              timestamptz NOT NULL,
  usage_limit              integer CHECK (usage_limit > 0),           -- NULL = unlimited
  used_count               integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  applicable_category_ids  uuid[] NOT NULL DEFAULT '{}',               -- empty = every category
  active                   boolean NOT NULL DEFAULT true,
  ...
  CHECK (valid_until > valid_from),
  CHECK (type <> 'percentage' OR value <= 100),
  CHECK (usage_limit IS NULL OR used_count <= usage_limit)
);

CREATE TABLE coupon_redemptions (
  coupon_id    uuid NOT NULL REFERENCES coupons (id),
  user_id      uuid NOT NULL REFERENCES users (id),
  order_id     uuid NOT NULL UNIQUE REFERENCES orders (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (coupon_id, user_id)          -- a user redeems a coupon once
);
```

The cart feature reads these tables; it never writes them. `categories` (parent links) is read by the coupon projection.

Coupon read model (projector, aggregate `coupon`). `applicable_category_ids` is expanded to every descendant category, so a coupon for "Electronics" applies to a phone in "Electronics / Smartphones / Android" without walking the tree at request time:

```sql
WITH RECURSIVE c AS (
  SELECT id, code, type, value, min_order_amount, max_discount_amount, valid_from, valid_until,
         usage_limit, used_count, applicable_category_ids, active, version
  FROM coupons WHERE id = :coupon_id
), tree AS (
  SELECT cat.id FROM categories cat, c WHERE cat.id = ANY (c.applicable_category_ids)
  UNION
  SELECT ch.id FROM categories ch JOIN tree t ON ch.parent_id = t.id
)
SELECT jsonb_build_object(
  'id', 'coupon:' || c.id, 'code', c.code, 'type', c.type, 'value', c.value,
  'minOrderAmount', c.min_order_amount, 'maxDiscountAmount', c.max_discount_amount,
  'validFromTs', extract(epoch FROM c.valid_from)::bigint, 'validUntilTs', extract(epoch FROM c.valid_until)::bigint,
  'usageLimit', c.usage_limit, 'usedCount', c.used_count,
  'applicableCategoryIds', (SELECT coalesce(jsonb_agg('category:' || x ORDER BY x), '[]') FROM unnest(c.applicable_category_ids) x),
  'eligibleCategoryIds', (SELECT coalesce(jsonb_agg('category:' || id ORDER BY id), '[]') FROM tree),
  'active', c.active, 'version', c.version) AS doc
FROM c;
```

Result for `VALKEY10` on Electronics (run on the test database, IDs shortened):

```json
{"id": "coupon:01a22ead-...", "code": "VALKEY10", "type": "percentage", "value": 10, "active": true, "version": 1,
 "usedCount": 342, "usageLimit": 1000, "validFromTs": 1793491200, "validUntilTs": 1798761599,
 "minOrderAmount": 500, "maxDiscountAmount": 1000,
 "applicableCategoryIds": ["category:0192d4e2-1f5a-..."],
 "eligibleCategoryIds": ["category:0192d4e2-1f5a-...", "category:0192d4e2-3a7b-...", "category:0192d4e2-4c8d-..."]}
```

When a category is created or moved (`events:category`), the projector re-projects the coupons whose applicable categories are that category or one of its ancestors:

```sql
SELECT id FROM coupons c
WHERE EXISTS (
  WITH RECURSIVE up AS (
    SELECT id, parent_id FROM categories WHERE id = :category_id
    UNION SELECT p.id, p.parent_id FROM categories p JOIN up ON p.id = up.parent_id
  ) SELECT 1 FROM up WHERE up.id = ANY (c.applicable_category_ids));
```

Seeding `coupon_uses:<CODE>` (coupon projector, after it writes `coupon:<CODE>`, on every coupon event and on `flask projections rebuild coupon`). The counter counts confirmed uses (`used_count`) plus orders still `pending` with the coupon, because checkout start increments it before confirm:

```sql
SELECT c.code, c.used_count + (SELECT count(*) FROM orders o WHERE o.coupon_id = c.id AND o.status = 'pending') AS uses
FROM coupons c WHERE c.id = :coupon_id;
-- VALKEY10 with used_count 342, one pending, one cancelled and one confirmed order -> uses 343
```

```
SET coupon_uses:VALKEY10 343 NX   -> OK     (first projection)
SET coupon_uses:VALKEY10 343 NX   -> (nil)  (later events never overwrite a live counter)
```

`NX` keeps the projector from racing a checkout: once the counter exists, only checkout's `INCREX` changes it. Without the seed, a missing counter would start at 0 while PostgreSQL already counts 342 uses, and checkout start would admit up to `usage_limit` more uses before confirm refuses them.

Already-redeemed check (only for a signed-in user with a coupon in the cart):

```sql
SELECT 1 FROM coupon_redemptions WHERE coupon_id = :coupon_id AND user_id = :user_id;
```

### Valkey (`valkey-state`)

| Key | Type | TTL |
|-----|------|-----|
| `cart:user:<uuid>`, `cart:guest:<id>` | Hash: `product:<uuid>` → quantity; `price_lock:product:<uuid>` → whole rupees (field TTL 900 s); `coupon` → code | 604800 s, refreshed on every write |
| `coupon:<CODE>` | JSON read model | none |
| `coupon_uses:<CODE>` | Counter: pending plus confirmed uses. Owned by this feature; seeded by the coupon projector, incremented and released by checkout (10) | none |
| `events:interaction` | Stream (feature 04), `MAXLEN ~ 1000000`; this feature appends `type add_to_cart` entries | none |
| `product:<uuid>` | JSON read model (feature 02); read `$.name`, `$.price.amount`, `$.categoryId`, `$.status` | none |

Lines are the fields that start with `product:`. `HLEN` counts lock and coupon fields too, so the scripts count lines by prefix.

All writes that need a check go through one Lua script (`platform/scripts/cart_upsert.lua`, verified), because a `MULTI` on the shared GLIDE client is not safe (conventions section 9):

```lua
-- KEYS[1] = cart:<ownerId>
-- ARGV[1] = product field (product:<uuid>)   ARGV[2] = quantity (1..10)
-- ARGV[3] = mode: 'add' (POST, adds to the line) or 'set' (PATCH, line must exist)
-- ARGV[4] = unit price to lock (whole rupees)  ARGV[5] = max lines (50)
-- ARGV[6] = max quantity per line (10)       ARGV[7] = cart TTL s (604800)  ARGV[8] = lock TTL s (900)
-- Returns {status, quantity, increase}: status 1 ok, -1 line not found (set), -2 too many lines, -3 quantity over max;
-- increase = new quantity minus the old one (0 or negative for a set that lowers or keeps it, 0 on errors)
local cart, field = KEYS[1], ARGV[1]
local qty, mode = tonumber(ARGV[2]), ARGV[3]
local max_lines, max_qty = tonumber(ARGV[5]), tonumber(ARGV[6])
local cur = tonumber(server.call('HGET', cart, field))
if mode == 'set' then
  if not cur then return {-1, 0, 0} end
else
  if cur then
    qty = cur + qty
  else
    local lines = 0
    for _, f in ipairs(server.call('HKEYS', cart)) do
      if string.sub(f, 1, 8) == 'product:' then lines = lines + 1 end
    end
    if lines >= max_lines then return {-2, lines, 0} end
  end
end
if qty > max_qty then return {-3, cur or 0, 0} end
server.call('HSET', cart, field, qty)
server.call('HSETEX', cart, 'FNX', 'EX', ARGV[8], 'FIELDS', 1, 'price_lock:' .. field, ARGV[4])
server.call('EXPIRE', cart, ARGV[7])
return {1, qty, qty - (cur or 0)}
```

Verified replies (GLIDE `invoke_script`):

| Call | Reply |
|------|-------|
| add 2 to an empty cart, price 89999 | `[1, 2, 2]`; `HTTL` lock 900, line field -1, key `TTL` 604800 |
| add 3 more, price now 11111 | `[1, 5, 3]`; lock still `89999` (`FNX` keeps a live lock) |
| add 6 more | `[-3, 5, 0]` (would be 11) |
| set 7 | `[1, 7, 2]` |
| set 3 | `[1, 3, -4]` |
| set 3 again | `[1, 3, 0]` |
| set a product not in the cart | `[-1, 0, 0]` |
| add a 51st line | `[-2, 50, 0]`; adding 1 to an existing line of a full cart still works: `[1, 2, 1]` |

#### Add-to-cart events

When the script returns status `1` with `increase > 0` (every successful `POST /api/cart/items` in mode `add`, and a `PATCH` that raises the quantity), the cart service calls feature 04's `interactions.record("add_to_cart", product_id, viewer_id)`, which appends one entry to `events:interaction` with the fields of 04's stream definition (`type productId categoryId viewerId ts`):

```
XADD events:interaction MAXLEN ~ 1000000 * type add_to_cart productId product:0192d4e6-2c4e-... categoryId category:0192d4e2-4c8d-... viewerId user:0192d4e0-... ts 1796082536
-> "1796082536422-0"
```

- `categoryId` is the product's leaf category from the read model (`$.categoryId`), filled in by `interactions.record()`.
- `viewerId` is the cart owner: `user:<uuid>` when signed in, else `guest:<guestId>` (the `__Host-guest` value, as feature 04 uses it).
- `ts` is the API server's clock in Unix seconds.
- One entry per write, whatever the increase: trending weighs an add-to-cart by event, not by units (feature 04).
- Nothing is appended for a lowered or unchanged quantity, a removal, a clear, a rejected write (`-1`, `-2`, `-3`) or a guest cart merge (the guest's adds were already recorded).
- The `XADD` runs after the script, outside it: the stream is approximate (conventions section 3). If it fails, the cart write still succeeds and the service logs `cart.interaction_append_failed`.

Because the server records add-to-cart, `POST /api/events/add-to-cart` and `type add_to_cart` on `POST /api/recommendations/events` are accepted no-ops (`202`, nothing appended), like `/api/events/purchase` (features 04 and 13).

Other commands:

```
HGETALL cart:user:0192d4e0-...
-> {"product:0192d4e6-2c4e-...": "10", "price_lock:product:0192d4e6-2c4e-...": "89999", "coupon": "WELCOME50", ...}
HEXPIRETIME cart:user:0192d4e0-... FIELDS 2 price_lock:product:p1 price_lock:product:p2
-> 1) 1796080718  2) -2          (-2: no such field, the lock expired)
HDEL cart:user:0192d4e0-... product:0192d4e6-2c4e-... price_lock:product:0192d4e6-2c4e-...   -> 2
DEL cart:user:0192d4e0-...                                                                    -> 1
HSET cart:user:0192d4e0-... coupon VALKEY10   then   EXPIRE cart:user:0192d4e0-... 604800    (Batch is_atomic=True)
HDEL cart:user:0192d4e0-... coupon
JSON.GET product:0192d4e6-2c4e-... $.name $.price.amount $.categoryId $.status
-> {"$.name":["Galaxy Ultra Pro 256GB"],"$.price.amount":[89999],"$.categoryId":["category:0192d4e2-4c8d-..."],"$.status":["active"]}
JSON.GET product:<missing> ...   -> nil
JSON.GET coupon:VALKEY10         -> the document above
GET coupon_uses:VALKEY10         -> "342" or nil
```

A cart read is two round trips: `HGETALL`, then one non-atomic GLIDE `Batch` with `HEXPIRETIME` for the lock fields, one `JSON.GET` per line, and, when a coupon is set, `JSON.GET coupon:<CODE>` and `GET coupon_uses:<CODE>`. The batch is not atomic on purpose: it only reads.

Cluster mode: `cart_merge.lua` touches `cart:user:<uuid>` and `cart:guest:<id>`, which would need a shared hash tag. The guest ID is not known when the user cart is created, so in cluster mode the merge would run as a read of the guest cart plus `cart_upsert.lua` per line on the user cart, then `DEL` of the guest cart. v1 is standalone.

### Pricing (pure Python, `features/cart/pricing.py`)

Ran with the asserts shown (Python 3.14):

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class Line:
    product_id: str
    category_id: str
    quantity: int
    current_price: int          # whole rupees, from the product read model
    locked_price: int | None    # live price_lock field, or None


@dataclass(frozen=True)
class Coupon:
    code: str
    type: str                   # 'percentage' | 'fixed'
    value: int
    min_order_amount: int
    max_discount_amount: int | None
    valid_from_ts: int
    valid_until_ts: int
    usage_limit: int | None
    eligible_category_ids: frozenset[str]   # empty = every category
    active: bool


def unit_price(line: Line) -> int:
    """The shopper pays the lower of the locked and the current price while the lock lives."""
    if line.locked_price is None:
        return line.current_price
    return min(line.locked_price, line.current_price)


def coupon_problem(c: Coupon, lines: list[Line], now_ts: int, uses: int, already_redeemed: bool) -> str | None:
    """Return None when the coupon applies, else the reason code. Checks run in this order."""
    if not c.active:
        return "coupon_inactive"
    if now_ts < c.valid_from_ts:
        return "coupon_not_started"
    if now_ts > c.valid_until_ts:
        return "coupon_expired"
    if c.usage_limit is not None and uses >= c.usage_limit:
        return "coupon_exhausted"
    if already_redeemed:
        return "coupon_already_used"
    if eligible_subtotal(c, lines) == 0:
        return "coupon_not_applicable"
    if eligible_subtotal(c, lines) < c.min_order_amount:
        return "min_order_not_met"
    return None


def eligible_subtotal(c: Coupon, lines: list[Line]) -> int:
    return sum(unit_price(l) * l.quantity for l in lines
               if not c.eligible_category_ids or l.category_id in c.eligible_category_ids)


def discount(c: Coupon, lines: list[Line]) -> int:
    base = eligible_subtotal(c, lines)
    if c.type == "percentage":
        d = base * c.value // 100                       # rounds down (conventions section 5)
        if c.max_discount_amount is not None:
            d = min(d, c.max_discount_amount)
    else:
        d = c.value
    return min(d, base)                                 # never more than the eligible lines


def tax_included(total: int) -> int:
    return (total * 18 + 59) // 118
```

Rules:

- `subtotal` = sum of `unit_price × quantity` over available lines (product read model exists and `status = 'active'`). Unavailable lines are shown with `available: false` and left out of every sum.
- The minimum order applies to the **eligible** subtotal (the lines the coupon covers), so cheap unrelated items can't unlock a category coupon.
- `uses` = `max(GET coupon_uses:<CODE> or 0, usedCount)`.
- `total = subtotal − discount`; `taxIncluded = tax_included(total)` (GST included, conventions section 5). Shipping is added at checkout (features 10 and 11).
- Worked example (asserted): phone 89999 in Android + 2 books at 349 with a live lock of 299; `VALKEY10` (10% on Electronics, max 1000, min 500) → eligible 89999, discount 1000 (8999 capped), subtotal 90597, total 89597, tax included 13667. `VALKEY10` on a 1999 phone gives 199 (199.9 rounds down).

## 4. API

The owner is the signed-in user (`g.user_id`) or, otherwise, the guest ID from `__Host-guest`. The guest cookie is set on the first guest write: `__Host-guest=<token_urlsafe(16)>; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`. A cookie value that doesn't match `^[A-Za-z0-9_-]{22}$` is ignored and replaced. Unsafe methods need `Content-Type: application/json` and, with a session, `X-CSRF-Token`.

Every success response except `DELETE /api/cart` returns the cart:

```json
{
  "ownerId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "items": [
    {"productId": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f", "name": "Galaxy Ultra Pro 256GB",
     "quantity": 1, "unitPrice": 89999, "currentPrice": 89999, "priceLockedUntil": "2026-11-30T23:15:00Z",
     "lineTotal": 89999, "available": true}
  ],
  "itemCount": 1,
  "subtotal": 89999,
  "coupon": {"code": "VALKEY10", "valid": true, "reason": null, "discount": 1000, "verified": true},
  "discount": 1000,
  "total": 88999,
  "taxIncluded": 13576,
  "currency": "INR",
  "limits": {"maxLines": 50, "maxQuantity": 10}
}
```

`ownerId` is `null` for a visitor with no guest cookie (empty cart). Guest carts show `guest` as `ownerId`, never the cookie value.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/cart` | optional | none | `200` cart | `503 dependency_unavailable` |
| POST | `/api/cart/items` | optional | `{"productId": "product:<uuid>", "quantity": 1..10}` (default 1); adds to an existing line | `200` cart; sets `__Host-guest` for a new guest | `400 invalid_id`, `400 validation_error`, `404 product_not_found` (no read model or not `active`), `409 quantity_limit` (`details.max`, `details.current`), `409 cart_full` (`details.maxLines`), `403 csrf_failed`, `429 rate_limit_exceeded` |
| PATCH | `/api/cart/items/:productId` | optional | `{"quantity": 1..10}` (absolute) | `200` cart | `400 invalid_id`, `400 validation_error` (0 is not allowed: use DELETE), `404 cart_item_not_found`, `403`, `429` |
| DELETE | `/api/cart/items/:productId` | optional | none | `200` cart (idempotent) | `400 invalid_id`, `403`, `429` |
| DELETE | `/api/cart` | optional | none | `204` | `403`, `429` |
| POST | `/api/cart/coupon` | session | `{"code": "valkey10"}` (upper-cased, then `^[A-Z0-9]{3,32}$`) | `200` cart with the coupon | `401 authentication_required` (guests), `400 validation_error`, `404 coupon_not_found`, `422 coupon_inactive`, `422 coupon_not_started`, `422 coupon_expired`, `409 coupon_exhausted`, `409 coupon_already_used`, `422 coupon_not_applicable`, `422 min_order_not_met` (`details.minOrderAmount`, `details.eligibleSubtotal`), `403`, `429` |
| DELETE | `/api/cart/coupon` | optional | none | `200` cart | `403`, `429` |

A coupon that stops applying after it was stored (the cart shrank, it expired) stays in the cart with `"valid": false, "reason": "<code>"` and a discount of 0, so it applies again if the cart grows. Checkout (feature 10) refuses an invalid coupon.

Coupons need a signed-in user because "once per user" can't be checked for a guest. A guest cart can carry a coupon only through the merge, when the user cart has none, and it is validated on the next read.

## 5. Flows

### Add item

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant V as valkey-state
  B->>API: POST /api/cart/items {productId, quantity}
  Note over API: owner = g.user_id or guest cookie (new guest: mint ID)
  API->>V: JSON.GET product:uuid $.price.amount $.categoryId $.status
  alt missing or not active
    API-->>B: 404 product_not_found
  else active
    API->>V: EVALSHA cart_upsert KEYS cart:ownerId ARGV product:uuid qty add price 50 10 604800 900
    alt -2 or -3
      API-->>B: 409 cart_full or quantity_limit
    else 1 with increase above 0
      API->>V: interactions.record add_to_cart, XADD events:interaction (feature 04)
      API->>V: HGETALL cart:ownerId, then Batch HEXPIRETIME + JSON.GET per line
      API-->>B: 200 cart (+ Set-Cookie __Host-guest)
    end
  end
```

### Apply coupon

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant V as valkey-state
  participant PG as PostgreSQL
  B->>API: POST /api/cart/coupon with JSON body code
  API->>V: JSON.GET coupon:CODE
  alt nil
    API-->>B: 404 coupon_not_found
  else found
    API->>V: GET coupon_uses:CODE
    API->>V: HGETALL cart:user:uuid, then Batch JSON.GET per line
    API->>PG: SELECT 1 FROM coupon_redemptions WHERE coupon_id = $1 AND user_id = $2
    Note over API: coupon_problem(): active, dates, usage, redeemed, categories, minimum
    alt a rule fails
      API-->>B: 422 reason (409 for coupon_already_used)
    else applies
      API->>V: Batch(atomic) HSET cart:user:uuid coupon CODE, EXPIRE 604800
      API-->>B: 200 cart with discount
    end
  end
```

### Guest cart merge on login

Called by `POST /api/auth/login` and `POST /api/auth/register` (feature 01) when a valid `__Host-guest` cookie is present. Merge rule:

1. For each guest line, add its quantity to the user's line for the same product, capped at 10.
2. A product the user doesn't have becomes a new line while the user cart has fewer than 50 lines; the rest are dropped and counted.
3. A live guest price lock is copied with its remaining TTL only when the user has no lock for that product.
4. The guest coupon is kept only when the user cart has none (`HSETNX`); it is re-validated on read.
5. The guest cart is deleted; the user cart TTL is reset to 7 days.

`platform/scripts/cart_merge.lua` (verified):

```lua
-- KEYS[1] = cart:user:<uuid> (target)   KEYS[2] = cart:guest:<id> (source)
-- ARGV[1] = max lines (50)   ARGV[2] = max quantity per line (10)   ARGV[3] = cart TTL s (604800)
-- Returns {merged lines, dropped lines, capped lines}; {-1, 0, 0} when the guest cart does not exist.
local user, guest = KEYS[1], KEYS[2]
local max_lines, max_qty = tonumber(ARGV[1]), tonumber(ARGV[2])
if server.call('EXISTS', guest) == 0 then return {-1, 0, 0} end
local g = server.call('HGETALL', guest)
local lines = 0
for _, f in ipairs(server.call('HKEYS', user)) do
  if string.sub(f, 1, 8) == 'product:' then lines = lines + 1 end
end
local merged, dropped, capped = 0, 0, 0
for i = 1, #g, 2 do
  local f, v = g[i], g[i + 1]
  if string.sub(f, 1, 8) == 'product:' then
    local cur = tonumber(server.call('HGET', user, f))
    local add = tonumber(v)
    if cur == nil and lines >= max_lines then
      dropped = dropped + 1
    else
      if cur == nil then lines = lines + 1 end
      local q = (cur or 0) + add
      if q > max_qty then q = max_qty; capped = capped + 1 end
      server.call('HSET', user, f, q)
      merged = merged + 1
      local lock = 'price_lock:' .. f
      local ttl = server.call('HPTTL', guest, 'FIELDS', 1, lock)[1]
      if ttl > 0 then
        server.call('HSETEX', user, 'FNX', 'PX', ttl, 'FIELDS', 1, lock, server.call('HGET', guest, lock))
      end
    end
  elseif f == 'coupon' then
    server.call('HSETNX', user, 'coupon', v)
  end
end
server.call('DEL', guest)
if server.call('EXISTS', user) == 1 then server.call('EXPIRE', user, ARGV[3]) end
return {merged, dropped, capped}
```

Verified: user cart `{p1: 5, coupon: WELCOME50}` + guest `{p1: 5 (lock 80000, 600 s), p2: 1 (lock 499), coupon: VALKEY10}` → `[2, 0, 1]`; the user cart becomes `p1 = 10` (capped) with the user's own lock `89999` kept, `p2 = 1` with lock `499` at its remaining 600 s, coupon `WELCOME50`; the guest key is gone. A second call returns `[-1, 0, 0]`. Merging two lines into a 50-line cart → `[1, 1, 0]` (existing line summed, new line dropped). Merging into a user with no cart creates it with a 604800 s TTL.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as auth api (01)
  participant C as cart service
  participant V as valkey-state
  B->>A: POST /api/auth/login (cookie __Host-guest=g)
  A->>A: verify password, create session
  A->>C: merge_guest(user:uuid, g)
  C->>V: EVALSHA cart_merge KEYS cart:user:uuid cart:guest:g ARGV 50 10 604800
  V-->>C: merged, dropped, capped (or -1 when there is no guest cart)
  C-->>A: summary
  A-->>B: 200 with cartMerge, Set-Cookie __Host-guest=, Max-Age=0
```

### Line state

```mermaid
stateDiagram-v2
  [*] --> Locked: add (HSET qty, HSETEX FNX EX 900 lock)
  Locked --> Locked: add or set (lock kept)
  Locked --> Unlocked: 15 min pass (lock field expires)
  Unlocked --> Locked: add or set (FNX writes a new lock at the current price)
  Locked --> [*]: remove, clear, checkout, or 7 days without writes
  Unlocked --> [*]: remove, clear, checkout, or 7 days without writes
```

## 6. Consistency, concurrency and failure modes

| Case | Effect | Handling |
|------|--------|----------|
| Two tabs add the same product at once | Both increments counted | `cart_upsert.lua` runs atomically; the cap of 10 holds |
| Two tabs fill the 50th line at once | | The script counts lines inside the same atomic run |
| Login merge races with a guest add in another tab | The add lands either before the merge (merged) or after (`cart:guest:<id>` is recreated as a new guest cart and the guest cookie is already cleared) | The orphan guest cart expires after 7 days |
| Login twice (double submit) | | Second merge returns `-1`: no double counting |
| Product price changes | Next read shows the new `currentPrice`; `unitPrice` stays at the lower of lock and current while the lock lives | Checkout uses the same `unit_price()` |
| Product archived or read model missing | Line shown `available: false`, excluded from totals | Checkout refuses unavailable lines |
| Coupon edited or deactivated in PG | Read model updates within the projector delay; next cart read re-validates | Checkout re-validates against PostgreSQL |
| Two checkouts redeem the same coupon for one user | | PK `(coupon_id, user_id)`: one insert fails, that checkout rolls back (feature 10) |
| `valkey-state` down | Cart unavailable | `503 dependency_unavailable`; the storefront shows the cart as unavailable |
| PostgreSQL down | Only the "already redeemed" check fails | Cart reads still work; the check is skipped and the coupon is shown as valid, flagged `"verified": false`. Apply returns `503`. Checkout is the guarantee |
| Valkey loses the last second (AOF `everysec`) | The last cart edit may be lost | Accepted RPO 1 s |
| `XADD events:interaction` fails after a cart write | One add-to-cart is missing from trending, analytics and recommendations | Cart write still succeeds; `cart.interaction_append_failed` is logged and counted. These signals are approximate |
| `coupon_uses:<CODE>` missing (Valkey rebuilt, AOF loss) | Checkout's `INCREX` would start at 0 | The coupon projector seeds it with `SET ... NX` on every coupon event and on `flask projections rebuild coupon`; apply reads `max(counter, usedCount)` meanwhile. Checkout's PostgreSQL `UPDATE coupons ... WHERE used_count < usage_limit` stays the guarantee |
| Memory abuse with many guest carts (`noeviction`) | Memory grows | 50 lines × 10 qty per cart, 7-day TTL, rate limit `/api/cart` 10/min per IP; alert at 80% `used_memory` / `maxmemory` |

## 7. Security

- Prices, names and categories come only from read models. The request carries a product ID and a quantity, nothing else.
- `productId` goes through `ids.parse_id("product", ...)`; it is a hash field, never part of a key name or a search query.
- Owner isolation: the key is derived from the session or the guest cookie on the server; no endpoint takes an owner ID.
- The guest ID is a 128-bit random bearer value for one cart. It is `HttpOnly`, `Secure`, `SameSite=Lax`, and cleared after the merge. It is not hashed in the key name: losing it exposes one anonymous cart, nothing else.
- CSRF: signed-in unsafe requests need `X-CSRF-Token` (feature 01). Guest writes rely on `SameSite=Lax` and the JSON content type (no CORS on the API).
- Coupon codes are upper-cased and matched against `^[A-Z0-9]{3,32}$` before they become part of the key `coupon:<CODE>`.
- Coupon guessing: `POST /api/cart/coupon` falls under the `/api/cart` rate-limit rule (feature 12); `404 coupon_not_found` reveals only that a code doesn't exist.
- Add-to-cart events come only from a successful cart write, so a client can't add trending points to a product without putting it in a cart. The cart limits (10 units, 50 lines, `/api/cart` rate limit) bound how many events one caller can produce.
- ACL: covered by the `app-api` role (api: carts, apply, `add_to_cart` appends) and the `app-projector` role (coupon read model, `coupon_uses` seed) in 00-platform section 7 (the only role definition); this feature needs keys `cart:*`, `coupon:*`, `coupon_uses:*`, `product:*` (read), `category:*` (read, projector) and `events:interaction` (append), and no channels.

## 8. Observability

- Metrics: `cart_writes_total{op="add|set|remove|clear", result}`, `cart_interaction_events_total{result="appended|failed"}`, `cart_merge_total{result="merged|no_guest_cart|error"}`, `cart_merge_dropped_lines_total`, `coupon_apply_total{result="ok|<reason>"}`, `cart_read_seconds` histogram.
- Log events: `cart.merge` (`userId`, merged, dropped, capped), `coupon.rejected` (`code`, `reason`, `userId`), `cart.interaction_append_failed` (`productId`), `coupon.uses_seeded` (`code`, `uses`).
- Trace spans: `cart.read`, `cart.upsert`, `cart.merge`, `coupon.validate`.

## 9. Test plan (TDD)

1. Unit (pricing): `unit_price` uses the lower of lock and current; percentage rounds down (1999 × 10% → 199); max discount caps; fixed discount never exceeds the eligible subtotal; `tax_included(89597) == 13667`. Hypothesis: `0 <= discount <= eligible_subtotal <= subtotal`.
2. Unit (coupon rules), one test each, in the order of `coupon_problem`: inactive, not started, expired, exhausted, already used, not applicable, minimum not met, applies. The API maps `coupon_already_used` to `409` and the other reasons to `422`.
3. Integration (Valkey) `cart_upsert.lua`: the verified cases in section 3, including the `increase` element.
4. Integration: `test_price_lock_expires_after_15_minutes` (`HPEXPIRE` the lock to 500 ms; next add writes a new lock at the current price).
5. Integration: `test_write_refreshes_cart_ttl_to_7_days`.
6. Integration `cart_merge.lua`: sum and cap, drop over 50, lock copy rule, coupon rule, guest deleted, `-1` on a second call, merge into a missing user cart.
7. Integration (PG): coupon projection expands descendants; category move re-projects referencing coupons; `test_coupon_projection_seeds_uses_once`: with `used_count` 342 and one pending order the counter becomes 343, and a later event does not overwrite a counter checkout has moved.
8. Contract: every endpoint and error in section 4; cart JSON validated against the Pydantic `CartOut`.
9. Contract: `test_guest_gets_cookie_on_first_write_only`; `test_malformed_guest_cookie_is_replaced`.
10. Contract: `test_apply_coupon_requires_login` (guest → `401`).
11. Integration: `test_cart_reprices_after_product_update` (projector writes a new price; `GET /api/cart` shows it).
12. Integration: `test_unavailable_product_is_excluded_from_totals`.
13. Integration: `test_login_merges_guest_cart` end to end with feature 01.
14. Concurrency: 20 threads add 1 unit of the same product → final quantity 10 and 10 `quantity_limit` errors.
15. Concurrency: 60 threads add 60 different products → exactly 50 lines, 10 `cart_full`.
16. Integration: `valkey-state` paused → `503`; PostgreSQL stopped → `GET /api/cart` still `200` with `"verified": false`.
17. Integration: `test_cart_add_appends_add_to_cart`: `POST /api/cart/items` appends one `events:interaction` entry with `type add_to_cart`, the product's `categoryId`, the owner as `viewerId` and a server `ts`; a `PATCH` that raises the quantity appends one; `test_set_without_increase_appends_nothing` (lower, equal), and rejected writes, `DELETE` and the guest merge append nothing.
18. Integration: `test_add_succeeds_when_interaction_append_fails` (stream write patched to raise).

## 10. Issue breakdown

See [`docs/issues/03-cart-coupons/`](../../issues/03-cart-coupons/):

1. [Cart storage and item endpoints](../../issues/03-cart-coupons/01-cart-items.md)
2. [Pricing, price locks and the cart response](../../issues/03-cart-coupons/02-pricing-and-price-locks.md)
3. [Coupon read model projection](../../issues/03-cart-coupons/03-coupon-projection.md)
4. [Guest carts and merge on login](../../issues/03-cart-coupons/04-guest-cart-merge.md)
5. [Apply and remove coupons](../../issues/03-cart-coupons/05-apply-coupon.md)

## 11. Open questions

- Should the minimum order compare against the whole cart subtotal instead of the eligible subtotal? This design uses the eligible subtotal; it only matters for category-restricted coupons.

### HACKATHON.md examples this design does not copy

1. `MULTI; HSET cart:{userId} p 2; DEL cart:{sessionId}; EXEC XX cart:{sessionId}`: `HSET` overwrites the user's quantity with the guest's instead of summing, the client has to read the guest cart first (a race), and `MULTI` is not safe on the shared GLIDE client. Fixed: `cart_merge.lua` with both keys in `KEYS`.
2. `INCREX coupon_uses:{code} BYINT 1 UBOUND 1000` next to coupon validation would spend a use for every cart that applies the coupon and never checks out. Fixed: apply only reads the counter; checkout increments it (feature 10).
3. `JSON.NUMINCRBY coupon:{code} $.usedCount 1` writes into a projected read model, which the projector overwrites on the next coupon event. Fixed: PostgreSQL `used_count` is the source; the read model is never written by the API.
4. `SADD coupon_used:{code} {userId}` as the once-per-user rule is lost with Valkey and can disagree with orders. Fixed: `coupon_redemptions` primary key in PostgreSQL.
5. `HSETEX cart:{userId} EX 900 FIELDS 1 price_lock:{productId} 89999` without `FNX` resets the lock (and its price) on every add, so a shopper could refresh a lock forever or lose a lower locked price. Fixed: `FNX` keeps a live lock.
6. `EXPIRE cart:{userId} 604800` as a separate command after writes; fixed inside the script so every write refreshes it atomically.
