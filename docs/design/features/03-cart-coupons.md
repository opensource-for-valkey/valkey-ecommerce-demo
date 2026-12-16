# 03. Shopping cart with coupons

> HACKATHON.md: Challenge 3. Depends on: 00-platform, 01-auth (sessions, login hook), 02-catalog (product read models), [17-global-commerce](17-global-commerce.md) (17/02 money and FX, 17/03 viewer context). ADR [0016](../adr/0016-global-commerce.md). Used by: 10-checkout (reads the cart and the price function, increments and releases `coupon_uses:<CODE>`), 04-trending, 08-analytics and 13-recommendations (the `add_to_cart` entries this feature appends to `events:interaction`), 14-agentic-search (none directly).

## 1. Goal and scope

Shoppers keep a cart while browsing, signed in or not. Signed-in carts persist across browsers and devices for 7 days after the last change. A guest cart lives behind a guest cookie and merges into the user's cart on login or registration. Signed-in shoppers can apply one coupon; the cart shows the subtotal, discount and total at current prices, in the shopper's currency, on every read. Shipping and tax are not part of the cart: they depend on the delivery address and are calculated at checkout ([10-checkout](10-checkout.md), 17/04).

Decisions:

- The cart is a Valkey hash `cart:<ownerId>` on `valkey-state` (AOF, `noeviction`). It is not in PostgreSQL: a cart is not a business fact until checkout (conventions section 3, RPO 1 s).
- `ownerId` is `user:<uuid>` or `guest:<id>`, where `<id>` is `secrets.token_urlsafe(16)` from the cookie `__Host-guest`.
- Prices always come from the product read model (`product:<uuid>`), never from the client. A price lock holds the price seen when the line was added for 15 minutes; the shopper pays the lower of the locked and the current price while it lives.
- **One currency per cart** (ADR 0016 section 3). The cart hash has a field `currency`, set by the first item. Every amount in the hash and in the API is an integer in the minor unit of that currency (`{"amount": 8999900, "currency": "INR"}` is ₹89,999.00; JPY has no minor unit, KWD has three).
- **Unit price in the cart currency**: feature 02's `viewer_price()`: the explicit price for that currency (`product_prices`, projected as `$.priceOverrides`) when there is one, else the base price converted with `fx:rates` (`shop/money.py`, 17/02: `Decimal`, round half up). If the viewer's currency has no rate (`fx:rates` lost) the cart is quoted in the catalog currency (`cart_currency_for()`) rather than failing. A line total is `unit price × quantity`. The cart never converts a total, so the sum of the lines is exactly what checkout charges.
- **Price lock** field `price_lock:product:<uuid>` stores the unit price in the cart currency (field TTL 900 s). It also protects the shopper from an exchange-rate move during the 15 minutes.
- **Currency change**: when the viewer's currency (`platform/viewer.py`, 17/03: `X-Currency`, user preference, country default) differs from the cart's, the service re-quotes the cart with `cart_requote.lua` before it does anything else: it stores the new currency and deletes every price lock. Quantities and the coupon stay. Conversion is lossy and one way, so a cart is never converted back: switching to EUR and back to INR re-quotes from the base price, not from the EUR amounts.
- **Coupons have a currency** (`coupons.currency`): the value of a fixed coupon, the minimum order and the maximum discount are amounts in that currency. A cart in another currency can't use it (`422 coupon_currency_mismatch`); a coupon already in the cart whose currency no longer matches stays there with `valid: false` and a discount of 0.
- Limits: quantity 1 to 10 per line (the `order_items` CHECK), at most 50 lines per cart.
- Coupon definitions live in PostgreSQL `coupons` and are projected to `coupon:<CODE>`. Applying a coupon only checks it. Using it (incrementing `coupon_uses:<CODE>` and inserting `coupon_redemptions`) happens at checkout, designed in [10-checkout](10-checkout.md).
- This feature owns the counter `coupon_uses:<CODE>`: the coupon projector seeds it from PostgreSQL with `SET ... NX`; checkout (10) increments it at start and releases it on cancel or expiry.
- Add-to-cart interactions are recorded by the cart service, not by the browser: after `cart_upsert.lua` reports a quantity increase, the service appends one `add_to_cart` entry to `events:interaction` (feature 04's stream), so a client can't add trending points without changing a cart.

Out of scope: checkout, stock reservation, shipping cost, tax (both are calculated at checkout from the delivery address; the storefront's old `DELIVERY_FEE` and `FREE_DELIVERY_FROM` constants are replaced by `shipping_rates`, 17/04), converting a coupon between currencies, saved-for-later lists, multiple coupons per cart, coupon administration ([feature 21](21-staff-console.md)); deal prices on cart lines are [feature 24](24-flash-sales.md).

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Cart as a Valkey Hash, field = productId, value = quantity | `cart:<ownerId>` hash; fields `product:<uuid>` → qty, plus `price_lock:product:<uuid>`, `coupon` and `currency` | `test_add_item_writes_hash_field` |
| Add item, remove item, update quantity, clear cart | `POST /api/cart/items` (`cart_upsert.lua` mode `add`), `DELETE /api/cart/items/:productId` (`HDEL`), `PATCH` (mode `set`), `DELETE /api/cart` (`DEL`) | contract tests per endpoint |
| Coupon definitions with rules (percentage, fixed, minimum order, expiry, usage limits) | PG `coupons`; read model `coupon:<CODE>` | `test_coupon_projection_expands_categories` |
| Coupon validation: expiry, minimum order, usage count, applicable categories | `coupon_problem()` in `features/cart/pricing.py`, section 3 | `test_coupon_rules_*` (unit, one per rule) |
| Guest carts tied to a session ID, merged on login | `cart:guest:<id>` from `__Host-guest`; `cart_merge.lua` called by login and register (feature 01) | `test_login_merges_guest_cart` |
| Endpoints: GET cart, POST items, PATCH/DELETE item, DELETE cart, POST/DELETE coupon | Section 4 | contract tests |
| Cart persists across browser sessions for logged-in users | Keyed by user ID, not by cookie; 7-day TTL refreshed on every write | `test_cart_survives_new_session` |
| Guest carts merge into user cart on login | Merge rule in section 5: sum, cap 10, max 50 lines, guest deleted | `test_merge_sums_and_caps`, `test_merge_drops_lines_over_50`, `test_merge_twice_is_a_no_op` |
| Coupons validate all rules before applying | `POST /api/cart/coupon` returns `422` with the first failing rule | `test_apply_coupon_rejects_*` |
| A user cannot use the same coupon twice | Apply: `coupon_redemptions` lookup → `409 coupon_already_used` (the same status as checkout, feature 10). Guarantee: PK `(coupon_id, user_id)` on `coupon_redemptions`, inserted in the checkout transaction (feature 10) | `test_apply_coupon_already_redeemed_is_409`; feature 10 race test |
| Cart shows real-time price calculations with discount | Every `GET /api/cart` reads current prices, quotes them in the cart currency and re-validates the coupon | `test_cart_reprices_after_product_update`, `test_cart_quotes_in_viewer_currency` |
| Price lock (HSETEX field TTL, HACKATHON example) | `price_lock:<productId>` via `HSETEX ... FNX EX 900` inside `cart_upsert.lua`; the value is an amount in the cart currency | `test_price_lock_expires_after_15_minutes` |
| Prices in the shopper's currency (ADR 0016, added scope) | `currency` field, `quote()` (override else converted), `cart_requote.lua` on a currency change | `test_cart_currency_is_set_by_first_item`, `test_currency_change_requotes_and_drops_locks`, `test_quote_uses_override_before_conversion`, `test_line_total_is_unit_price_times_quantity` |
| Coupons in one currency (ADR 0016, added scope) | `coupons.currency`; `coupon_problem()` rejects a different cart currency with `422 coupon_currency_mismatch` | `test_apply_coupon_rejects_currency_mismatch`, `test_coupon_stays_invalid_after_currency_change` |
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
  value                    integer NOT NULL CHECK (value > 0),               -- percent, or minor units of `currency` for 'fixed'
  currency                 char(3) NOT NULL REFERENCES currencies (code),    -- currency of value, min order and max discount; carts in another currency can't use it
  min_order_amount         bigint NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0),   -- minor units of `currency`
  max_discount_amount      bigint CHECK (max_discount_amount > 0),    -- minor units of `currency`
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
  SELECT id, code, type, value, currency, min_order_amount, max_discount_amount, valid_from, valid_until,
         usage_limit, used_count, applicable_category_ids, active, version
  FROM coupons WHERE id = :coupon_id
), tree AS (
  SELECT cat.id FROM categories cat, c WHERE cat.id = ANY (c.applicable_category_ids)
  UNION
  SELECT ch.id FROM categories ch JOIN tree t ON ch.parent_id = t.id
)
SELECT jsonb_build_object(
  'id', 'coupon:' || c.id, 'code', c.code, 'type', c.type, 'value', c.value, 'currency', c.currency,
  'minOrderAmount', c.min_order_amount, 'maxDiscountAmount', c.max_discount_amount,
  'validFromTs', extract(epoch FROM c.valid_from)::bigint, 'validUntilTs', extract(epoch FROM c.valid_until)::bigint,
  'usageLimit', c.usage_limit, 'usedCount', c.used_count,
  'applicableCategoryIds', (SELECT coalesce(jsonb_agg('category:' || x ORDER BY x), '[]') FROM unnest(c.applicable_category_ids) x),
  'eligibleCategoryIds', (SELECT coalesce(jsonb_agg('category:' || id ORDER BY id), '[]') FROM tree),
  'active', c.active, 'version', c.version) AS doc
FROM c;
```

Result for `VALKEY10` on Electronics (run on the test database with `schema.sql` loaded, IDs shortened). The coupon is in INR: it gives 10% up to ₹1,000 on an order of at least ₹500, so the amounts are `100000` and `50000` minor units:

```json
{"id": "coupon:01a22ead-...", "code": "VALKEY10", "type": "percentage", "value": 10, "currency": "INR", "active": true, "version": 1,
 "usedCount": 342, "usageLimit": 1000, "validFromTs": 1793491200, "validUntilTs": 1798847999,
 "minOrderAmount": 50000, "maxDiscountAmount": 100000,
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
-- VALKEY10 with used_count 342, one pending, one cancelled and one confirmed order -> uses 343 (verified)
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
| `cart:user:<uuid>`, `cart:guest:<id>` | Hash: `product:<uuid>` → quantity; `price_lock:product:<uuid>` → unit price in minor units of the cart currency (field TTL 900 s); `coupon` → code; `currency` → ISO 4217 code of the cart, set with the first item | 604800 s, refreshed on every write |
| `coupon:<CODE>` | JSON read model | none |
| `coupon_uses:<CODE>` | Counter: pending plus confirmed uses. Owned by this feature; seeded by the coupon projector, incremented and released by checkout (10) | none |
| `events:interaction` | Stream (feature 04), `MAXLEN ~ 1000000`; this feature appends `type add_to_cart` entries | none |
| `product:<uuid>` | JSON read model (feature 02); read `$.name`, `$.price` (`{amount, currency, compareAt}`, the base price), `$.priceOverrides` (explicit prices per currency, `{"EUR": {"amount": 89900, "compareAt": null}}`, `{}` when none), `$.categoryId`, `$.status` | none |
| `fx:rates` | Hash `currency` → `per_pivot` (17/02). Read by `quote()` through a process cache of 60 s; this feature never writes it | none |

Lines are the fields that start with `product:`. `HLEN` counts lock, coupon and currency fields too, so the scripts count lines by prefix.

All writes that need a check go through Lua scripts (`platform/scripts/*.lua`, verified), because a `MULTI` on the shared GLIDE client is not safe (conventions section 9). `cart_upsert.lua` adds, sets and refuses a cart in another currency:

```lua
-- KEYS[1] = cart:<ownerId>
-- ARGV[1] = product field (product:<uuid>)   ARGV[2] = quantity (1..10)
-- ARGV[3] = mode: 'add' (POST, adds to the line) or 'set' (PATCH, line must exist)
-- ARGV[4] = unit price to lock, in minor units of the cart currency   ARGV[5] = max lines (50)
-- ARGV[6] = max quantity per line (10)       ARGV[7] = cart TTL s (604800)  ARGV[8] = lock TTL s (900)
-- ARGV[9] = currency of ARGV[4] (the viewer's currency, ISO 4217)
-- Returns {status, quantity, increase}: status 1 ok, -1 line not found (set), -2 too many lines, -3 quantity over max,
-- -4 the cart is in another currency (the service re-quotes with cart_requote.lua and retries once);
-- increase = new quantity minus the old one (0 or negative for a set that lowers or keeps it, 0 on errors)
local cart, field = KEYS[1], ARGV[1]
local qty, mode = tonumber(ARGV[2]), ARGV[3]
local max_lines, max_qty = tonumber(ARGV[5]), tonumber(ARGV[6])
local cart_currency = server.call('HGET', cart, 'currency')
if cart_currency and cart_currency ~= ARGV[9] then return {-4, 0, 0} end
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
server.call('HSETNX', cart, 'currency', ARGV[9])
server.call('HSETEX', cart, 'FNX', 'EX', ARGV[8], 'FIELDS', 1, 'price_lock:' .. field, ARGV[4])
server.call('EXPIRE', cart, ARGV[7])
return {1, qty, qty - (cur or 0)}
```

When the script returns `-4` the viewer's currency changed between the service's `HGET currency` and the script (two tabs): the service runs `cart_requote.lua` and retries once; a second `-4` is `409 cart_currency_changed`.

`cart_requote.lua` moves a cart to another currency. It runs at the start of every cart request whose viewer currency differs from the stored one (read or write), and it does not refresh the cart TTL, so a read never extends a cart's life:

```lua
-- KEYS[1] = cart:<ownerId>   ARGV[1] = the viewer's currency
-- Moves a cart to another currency: deletes every price lock (a lock is an amount in the old currency) and
-- stores the new currency. It does not touch quantities, the coupon or the cart TTL.
-- Returns {-1, 0} when the cart does not exist, else {locks dropped, 1 when the currency changed else 0}.
local cart = KEYS[1]
if server.call('EXISTS', cart) == 0 then return {-1, 0} end
if server.call('HGET', cart, 'currency') == ARGV[1] then return {0, 0} end
local dropped = 0
for _, f in ipairs(server.call('HKEYS', cart)) do
  if string.sub(f, 1, 11) == 'price_lock:' then
    server.call('HDEL', cart, f)
    dropped = dropped + 1
  end
end
server.call('HSET', cart, 'currency', ARGV[1])
return {dropped, 1}
```

Verified replies (GLIDE `invoke_script`, `valkey/valkey-bundle:9.2-alpine`, amounts in minor units):

| Call | Reply |
|------|-------|
| add 2 to an empty cart, price 8999900, `INR` | `[1, 2, 2]`; `HTTL` lock 900, line field -1, key `TTL` 604800, `currency` `INR` |
| add 3 more, price now 1111100 | `[1, 5, 3]`; lock still `8999900` (`FNX` keeps a live lock) |
| add 6 more | `[-3, 5, 0]` (would be 11) |
| set 7 | `[1, 7, 2]` |
| set 3 | `[1, 3, -4]` |
| set 3 again | `[1, 3, 0]` |
| set a product not in the cart | `[-1, 0, 0]` |
| add 1 with price 967, `USD`, to the `INR` cart | `[-4, 0, 0]`, cart unchanged |
| `cart_requote` to `USD` | `[1, 1]` (one lock dropped, currency changed); the hash is `{product:p1: 3, currency: USD}`; again `[0, 0]`; a missing cart `[-1, 0]` and no key is created; the cart TTL is unchanged (set to 1000 s, still 1000 s after) |
| add 1 with price 967, `USD`, after the re-quote | `[1, 4, 1]`; new lock `967` |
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
-> {"product:0192d4e6-2c4e-...": "10", "price_lock:product:0192d4e6-2c4e-...": "8999900", "coupon": "WELCOME50", "currency": "INR", ...}
HEXPIRETIME cart:user:0192d4e0-... FIELDS 2 price_lock:product:p1 price_lock:product:p2
-> 1) 1796080718  2) -2          (-2: no such field, the lock expired)
HDEL cart:user:0192d4e0-... product:0192d4e6-2c4e-... price_lock:product:0192d4e6-2c4e-...   -> 2
DEL cart:user:0192d4e0-...                                                                    -> 1
HSET cart:user:0192d4e0-... coupon VALKEY10   then   EXPIRE cart:user:0192d4e0-... 604800    (Batch is_atomic=True)
HDEL cart:user:0192d4e0-... coupon
JSON.GET product:0192d4e6-2c4e-... $.name $.price $.priceOverrides $.categoryId $.status
-> {"$.name":["Galaxy Ultra Pro 256GB"],"$.price":[{"amount":8999900,"currency":"INR","compareAt":null}],"$.priceOverrides":[{"EUR":{"amount":89900,"compareAt":null}}],"$.categoryId":["category:0192d4e2-4c8d-..."],"$.status":["active"]}
JSON.GET product:<missing> $.name $.price ...   -> nil
JSON.GET product:<missing> ...   -> nil
JSON.GET coupon:VALKEY10         -> the document above
GET coupon_uses:VALKEY10         -> "342" or nil
```

A cart read is two round trips, plus a third (`cart_requote.lua`) only when the viewer's currency differs from the cart's: `HGETALL`, then one non-atomic GLIDE `Batch` with `HEXPIRETIME` for the lock fields, one `JSON.GET` per line, and, when a coupon is set, `JSON.GET coupon:<CODE>` and `GET coupon_uses:<CODE>`. The batch is not atomic on purpose: it only reads.

Cluster mode: `cart_merge.lua` and `cart_requote.lua` (one key) touch `cart:user:<uuid>` and `cart:guest:<id>`, which would need a shared hash tag. The guest ID is not known when the user cart is created, so in cluster mode the merge would run as a read of the guest cart plus `cart_upsert.lua` per line on the user cart, then `DEL` of the guest cart. v1 is standalone.

### Pricing (pure Python, `features/cart/pricing.py`)

Money functions come from `shop/money.py` (17/02): `convert(amount, frm, to, per_pivot, exp)` is the ADR 0016 function (`Decimal`, round half up). `viewer_price(price, overrides, viewer, per_pivot, exp)` is feature 02's function in `features/catalog/present.py` (it returns the stored base price when the viewer currency is the catalog currency or has neither an explicit price nor a rate, the explicit price when there is one, else the converted base price). The listing and its asserts ran on Python 3.12, with 02's `viewer_price` and 17/02's `convert` pasted in so that the file runs on its own (the repository targets 3.14; nothing here is version specific):

```python
from dataclasses import dataclass
from decimal import Decimal

from features.catalog.present import viewer_price      # feature 02: explicit price, else converted base price


def cart_currency_for(viewer: str, catalog: str, per_pivot: dict[str, Decimal]) -> str:
    """The currency a cart can be quoted in: the viewer's when it is the catalog currency or has a rate, else the catalog's."""
    return viewer if viewer == catalog or viewer in per_pivot else catalog


def quote(price: dict, overrides: dict, currency: str, per_pivot: dict[str, Decimal], exp: dict[str, int]) -> int:
    """Unit price in the cart currency: feature 02's viewer_price (explicit price, else converted base price)."""
    quoted, _source = viewer_price(price, overrides, currency, per_pivot, exp)
    assert quoted["currency"] == currency, "currency must come from cart_currency_for()"
    return quoted["amount"]


@dataclass(frozen=True)
class Line:
    product_id: str
    category_id: str
    quantity: int
    current_price: int          # quote() in the cart currency, minor units
    locked_price: int | None    # live price_lock field (cart currency), or None


@dataclass(frozen=True)
class Coupon:
    code: str
    type: str                   # 'percentage' | 'fixed'
    value: int                  # percent, or minor units of `currency`
    currency: str
    min_order_amount: int       # minor units of `currency`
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


def eligible_subtotal(c: Coupon, lines: list[Line]) -> int:
    return sum(unit_price(l) * l.quantity for l in lines
               if not c.eligible_category_ids or l.category_id in c.eligible_category_ids)


def coupon_problem(c: Coupon, cart_currency: str, lines: list[Line], now_ts: int, uses: int,
                   already_redeemed: bool) -> str | None:
    """Return None when the coupon applies, else the reason code. Checks run in this order."""
    if not c.active:
        return "coupon_inactive"
    if now_ts < c.valid_from_ts:
        return "coupon_not_started"
    if now_ts > c.valid_until_ts:
        return "coupon_expired"
    if c.currency != cart_currency:
        return "coupon_currency_mismatch"
    if c.usage_limit is not None and uses >= c.usage_limit:
        return "coupon_exhausted"
    if already_redeemed:
        return "coupon_already_used"
    base = eligible_subtotal(c, lines)
    if base == 0:
        return "coupon_not_applicable"
    if base < c.min_order_amount:
        return "min_order_not_met"
    return None


def discount(c: Coupon, lines: list[Line]) -> int:
    """Minor units of the cart currency (which equals c.currency when the coupon applies)."""
    base = eligible_subtotal(c, lines)
    if c.type == "percentage":
        d = base * c.value // 100                       # rounds down (conventions section 5)
        if c.max_discount_amount is not None:
            d = min(d, c.max_discount_amount)
    else:
        d = c.value
    return min(d, base)                                 # never more than the eligible lines
```

`rates` is the `fx:rates` hash (without the `__asof` field) and `exp` the currency exponents from `ref:currencies` (17/01); both are cached in the process for 60 s.

Rules:

- `subtotal` = sum of `unit_price × quantity` over available lines (product read model exists and `status = 'active'`), in minor units of the cart currency. Unavailable lines are shown with `available: false` and left out of every sum.
- A line's `unit_price` is `quote()` for the cart currency, or the live lock when it is lower. A line total is never converted from another currency.
- The minimum order applies to the **eligible** subtotal (the lines the coupon covers), so cheap unrelated items can't unlock a category coupon. `min_order_amount`, `max_discount_amount` and a fixed `value` are minor units of `coupon.currency`, which equals the cart currency whenever the coupon applies (`coupon_currency_mismatch` otherwise).
- `uses` = `max(GET coupon_uses:<CODE> or 0, usedCount)`.
- `total = subtotal − discount`. The cart has no tax and no shipping line: tax is added or extracted and shipping is priced at checkout from the delivery address (17/04, feature 10), so the cart's `total` is the "items after discount" amount and the storefront labels it that way.
- Percentage discounts round **down** to a minor unit (`subtotal * percent // 100`, conventions section 5); a JPY cart rounds to whole yen, a KWD cart to a thousandth.
- Asserted examples (INR prices are seed minor units):
  - Worked example: phone `8999900` in Android + 2 books at `34900` with a live lock of `29900`; `VALKEY10` (10% on Electronics, max `100000`, min `50000`) → eligible `8999900`, discount `100000` (`899990` capped), subtotal `9059700`, total `8959700`.
  - Rounding: 10% of `199995` is `19999` (19999.5 rounds down); in a JPY cart 10% of `1565` is `156`.
  - Fixed coupon in KWD, `value` `5000` (5.000 KWD), on 2 × `1500`: discount `3000`, never above the eligible lines.
  - Conversion with the 2026-12-02 ECB rates of `reference-data.sql`: INR `89900` → USD `967`, JPY `1560` (ADR 0016); the phone at `8999900` INR is `96784` USD cents, `156169` JPY, `89153` EUR cents, `74340` GBP pence. An explicit EUR price of `399` for the book beats the converted one.
  - Lines are never converted as totals: 3 books at INR `34900` each are `375` USD cents each, `1125` as three lines. Converting the INR total `104700` would give `1126`. Checkout charges `1125`.

## 4. API

The owner is the signed-in user (`g.user_id`) or, otherwise, the guest ID from `__Host-guest`. The guest cookie is set on the first guest write: `__Host-guest=<token_urlsafe(16)>; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`. A cookie value that doesn't match `^[A-Za-z0-9_-]{22}$` is ignored and replaced. Unsafe methods need `Content-Type: application/json` and, with a session, `X-CSRF-Token`.

Every success response except `DELETE /api/cart` returns the cart. Every amount is a `{"amount", "currency"}` pair in minor units (conventions section 5); there is no tax, shipping or `GST` field, because both are calculated at checkout:

```json
{
  "ownerId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "currency": "INR",
  "items": [
    {"productId": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f", "name": "Galaxy Ultra Pro 256GB",
     "quantity": 1,
     "unitPrice": {"amount": 8999900, "currency": "INR"},
     "currentPrice": {"amount": 8999900, "currency": "INR"},
     "priceLockedUntil": "2026-11-30T23:15:00Z",
     "lineTotal": {"amount": 8999900, "currency": "INR"}, "available": true}
  ],
  "itemCount": 1,
  "subtotal": {"amount": 8999900, "currency": "INR"},
  "coupon": {"code": "VALKEY10", "valid": true, "reason": null, "verified": true},
  "discount": {"amount": 100000, "currency": "INR"},
  "total": {"amount": 8899900, "currency": "INR"},
  "requoted": false,
  "locksDropped": 0,
  "limits": {"maxLines": 50, "maxQuantity": 10}
}
```

- `currency` is the cart currency, which is the viewer's currency (`platform/viewer.py`, 17/03). The same cart read with `X-Currency: JPY` re-quotes the cart first: `currency` `JPY`, every amount in yen, `requoted: true` and `locksDropped: 1` on that response (later reads say `false` and `0`).
- `unitPrice` is the lower of the live lock and `currentPrice`; `priceLockedUntil` is `null` without a lock. `lineTotal = unitPrice × quantity`.
- A coupon in another currency than the cart is shown as `{"code": "VALKEY10", "valid": false, "reason": "coupon_currency_mismatch", "couponCurrency": "INR", "verified": true}` with `discount` 0.
- The storefront prints `total` as "items after discount" and shows "shipping and tax are calculated at checkout" under it. It formats amounts with `Intl.NumberFormat(locale, {style: "currency", currency})` (17/09); it does not add the old delivery fee or free-delivery rule.

`ownerId` is `null` for a visitor with no guest cookie (empty cart, `currency` is the viewer's). Guest carts show `guest` as `ownerId`, never the cookie value.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/cart` | optional | none (the viewer's currency comes from `X-Currency`, the user preference or the country, 17/03) | `200` cart, re-quoted first when the viewer's currency differs from the cart's | `503 dependency_unavailable` |
| POST | `/api/cart/items` | optional | `{"productId": "product:<uuid>", "quantity": 1..10}` (default 1); adds to an existing line | `200` cart; sets `__Host-guest` for a new guest | `400 invalid_id`, `400 validation_error`, `404 product_not_found` (no read model or not `active`), `409 quantity_limit` (`details.max`, `details.current`), `409 cart_full` (`details.maxLines`), `409 cart_currency_changed` (the cart's currency changed twice during the request), `403 csrf_failed`, `429 rate_limit_exceeded` |
| PATCH | `/api/cart/items/:productId` | optional | `{"quantity": 1..10}` (absolute) | `200` cart | `400 invalid_id`, `400 validation_error` (0 is not allowed: use DELETE), `404 cart_item_not_found`, `403`, `429` |
| DELETE | `/api/cart/items/:productId` | optional | none | `200` cart (idempotent) | `400 invalid_id`, `403`, `429` |
| DELETE | `/api/cart` | optional | none | `204` | `403`, `429` |
| POST | `/api/cart/coupon` | session | `{"code": "valkey10"}` (upper-cased, then `^[A-Z0-9]{3,32}$`) | `200` cart with the coupon | `401 authentication_required` (guests), `400 validation_error`, `404 coupon_not_found`, `422 coupon_inactive`, `422 coupon_not_started`, `422 coupon_expired`, `422 coupon_currency_mismatch` (`details.couponCurrency`, `details.cartCurrency`), `409 coupon_exhausted`, `409 coupon_already_used`, `422 coupon_not_applicable`, `422 min_order_not_met` (`details.minOrder`, `details.eligibleSubtotal`, both `{amount, currency}`), `403`, `429` |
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
  API->>V: HGET cart:ownerId currency
  opt cart currency differs from the viewer currency
    API->>V: EVALSHA cart_requote KEYS cart:ownerId ARGV currency
  end
  API->>V: JSON.GET product:uuid name, price, prices, categoryId, status
  alt missing or not active
    API-->>B: 404 product_not_found
  else active
    Note over API: quote(): explicit price for the currency, else convert the base price
    API->>V: EVALSHA cart_upsert KEYS cart:ownerId ARGV product:uuid qty add price 50 10 604800 900 currency
    alt -2 or -3
      API-->>B: 409 cart_full or quantity_limit
    else -4 (currency changed in another tab)
      API->>V: cart_requote, then cart_upsert once more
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
    API->>V: HGETALL cart:user:uuid (re-quote first when the currency differs), then Batch JSON.GET per line
    API->>PG: SELECT 1 FROM coupon_redemptions WHERE coupon_id = $1 AND user_id = $2
    Note over API: coupon_problem(): active, dates, currency, usage, redeemed, categories, minimum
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
3. A live guest price lock is copied with its remaining TTL only when the user has no lock for that product **and** both carts are in the same currency. The merged cart keeps the user cart's currency (or takes the guest cart's when the user cart is empty).
4. The guest coupon is kept only when the user cart has none (`HSETNX`); it is re-validated on read.
5. The guest cart is deleted; the user cart TTL is reset to 7 days.

`platform/scripts/cart_merge.lua` (verified):

```lua
-- KEYS[1] = cart:user:<uuid> (target)   KEYS[2] = cart:guest:<id> (source)
-- ARGV[1] = max lines (50)   ARGV[2] = max quantity per line (10)   ARGV[3] = cart TTL s (604800)
-- Returns {merged lines, dropped lines, capped lines}; {-1, 0, 0} when the guest cart does not exist.
-- Currency: the merged cart keeps the user cart's currency, or takes the guest cart's when the user cart has none.
-- A guest price lock is copied only when both carts are in that same currency; otherwise the line is re-quoted
-- (no lock) on the next read.
local user, guest = KEYS[1], KEYS[2]
local max_lines, max_qty = tonumber(ARGV[1]), tonumber(ARGV[2])
if server.call('EXISTS', guest) == 0 then return {-1, 0, 0} end
local g = server.call('HGETALL', guest)
local gcur = server.call('HGET', guest, 'currency')
local ucur = server.call('HGET', user, 'currency')
local lines = 0
for _, f in ipairs(server.call('HKEYS', user)) do
  if string.sub(f, 1, 8) == 'product:' then lines = lines + 1 end
end
if gcur and (lines == 0 or not ucur) then
  server.call('HSET', user, 'currency', gcur)   -- an empty user cart (or one with no currency) takes the guest's
  ucur = gcur
end
local same_currency = (gcur ~= nil and gcur == ucur)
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
      if same_currency and ttl > 0 then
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

Verified (amounts in minor units): user cart `{p1: 5, coupon: WELCOME50, currency: INR}` + guest cart `{p1: 6 (lock 8000000, 600 s), p2: 1 (lock 49900, 600 s), coupon: VALKEY10, currency: INR}` → `[2, 0, 1]`; the user cart becomes `p1 = 10` (capped) with the user's own lock `8999900` kept, `p2 = 1` with lock `49900` at its remaining 600 s, coupon `WELCOME50`; the guest key is gone. A second call returns `[-1, 0, 0]`. Different currencies: a user cart in `EUR` with one line + a guest cart in `USD` → `[1, 0, 0]`; the merged cart stays `EUR`, the guest line arrives **without** a lock (it is re-quoted from the base price in euros on the next read). A user with no cart or an empty cart takes the guest cart's currency (`JPY` guest cart → user cart `currency JPY`, lock copied, TTL 604800 s). Merging two lines into a 50-line cart → `[1, 1, 0]` (existing line summed, new line dropped).

After the merge, the next cart request compares the cart's currency with the viewer's (the login has just applied `users.currency`) and re-quotes if they differ, so a merged cart ends up in the signed-in user's currency.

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
  Locked --> Unlocked: viewer currency changes (cart_requote deletes the lock)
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
| Exchange rate moves (daily `fx-sync`) | A converted `currentPrice` changes by the rate move; a live lock keeps the lower amount for 15 minutes | Same rule as a price change. Rates older than 72 h are not offered, so the viewer context never picks a currency without a fresh rate (17/02) |
| Shopper changes currency | Locks are dropped and every price is re-quoted from the base price (or the explicit price) | `cart_requote.lua`, once per change; quantities and coupon stay. The response says `requoted: true` |
| Two tabs with different currencies | `cart_upsert.lua` returns `-4` for the tab whose currency is not the cart's | The service re-quotes and retries once. The cart flips to the last writer's currency; a second `-4` is `409 cart_currency_changed` |
| `fx:rates` missing (Valkey rebuilt before `fx-sync` ran) | A viewer currency other than the catalog currency has no rate | `cart_currency_for()` falls back to the catalog currency: the cart is re-quoted in INR (locks dropped, `currency` says `INR`) and moves back to the viewer's currency on the first request after `fx-sync` has run. `ref-sync` and `fx-sync` run at deploy |
| Product has an explicit price in the cart currency | The explicit price is used, not the converted one | `viewer_price()` checks `$.priceOverrides` first |
| Coupon currency differs from the cart's after a currency change | Discount 0, `valid: false`, reason `coupon_currency_mismatch` | The coupon stays; it applies again when the cart returns to its currency. Checkout refuses it while invalid |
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
- Currency and prices come from the server: `X-Currency` only selects among enabled currencies (17/03) and never carries an amount; the lock field and every total are computed from the read model and `fx:rates`. A tampered `X-Currency` can change what the shopper sees, not what a product costs in a currency with an explicit price.
- Cart amounts are integers in minor units (below 2^53, JSON-safe); `quote()` and `discount()` never use floats.
- Consent (ADR 0016 section 8): the cart is strictly necessary (the `__Host-guest` cookie and the cart keys work with every purpose off). The `add_to_cart` entry on `events:interaction` carries `viewerId` only with `personalization` consent, otherwise an empty `viewerId` (feature 04 owns the rule; trending counters still count).
- Coupon codes are upper-cased and matched against `^[A-Z0-9]{3,32}$` before they become part of the key `coupon:<CODE>`.
- Coupon guessing: `POST /api/cart/coupon` falls under the `/api/cart` rate-limit rule (feature 12); `404 coupon_not_found` reveals only that a code doesn't exist.
- Add-to-cart events come only from a successful cart write, so a client can't add trending points to a product without putting it in a cart. The cart limits (10 units, 50 lines, `/api/cart` rate limit) bound how many events one caller can produce.
- ACL: covered by the `app-api` role (api: carts, apply, `add_to_cart` appends) and the `app-projector` role (coupon read model, `coupon_uses` seed) in 00-platform section 7 (the only role definition); this feature needs keys `cart:*`, `coupon:*`, `coupon_uses:*`, `product:*` (read), `category:*` (read, projector) and `events:interaction` (append), and no channels.

## 8. Observability

- Metrics: `cart_requotes_total{from, to}` (currency changes), `cart_writes_total{op="add|set|remove|clear", result}`, `cart_interaction_events_total{result="appended|failed"}`, `cart_merge_total{result="merged|no_guest_cart|error"}`, `cart_merge_dropped_lines_total`, `coupon_apply_total{result="ok|<reason>"}`, `cart_read_seconds` histogram.
- Log events: `cart.merge` (`userId`, merged, dropped, capped), `coupon.rejected` (`code`, `reason`, `userId`), `cart.interaction_append_failed` (`productId`), `coupon.uses_seeded` (`code`, `uses`).
- Trace spans: `cart.read`, `cart.upsert`, `cart.merge`, `coupon.validate`.

## 9. Test plan (TDD)

1. Unit (pricing, minor units): `unit_price` uses the lower of lock and current; percentage rounds down (10% of `199995` → `19999`; in JPY 10% of `1565` → `156`); max discount caps (`899990` → `100000`); a fixed KWD coupon of `5000` on 2 × `1500` gives `3000`; the worked example (subtotal `9059700`, discount `100000`, total `8959700`). Hypothesis: `0 <= discount <= eligible_subtotal <= subtotal` for random carts in currencies with 0, 2 and 3 decimals.
1a. Unit (`quote`): `test_quote_uses_override_before_conversion` (EUR override `399` beats the converted amount); INR `89900` → USD `967` and JPY `1560` with the ADR rates; the catalog currency is returned unchanged; `test_line_total_is_unit_price_times_quantity` (3 books in USD: `375 × 3 = 1125`, not the conversion of the INR total, `1126`).
2. Unit (coupon rules), one test each, in the order of `coupon_problem`: inactive, not started, expired, currency mismatch, exhausted, already used, not applicable, minimum not met, applies. The API maps `coupon_already_used` and `coupon_exhausted` to `409` and the other reasons to `422`.
3. Integration (Valkey) `cart_upsert.lua`: the verified cases in section 3, including the `increase` element and `-4` for a cart in another currency; `cart_requote.lua`: drops every lock, sets the currency, keeps quantities, coupon and TTL, `[0, 0]` the second time, `[-1, 0]` for a missing cart.
4. Integration: `test_price_lock_expires_after_15_minutes` (`HPEXPIRE` the lock to 500 ms; next add writes a new lock at the current price).
5. Integration: `test_write_refreshes_cart_ttl_to_7_days`.
6. Integration `cart_merge.lua`: sum and cap, drop over 50, lock copy rule, coupon rule, guest deleted, `-1` on a second call, merge into a missing user cart; `test_merge_across_currencies_copies_no_lock` (EUR user cart + USD guest cart: the merged cart stays EUR, the guest line has no lock); an empty user cart takes the guest's currency.
7. Integration (PG): coupon projection expands descendants and carries `currency` (`VALKEY10` is `INR`, `EURFLAT5` is `EUR`); category move re-projects referencing coupons; `test_coupon_projection_seeds_uses_once`: with `used_count` 342 and one pending order the counter becomes 343, and a later event does not overwrite a counter checkout has moved.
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
19. Integration: `test_cart_currency_is_set_by_first_item` (a USD viewer adds a product: `HGET cart:... currency` is `USD`, the lock is the converted amount); `test_cart_quotes_in_viewer_currency` (INR phone `8999900` shows `96784` USD cents with the 2026-12-02 rates; with `$.priceOverrides` `{"EUR": {"amount": 89900}}` and a EUR viewer it shows `89900`).
20. Integration: `test_currency_change_requotes_and_drops_locks`: add in INR (lock set), read with `X-Currency: EUR` → `requoted: true`, `locksDropped: 1`, `HEXPIRETIME` of the lock is `-2`, quantities and coupon unchanged, TTL not extended by the read; a second read says `requoted: false`; switching back to INR re-quotes from the base price (not from the EUR amounts).
21. Integration: `test_two_tabs_with_different_currencies` (one cart, `X-Currency` USD and EUR racing 20 adds each: the cart always ends in one currency and every lock matches it; no request gets `500`); `test_cart_upsert_retries_once_after_minus_4`.
22. Contract: `test_apply_coupon_rejects_currency_mismatch` (`EURFLAT5` on an INR cart → `422 coupon_currency_mismatch` with `couponCurrency` and `cartCurrency`); `test_coupon_stays_invalid_after_currency_change` (`VALKEY10` applied in INR, cart moved to USD → `valid: false`, `discount` 0; back to INR → valid again).
23. Contract: `test_cart_response_uses_money_pairs_and_has_no_tax_or_shipping` (every amount is `{amount, currency}`; no `taxIncluded`, `shipping`, `deliveryFee`); `test_cart_in_jpy_has_no_decimals` (`unitPrice.amount` is a whole yen count).
24. Integration: `test_missing_fx_rates_quotes_in_catalog_currency` (`DEL fx:rates` with a `USD` cart: the next read answers in `INR` with `requoted: true`, no `500`; after `fx:rates` is restored the cart moves back to `USD`); `test_cart_currency_for` (the viewer's currency when it is the catalog currency or has a rate, else the catalog currency).

## 10. Issue breakdown

See [`docs/issues/03-cart-coupons/`](../../issues/03-cart-coupons/):

1. [Cart storage and item endpoints](../../issues/03-cart-coupons/01-cart-items.md)
2. [Pricing, price locks and the cart response](../../issues/03-cart-coupons/02-pricing-and-price-locks.md)
3. [Coupon read model projection](../../issues/03-cart-coupons/03-coupon-projection.md)
4. [Guest carts and merge on login](../../issues/03-cart-coupons/04-guest-cart-merge.md)
5. [Apply and remove coupons](../../issues/03-cart-coupons/05-apply-coupon.md)
6. [Cart currency: quote in the viewer's currency and re-quote on change](../../issues/03-cart-coupons/06-cart-currency.md)

## 11. Open questions

- Should the minimum order compare against the whole cart subtotal instead of the eligible subtotal? This design uses the eligible subtotal; it only matters for category-restricted coupons.
- A coupon is valid in one currency. A fixed coupon for every currency would need a per-currency value table (like `product_prices`). Not in v1: operators create one coupon per currency (`VALKEY10` and `VALKEY10EUR`).

### HACKATHON.md examples this design does not copy

1. `MULTI; HSET cart:{userId} p 2; DEL cart:{sessionId}; EXEC XX cart:{sessionId}`: `HSET` overwrites the user's quantity with the guest's instead of summing, the client has to read the guest cart first (a race), and `MULTI` is not safe on the shared GLIDE client. Fixed: `cart_merge.lua` with both keys in `KEYS`.
2. `INCREX coupon_uses:{code} BYINT 1 UBOUND 1000` next to coupon validation would spend a use for every cart that applies the coupon and never checks out. Fixed: apply only reads the counter; checkout increments it (feature 10).
3. `JSON.NUMINCRBY coupon:{code} $.usedCount 1` writes into a projected read model, which the projector overwrites on the next coupon event. Fixed: PostgreSQL `used_count` is the source; the read model is never written by the API.
4. `SADD coupon_used:{code} {userId}` as the once-per-user rule is lost with Valkey and can disagree with orders. Fixed: `coupon_redemptions` primary key in PostgreSQL.
5. `HSETEX cart:{userId} EX 900 FIELDS 1 price_lock:{productId} 89999` without `FNX` resets the lock (and its price) on every add, so a shopper could refresh a lock forever or lose a lower locked price. Fixed: `FNX` keeps a live lock.
6. `EXPIRE cart:{userId} 604800` as a separate command after writes; fixed inside the script so every write refreshes it atomically.
