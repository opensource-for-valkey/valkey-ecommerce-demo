# 04. Trending products and sales leaderboards

> HACKATHON.md: Challenge 4 (Trending Products), plus monthly sales leaderboards. Depends on: 00-platform, 02-catalog (product and category read models, `idx:products`), 03-cart-coupons (the cart service appends `add_to_cart` entries), 10-checkout (`order.confirmed` outbox event, `stock:<productId>`), 12-rate-limiting (limits on `/api/events/*`), 17-global-commerce (money and FX in `shop/money.py`, viewer context, consent cookie).

## 1. Goal and scope

Shoppers see which products are popular right now, globally and per category, over the last 1, 6 or 24 hours. Operators and vendors see monthly best sellers. The score is `views * 1 + addToCart * 3 + purchases * 5`, counted in time buckets so old activity slides out of each window instead of disappearing all at once.

In scope:

- `POST /api/events/view`: validate and append to the `events:interaction` stream. The entry carries the viewer ID only when the visitor has granted the `personalization` consent (section 3, "Consent and the viewer ID").
- Add-to-cart events come from the cart service (feature 03): after `cart_upsert.lua` reports a quantity increase, it appends an `add_to_cart` entry with the field set defined in section 3. `POST /api/events/add-to-cart` is kept for the HACKATHON contract as an accepted no-op (`202`, nothing appended).
- `POST /api/events/purchase`: kept for the HACKATHON contract, but it never writes a counter. Purchases are counted from the PostgreSQL outbox event `order.confirmed` only.
- Consumer group `trending` on `events:interaction` and `events:order`: 5-minute and hourly bucket sorted sets, per scope `global` and `cat:<categoryId>`.
- `GET /api/trending`, `GET /api/trending/:categoryId` with `window=1h|6h|24h`. Prices in the response are in the viewer's currency.
- Monthly leaderboards `lb:product_sales:<YYYYMM>` (units), `lb:vendor_sales:<YYYYMM>` (revenue in `REPORTING_CURRENCY`, taken from `orders.reporting_total_amount`) and `lb:vendor_sales:<YYYYMM>:<CUR>` (revenue in the order currency), with a rebuild from PostgreSQL.
- An operator cross-check of trending against `HOTKEYS GET` (metrics user only).

Trending is **global and per category only**. Trending per shopper country (`trending:country:<CC>:...`) is not built in v1: see section 11 for the memory estimate and the consumer change it would need.

Out of scope: rate-limit rules (feature 12), the analytics consumer group on the same streams (feature 08), recommendations (feature 13, which reuses the trending buckets), recomputing `products.popularity` (feature 06).

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Event tracking: record views, add-to-cart events and purchases with timestamps | Views (API) and add-to-cart (cart service, feature 03): `XADD events:interaction ... ts <unix seconds>` (section 3). Purchases: `order.confirmed` outbox event with `confirmedAtTs` | `test_view_event_is_appended_with_server_timestamp`, `test_cart_add_appends_add_to_cart` (feature 03), `test_purchase_is_counted_from_order_confirmed` |
| Trending score `views * 1 + addToCart * 3 + purchases * 5` | `WEIGHTS = {"view": 1, "add_to_cart": 3, "purchase": 5}`; one purchase = one order line, whatever its quantity | `test_scores_use_weights_1_3_5` |
| Time decay with sliding windows of 1 h, 6 h, 24 h | 5-minute buckets for 1 h, hourly buckets for 6 h and 24 h, combined with `ZUNION ... WEIGHTS`; the oldest bucket is weighted by the part still inside the window | `test_window_keys_and_edge_weight`, `test_old_bucket_slides_out` |
| Category trending in addition to global | Scope `cat:<categoryId>` for the product's leaf category and its parent | `test_parent_category_trending_includes_child_products` |
| `GET /api/trending` | Section 4 | contract test |
| `GET /api/trending/:categoryId` | Section 4 | contract test |
| `POST /api/events/view` | Section 4 | contract test |
| `POST /api/events/add-to-cart` | Section 4; accepted no-op, the cart service emits the event | `test_add_to_cart_endpoint_appends_nothing` |
| `POST /api/events/purchase` | Accepted for the contract; checks the order is the caller's and confirmed; writes nothing (section 4) | `test_purchase_endpoint_never_increments` |
| Trending list updates in real time as events come in | Consumer reads with `BLOCK`, so an event reaches the buckets in under 1 s (p99 target 500 ms); responses are cached 10 s | `test_event_visible_within_one_second_without_cache` |
| Different time windows return different results | Each window reads a different set of buckets | `test_windows_differ` |
| Scores reflect weighted interactions (purchase > add-to-cart > view) | Weights 5 > 3 > 1 | `test_purchase_outranks_add_to_cart_outranks_view` |
| Stale products naturally fall off | Buckets outside the window are not read; they expire (2 h / 25 h). Archived and out-of-stock products are filtered when rendering | `test_old_bucket_slides_out`, `test_archived_and_out_of_stock_are_hidden` |
| HOTKEYS cross-check (HACKATHON commands) | Metrics exporter (feature 08) runs `HOTKEYS GET` as the metrics user; a Grafana panel shows it next to the 1 h top 10 | `test_api_user_cannot_run_hotkeys` (00-platform) |
| Leaderboards (added scope) | `lb:product_sales:<YYYYMM>`, `lb:vendor_sales:<YYYYMM>` (reporting currency), `lb:vendor_sales:<YYYYMM>:<CUR>`, fed by `order.confirmed`, rebuildable from PostgreSQL | `test_leaderboard_matches_sql_rebuild`, `test_vendor_revenue_uses_reporting_amount` |
| Global shoppers: prices in the viewer's currency (ADR 0016 section 1) | The `$.price` read-model object is in `CATALOG_CURRENCY` minor units; rendering converts it with `money` (feature 17/02) | `test_prices_are_returned_in_viewer_currency` |
| Privacy: no tracking without consent (ADR 0016 section 8) | `viewerId` is empty in `events:interaction` entries unless `personalization` is granted; the trending counters still count | `test_view_without_consent_has_empty_viewer_id`, `test_view_with_consent_has_viewer_id` |

### HACKATHON.md examples this design does not copy

| HACKATHON example | Problem | This design |
|-------------------|---------|-------------|
| `EXPIRE trending:global:1h 3600` (conventions section 7, item 3) | The whole window vanishes at once an hour after the first write, or never if writes keep refreshing it | Time buckets with fixed expiry, unioned per window |
| `ZADD product_views:{date} {timestamp} {productId}` then `ZCOUNT` | A sorted set keeps one score per member, so each `ZADD` overwrites the product's previous view. `ZCOUNT` counts products viewed in the range, not views | Not used. View counts per window come from the bucket sets; per-view time series belong to analytics (feature 08) |
| `ZINCRBY trending:global:1h ...` and `trending:global:24h` written separately | Two writes per window per event, and no way to build a 6 h window | One write per bucket size; any window is a union |
| `trending:category:<id>:1h` | Not in the key registry | `trending:cat:<categoryId>:m5:<bucket>` and `...:h:<bucket>` |
| `ZREVRANGE` | Deprecated since Redis 6.2 | `ZRANGE ... REV`, or the Lua script below |
| `EXPIREAT` with a time already passed (not in HACKATHON, found while testing) | Deletes the key immediately (verified: `EXPIREAT` with a past time, then `TTL` returns `-2`). A late event would wipe a whole bucket | The consumer skips any bucket whose expiry time has passed (Python check for interactions, Lua check in `zincr_once.lua`) |

## 3. Data model

### PostgreSQL

Trending writes nothing to PostgreSQL. Purchases and leaderboards read these tables from `schema.sql`:

```sql
CREATE TABLE orders (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id               uuid NOT NULL REFERENCES users (id),
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'confirmed', 'cancelled', 'shipped', 'delivered')),
  total_amount          bigint NOT NULL CHECK (total_amount >= 0),
  currency              char(3) NOT NULL REFERENCES currencies (code),
  reporting_currency    char(3) REFERENCES currencies (code),                  -- set at confirm
  reporting_total_amount bigint CHECK (reporting_total_amount >= 0),          -- total_amount converted to reporting_currency at confirm
  ...
  confirmed_at          timestamptz,
  ...
);

CREATE TABLE order_items (
  order_id           uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  line_no            smallint NOT NULL CHECK (line_no > 0),
  product_id         uuid NOT NULL REFERENCES products (id),
  vendor_id          uuid NOT NULL REFERENCES vendors (id),
  ...
  quantity           integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  unit_price_amount  bigint NOT NULL CHECK (unit_price_amount >= 0),   -- minor units of orders.currency, after conversion
  PRIMARY KEY (order_id, line_no),
  UNIQUE (order_id, product_id)
);
```

The `order.confirmed` outbox row (written by feature 10 in the confirm transaction) carries the items, so consumers don't query PostgreSQL per event. Its payload is built with this statement (verified on PostgreSQL 18; bare UUIDs, as everywhere in PostgreSQL):

```sql
SELECT jsonb_build_object(
         'userId', o.user_id,
         'confirmedAt', to_char(o.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
         'confirmedAtTs', extract(epoch FROM o.confirmed_at)::bigint,
         'currency', o.currency,
         'totalAmount', o.total_amount,
         'reportingCurrency', o.reporting_currency,
         'reportingTotalAmount', o.reporting_total_amount,
         'items', jsonb_agg(jsonb_build_object(
                    'lineNo', oi.line_no,
                    'productId', oi.product_id,
                    'vendorId', oi.vendor_id,
                    'categoryId', p.category_id,
                    'quantity', oi.quantity,
                    'unitPriceAmount', oi.unit_price_amount) ORDER BY oi.line_no)) AS payload
FROM orders o
JOIN order_items oi ON oi.order_id = o.id
JOIN products p ON p.id = oi.product_id
WHERE o.id = :order_id
GROUP BY o.id;
-- {"items": [{"lineNo": 1, "quantity": 1, "vendorId": "019028a4-...", "productId": "0194aaaa-...0001",
--   "categoryId": "018cc251-...", "unitPriceAmount": 89900}, ...], "userId": "0194bbbb-...",
--   "currency": "INR", "totalAmount": 144700, "reportingCurrency": "EUR", "reportingTotalAmount": 1346,
--   "confirmedAt": "2026-11-10T10:00:00Z", "confirmedAtTs": 1794304800}
```

Feature 10 owns the event and builds this payload in its confirm transaction (`10-checkout.md`). The four fields `currency`, `totalAmount`, `reportingCurrency` and `reportingTotalAmount` are what this feature needs for revenue boards; they come from the order row the confirm transaction has just written (`reporting_total_amount` is set there, ADR 0016 section 10). Verified on PostgreSQL 18 with the `schema.sql` and `reference-data.sql` of this repository: the statement above returns them for an INR order (`totalAmount` 144700, `reportingTotalAmount` 1346 EUR cents).

### Valkey keys

All keys are on `valkey-state` except the response cache. IDs are API IDs: `<productId>` is `product:<uuid>`, `<categoryId>` is `category:<uuid>`, `<vendorId>` is `vendor:<uuid>`.

| Key | Type | TTL | Written by |
|-----|------|-----|------------|
| `events:interaction` | Stream, `MAXLEN ~ 1000000`; fields `type productId categoryId viewerId ts`; `viewerId` is empty without `personalization` consent | none | API (`view`), cart service (`add_to_cart`, feature 03) |
| `trending:<scope>:m5:<bucket>` | Sorted set, member `<productId>`, `<bucket>` = `ts // 300 * 300` | expires at `<bucket> + 7200` | `trending` consumer |
| `trending:<scope>:h:<bucket>` | Sorted set, `<bucket>` = `ts // 3600 * 3600` | expires at `<bucket> + 90000` | `trending` consumer |
| `lb:product_sales:<YYYYMM>` | Sorted set, member `<productId>`, score = units | expires 400 days after the first second of the month | `trending` consumer |
| `lb:vendor_sales:<YYYYMM>` | Sorted set, member `<vendorId>`, score = revenue in minor units of `REPORTING_CURRENCY` (section 3, "Vendor revenue") | same | `trending` consumer |
| `lb:vendor_sales:<YYYYMM>:<CUR>` | Sorted set, member `<vendorId>`, score = revenue in minor units of the order currency `<CUR>`; exact, no conversion | same | `trending` consumer |
| `dedupe:trending:<outboxId>` | String | 7 days | `trending` consumer (purchases only) |
| `cache:v1:trending:<sha256(query + currency + locale + country)>` (valkey-cache) | String, JSON response | 10 s | API |
| `cache:v1:leaderboards:<sha256(query)>` (valkey-cache) | String, JSON response (reporting currency, so the same for every viewer) | 60 s | API |

`<scope>` is `global` or `cat:<categoryId>`, for example `trending:cat:category:018cc251-f7e8-7ba6-a0d7-52bfd754e568:h:1796076000`. Using `EXPIREAT` from the bucket start (not `EXPIRE` from "now") makes the expiry the same whenever the bucket is written, so a slow consumer can't extend it.

Why these TTLs: the 1 h window reads 13 five-minute buckets, the oldest starting 60 minutes before the current bucket. It expires at `start + 7200`, one hour after the current bucket started, so it is always readable while it is in the window. The 24 h window reads 25 hourly buckets; the oldest expires at `start + 90000`, one hour after the current hour started. Same argument.

#### Event ingestion (API)

```
XADD events:interaction MAXLEN ~ 1000000 * type view productId product:0194aaaa-0000-7000-8000-000000000001 categoryId category:018cc251-f7e8-7ba6-a0d7-52bfd754e568 viewerId user:0194bbbb-0000-7000-8000-000000000001 ts 1796079302
"1796079631815-0"
```

`type` is `view` or `add_to_cart`. This field set is the contract for every writer of the stream: `interactions.record(type, product_id, viewer)` (`features/interactions/service.py`) builds it, and both the view endpoint and the cart service call it. `categoryId` is the product's leaf category, read from the read model (`JSON.GET product:<uuid> $.categoryId`, which also proves the product exists). `ts` is the API server's clock, never a client value. `viewerId` is `user:<uuid>` for a signed-in user or `guest:<guestId>` otherwise (section 7), **and only when the visitor granted `personalization`**; otherwise it is the empty string.

#### Consent and the viewer ID

ADR 0016 section 8: everything beyond strictly necessary processing is off until the visitor opts in. A viewer ID in a stream entry is what lets the `recs` group build a browsing history and an affinity profile (feature 13), and lets the `analytics` group count a visitor (feature 08), so it is written only with consent. `interactions.record()` reads the cookie `__Host-consent` through `platform.consent.allows("personalization")` (feature 17/07, which owns the cookie format and `consent_events`):

```python
def record(type_: str, product_id: str, viewer: Viewer, consent: Consent) -> None:
    viewer_id = viewer.id if consent.allows("personalization") else ""
    xadd("events:interaction", type=type_, productId=product_id, categoryId=leaf_category(product_id),
         viewerId=viewer_id, ts=now_seconds())
```

- The trending consumer never reads `viewerId`, so **trending counts every view and add-to-cart** with or without consent. This is a statistic over products, not over people.
- The `recs` group skips entries whose `viewerId` is empty (feature 13); the `analytics` group skips them for its viewer-based metrics (feature 08).
- The cookie is set by the browser and readable by JavaScript, so a client can claim consent it never gave. That only turns on tracking of that client's own history, so it is not a security boundary. A missing, malformed or older-policy-version cookie counts as no consent.
- An empty field value is a valid stream entry (verified on Valkey 9.2: `XADD events:interaction * ... viewerId "" ts <n>` is delivered by `XREADGROUP` with `viewerId` as an empty string).

Who writes which type:

- `view`: `POST /api/events/view` (and `type view` on `POST /api/recommendations/events`, feature 13), reported by the storefront.
- `add_to_cart`: the cart service (feature 03), in `POST /api/cart/items` after `cart_upsert.lua` (mode `add`) returns status `1`, which means the line's quantity went up. The viewer is the cart owner. The client can't report it: `POST /api/events/add-to-cart` and `type add_to_cart` on `POST /api/recommendations/events` return `202 {"accepted": true}` and append nothing, like `/purchase`. A client-reported add-to-cart (weight 3) would let anyone push a product up trending, cart abandonment (feature 08) and affinity (feature 13) without a cart.

Consumer groups are created by the pre-deploy Job (`flask streams init`, as the `ops` user) before `relay`, `api` and the workers start, never by a process at start-up (00-platform). Each group starts at ID `0`, so no entry written before a consumer first reads is missed:

```
XGROUP CREATE events:interaction trending 0 MKSTREAM
OK
XGROUP CREATE events:interaction trending 0 MKSTREAM
(error) BUSYGROUP Consumer Group name already exists
```

`BUSYGROUP` is ignored, so the Job can run on every deploy. Test fixtures call the same `streams init`. The groups on `events:interaction` are `trending`, `recs` (feature 13), both in the `projector` process, and `analytics` (feature 08, `jobs` process). The `trending` group also exists on `events:order`. The `projector` group is **not** created on `events:interaction`: `XACKDEL ... ACKED` deletes an entry only after every group has acknowledged it, and a group that never reads would keep every entry until `MAXLEN` trims it.

#### Interaction consumer (`trending` group)

```
XREADGROUP GROUP trending trending-1 COUNT 100 BLOCK 5000 STREAMS events:interaction events:order > >
1) 1) "events:interaction"
   2) 1) 1) "1796079631815-1"
         2)  1) "type"       2) "add_to_cart"
             3) "productId"  4) "product:0194aaaa-0000-7000-8000-000000000002"
             5) "categoryId" 6) "category:018cc251-f7e8-7ba6-a0d7-52bfd754e568"
             7) "viewerId"   8) "guest:Gx7f2kQ9cT1mN4pR8sV0wA"
             9) "ts"        10) "1796079310"
```

The read runs on the worker's dedicated blocking client (conventions section 9). For each interaction the consumer resolves the parent of the leaf category (`JSON.GET category:<uuid> $.parentId`, cached in process for 5 minutes) and sends one atomic GLIDE batch with two writes per scope (`global`, leaf category, parent category when there is one):

```python
from glide_sync import Batch

def bump(client, scopes: list[str], ts: int, weight: int, member: str, now: int) -> None:
    b5, bh = ts // 300 * 300, ts // 3600 * 3600
    batch = Batch(is_atomic=True)
    for scope in scopes:
        if b5 + 7200 > now:  # EXPIREAT with a past time would delete the bucket
            batch.zincrby(f"trending:{scope}:m5:{b5}", weight, member)
            batch.expireat(f"trending:{scope}:m5:{b5}", b5 + 7200)
        if bh + 90000 > now:
            batch.zincrby(f"trending:{scope}:h:{bh}", weight, member)
            batch.expireat(f"trending:{scope}:h:{bh}", bh + 90000)
    client.exec(batch, raise_on_error=True)
# Reply for one scope, verified: [1.0, True, 1.0, True]
```

Then `XACKDEL events:interaction trending ACKED IDS <n> <id> ...` for the batch.

**No dedupe key for interactions.** Stream entry IDs are unique and the API appends each event once, so the only duplicate is a redelivery: a consumer applied a batch, then died (or stalled past the 60 s `XAUTOCLAIM` idle time) before `XACKDEL`. That over-counts at most one batch (`COUNT 100`) per crash, at most 3 points per product per bucket. A `dedupe:trending:<entryId>` key per interaction would cost one key per event for 7 days (about 7 million keys at 1 million events a day) to make an approximate signal exact. Trending is approximate by definition (conventions section 3), so the design accepts the bounded over-count.

#### Purchase consumer (`trending` group, `events:order`)

`order.confirmed` feeds trending and the leaderboards, which must be exact. The increments and the dedupe key are applied in one Lua script, so a redelivered event is either fully applied once or skipped (`platform/scripts/zincr_once.lua`, verified):

```lua
-- KEYS[1] = dedupe key; KEYS[2 ..] = sorted sets (a key may repeat).
-- ARGV[1] = dedupe TTL in seconds; then three values per sorted set KEYS[i], i >= 2:
--   increment, member, expire-at Unix seconds ('0' = no TTL change).
-- A set whose expire-at is already in the past is skipped: EXPIREAT with a past time deletes the key.
-- Returns 1 when applied, 0 when this event was already applied.
if not server.call('SET', KEYS[1], '1', 'NX', 'EX', ARGV[1]) then
  return 0
end
local now = tonumber(server.call('TIME')[1])
for i = 2, #KEYS do
  local base = 2 + (i - 2) * 3
  local at = tonumber(ARGV[base + 2])
  if at == 0 then
    server.call('ZINCRBY', KEYS[i], ARGV[base], ARGV[base + 1])
  elseif at > now then
    server.call('ZINCRBY', KEYS[i], ARGV[base], ARGV[base + 1])
    server.call('EXPIREAT', KEYS[i], at)
  end
end
return 1
```

For each order line the consumer passes up to 9 sorted sets: the m5 and hourly buckets of `confirmedAtTs` for `global`, the leaf category and the parent category (weight 5, member `<productId>`; 6 sets, 4 for a top-level category), `lb:product_sales:<YYYYMM>` (increment = quantity), `lb:vendor_sales:<YYYYMM>` (increment = the line's revenue in the reporting currency, below, member `<vendorId>`) and `lb:vendor_sales:<YYYYMM>:<CUR>` (increment = `quantity * unitPriceAmount`, member `<vendorId>`). `<YYYYMM>` is the UTC month of `confirmedAt`. Verified run (shown with the sets of one line, 1 trending bucket, 3 boards):

```
EVALSHA <zincr_once> 6 dedupe:trending:0194eeee-...-000000000009 trending:global:m5:<3 h ago> trending:global:h:1796076000 lb:product_sales:202611 lb:vendor_sales:202611 lb:vendor_sales:202611:INR
        604800 5 product:0194aaaa-...0001 <past> 5 product:0194aaaa-...0001 1796166000 2 product:0194aaaa-...0001 1830297600 4000 vendor:019028a4-...7a 1830297600 400000 vendor:019028a4-...7a 1830297600
(integer) 1          -- applied; the 3-hour-old m5 bucket was left untouched, not deleted
EVALSHA <zincr_once> ... (same arguments)
(integer) 0          -- duplicate delivery: nothing changed
ZRANGE lb:vendor_sales:202611 0 9 REV WITHSCORES
1) "vendor:019028a4-b000-75fd-93db-c5276f543d7a"
2) "4000"
ZREVRANK lb:vendor_sales:202611 vendor:019028a4-b000-75fd-93db-c5276f543d7a WITHSCORE
1) (integer) 0
2) "4000"
```

Sorted-set scores are doubles, exact up to 2^53 (about 9 * 10^15 minor units per vendor per month).

#### Vendor revenue in the reporting currency

Vendors sell in orders of many currencies, so a board that adds `unit_price_amount` across orders would add yen to euros. The board `lb:vendor_sales:<YYYYMM>` is in `REPORTING_CURRENCY` (default `EUR`, ADR 0016 section 10) and uses the order's own conversion: `orders.reporting_total_amount` was computed from `total_amount` with the rate in force at confirmation (`fx_as_of`), so `reporting_total_amount / total_amount` is that rate. A line's share is its gross amount (`quantity * unit_price_amount`, before discount, shipping and tax) at that rate, rounded half up in integers:

```python
def line_revenue_reporting(quantity: int, unit_price: int, total: int, reporting_total: int) -> int:
    if total == 0:
        return 0   # a fully discounted order: its reporting total is 0
    line = quantity * unit_price
    return (2 * line * reporting_total + total) // (2 * total)
```

The rebuild SQL (section 6) computes the same number with `floor((2 * q * u * R + T)::numeric / (2 * T))`, so the stream path and the rebuild agree. Sum of lines can differ from the order's `reporting_total_amount` by a few minor units (rounding, and shipping and tax are not vendor revenue); the board is a ranking, not accounting. Verified on PostgreSQL 18 and Valkey 9.2: three confirmed November orders (INR 1,447.00 total = EUR 13.46, JPY 150,000 = EUR 930.00, EUR 104.90) plus one October order gave the stream-fed boards `vendor A 93836`, `vendor B 10454` (EUR cents), `lb:vendor_sales:202611:INR` `{A: 89900, B: 49900}`, `...:JPY` `{A: 150000}`, `...:EUR` `{B: 9990}`, units `{P1: 2, P2: 2}`, and the rebuild SQL returned the same numbers; replaying the four events returned `0` each time and changed nothing. The October order landed in `lb:vendor_sales:202610`.

The per-currency boards are exact (no conversion) and answer "how much did I sell in yen". A change of `REPORTING_CURRENCY` makes new orders carry another `reporting_currency`; the board is for one currency, so change the setting at a month boundary and run the rebuild for the open month (the rebuild keeps only orders whose `reporting_currency` equals the setting and logs how many it skipped).

Leaderboards count **confirmed sales**: an order counts in the month it was confirmed, even if it is cancelled later. The stream path and the rebuild SQL use the same rule, so they always agree.

#### Reading a window

`platform/scripts/zunion_top.lua` is read-only (`no-writes` flag), so it needs no temporary key and could run on a replica. It unions the buckets with their weights inside the server and returns only the top `n` (verified):

```lua
#!lua flags=no-writes
-- KEYS[1 .. #KEYS - ARGV[2]] = product sorted sets to union; the last ARGV[2] keys are exclusion sets.
-- ARGV[1] = how many members to return; ARGV[2] = number of exclusion keys (0 or more);
-- ARGV[3 ..] = one weight per union key.
-- Returns member, score, member, score, ... highest score first, skipping members of any exclusion set.
local n = tonumber(ARGV[1])
local nex = tonumber(ARGV[2])
local nun = #KEYS - nex
local args = {'ZUNION', nun}
for i = 1, nun do args[#args + 1] = KEYS[i] end
args[#args + 1] = 'WEIGHTS'
for i = 1, nun do args[#args + 1] = ARGV[i + 2] end
args[#args + 1] = 'AGGREGATE'
args[#args + 1] = 'SUM'
args[#args + 1] = 'WITHSCORES'
local all = server.call(unpack(args))
local out = {}
local i = #all - 1
while i >= 1 and #out < 2 * n do
  local member = all[i]
  local skip = false
  for k = nun + 1, #KEYS do
    if server.call('ZSCORE', KEYS[k], member) then skip = true; break end
  end
  if not skip then
    out[#out + 1] = member
    out[#out + 1] = all[i + 1]
  end
  i = i - 2
end
return out
```

`ZUNION ... WITHSCORES` returns members in ascending score order (ties in ascending member order), so the script walks the reply from the end. Trending passes `ARGV[2] = 0`; feature 13 passes `user_purchased:<userId>` as an exclusion set.

Window keys and weights (`features/trending/keys.py`, verified):

```python
WINDOWS = {"1h": ("m5", 300, 12), "6h": ("h", 3600, 6), "24h": ("h", 3600, 24)}


def window_keys(scope: str, window: str, now: int) -> tuple[list[str], list[str]]:
    """Bucket keys newest first and one ZUNION weight per key.

    The window is `count` whole buckets long: the current partial bucket, `count - 1` full
    buckets, and the oldest bucket weighted by the part of it still inside the window.
    """
    kind, size, count = WINDOWS[window]
    current = now // size * size
    keys = [f"trending:{scope}:{kind}:{current - i * size}" for i in range(count + 1)]
    inside = 1 - (now - current) / size
    weights = ["1"] * count + [f"{inside:.4f}"]
    return keys, weights
```

At `now = 1796079302` the 1 h window is 13 keys from `trending:global:m5:1796079300` back, the oldest weighted `0.9933`; the 24 h window is 25 hourly keys, the oldest weighted `0.0828`. The window length is then always exactly 1, 6 or 24 hours, and a product's score fades out of the window linearly over one bucket instead of dropping at a bucket boundary.

No extra decay weights inside a window: a score stays equal to the HACKATHON formula over the window (2 views, 2 add-to-carts and 1 purchase score `2 * 1 + 2 * 3 + 1 * 5 = 13`), which keeps it explainable and testable. The sliding window is the decay.

Verified run with events now (`view` + `add_to_cart` on P1), 10 minutes ago (purchase P2), 3 hours ago (purchase P3):

```
1h: ["product:...0002", "5", "product:...0001", "4"]
6h: ["product:...0003", "5", "product:...0002", "5", "product:...0001", "4"]
```

Different windows return different results; P3 is in the 6 h window only.

#### Rendering

The API asks the script for `3 * limit` members (at most 150), then:

1. `FT.SEARCH <settings.search_index> "*" INKEYS <n> <key> ... RETURN 14 name $.price AS price categoryId $.slug AS slug $.images AS images $.ratings AS ratings LIMIT 0 <n>` (index `idx:products` by default, ADR 0007). The index `FILTER "@status == 'active'"` drops archived and draft products, and missing keys are ignored (verified: 4 keys in, 1 archived and 1 missing, 2 rows out). `RETURN` of a bare name only works for an indexed field: `slug`, `images` and `ratings` are not in the index, and the `price` field is `$.price.amount`, so these four are returned by JSON path with an alias (verified on Search 1.3: `price` comes back as the whole object `{"amount":89900,"currency":"INR","compareAt":119900}`, `images` as the whole array, `ratings` as the object; with `RETURN 6 name slug price categoryId images ratings`, `slug` and `ratings` were missing, `price` was the bare amount and `images` was only its first element). Object and array values come back as JSON text. INKEYS results are not in INKEYS order, so the API re-sorts by trending score.
   The `price` object is in **catalog currency minor units** (`CATALOG_CURRENCY`, ADR 0016 section 3), the same unit as the indexed `price` field.
2. `MGET stock:product:<uuid> ...`; a product whose counter is missing or `<= 0` is out of stock and dropped.
3. Keep the first `limit`, add `rank`.
4. **Viewer currency and language.** For each card, `catalog.viewer_price (feature 02)(card["price"], ctx)` (feature 17/02) returns `{"amount", "currency", "compareAt"}` in the viewer's currency: an explicit `product_prices` row when there is one, otherwise the catalog price converted with `fx:rates` (Decimal, half up, ADR 0016 section 3). `catalog.cards(cards, ctx)` (feature 02) swaps `name` for the viewer's locale from `product_i18n:<uuid>`. Conversion is lossy and one way and trending only displays: nothing here is ever converted back or used for a charge (the cart re-quotes, feature 03). Verified with the 2026-12-02 rates of `reference-data.sql` and the ADR 0016 conversion function: INR 899.00 (`89900`) with compare-at INR 1,199.00 renders as `{"amount": 967, "currency": "USD"}` (compare-at 1289), `{"amount": 1560, "currency": "JPY"}` (compare-at 2081, JPY has no minor unit), `{"amount": 891, "currency": "EUR"}`, and unchanged for INR; a null `compareAt` stays null.
5. Cache the JSON in `valkey-cache` for 10 s under `cache:v1:trending:<sha256(query + currency + locale + country)>` (conventions section 5), so two viewers with different currencies never share an entry. The response carries `Content-Language` and `Vary: Accept-Language, X-Currency`. The score ranking itself is the same for everyone; only the card fields differ.

## 4. API

All responses use the platform error format. IDs are validated with `ids.parse_id` (`400 invalid_id`).

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/trending` | none | `?window=1h\|6h\|24h` (default `1h`), `?limit=1..50` (default 20) | `200 {"scope": "global", "window": "1h", "generatedAt": "2026-11-30T22:55:00Z", "currency": "USD", "items": [{"rank": 1, "productId": "product:...", "score": 12.0, "product": {"id", "name", "slug", "price": {"amount": 967, "currency": "USD", "compareAt": {"amount": 1289, "currency": "USD"}}, "image", "categoryId", "ratings"}}]}`; currency and locale follow the viewer context (feature 17/03) | `400 invalid_window`, `400 invalid_limit` |
| GET | `/api/trending/:categoryId` | none | same query | same, `"scope": "category:<uuid>"` | `400 invalid_id`, `404 category_not_found`, `400 invalid_window` |
| POST | `/api/events/view` | optional (session or guest cookie; CSRF header when a session cookie is sent) | `{"productId": "product:<uuid>"}` | `202 {"accepted": true}` | `400 invalid_id`, `404 product_not_found`, `429 rate_limit_exceeded` |
| POST | `/api/events/add-to-cart` | same | `{"productId": "product:<uuid>"}` | `202 {"accepted": true}`; appends nothing (the cart service emits `add_to_cart`) | `400 invalid_id`, `429 rate_limit_exceeded` |
| POST | `/api/events/purchase` | session required | `{"orderId": "order:<uuid>"}` | `202 {"accepted": true, "countedFrom": "order.confirmed"}`; no counter changes | `401 unauthenticated`, `404 order_not_found` (not the caller's, or not confirmed) |
| GET | `/api/leaderboards/products` | none | `?month=YYYYMM` (default current UTC month, at most 12 months back), `?limit=1..50` | `200 {"board": "product_sales", "month": "202611", "items": [{"rank": 1, "productId": "...", "units": 2, "product": {...}}]}` (units, no money; `product.price` in the viewer currency as above) | `400 invalid_month` |
| GET | `/api/leaderboards/vendors` | `admin`: full board; `vendor`: own entry only | `?month=YYYYMM`, `?currency=<CUR>` (optional: the exact board in that order currency; default is the reporting-currency board) | admin: `200 {"board": "vendor_sales", "month": "...", "currency": "EUR", "items": [{"rank", "vendorId", "revenue": {"amount": 93836, "currency": "EUR"}}]}`; vendor: `{"items": [{"rank": 3, "vendorId": "...", "revenue": {"amount": 4000, "currency": "EUR"}}]}` (`ZREVRANK ... WITHSCORE`); the reporting board is an approximate ranking (section 3, "Vendor revenue") | `401`, `403 forbidden`, `400 invalid_month`, `400 invalid_currency` |

`POST /api/events/purchase` checks ownership with:

```sql
SELECT status, confirmed_at IS NOT NULL AS confirmed FROM shop.orders
WHERE id = :order_id AND user_id = :user_id;
```

It accepts a client call only so the HACKATHON contract still works. Counting it would let any client add 5 points to any product. `POST /api/events/add-to-cart` is a no-op for the same reason: the add-to-cart event comes from the cart service after a real quantity increase (section 3), so a client can't add 3 points without a cart, and nothing is counted twice when the storefront still calls the endpoint.

The products leaderboard hides archived products through the same `INKEYS` query but does not hide out-of-stock ones: a best seller that sold out is still a best seller. The vendor board is restricted because revenue is business data.

## 5. Flows

### Interaction to bucket

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant VS as valkey-state
  participant W as trending consumer
  B->>API: POST /api/events/view (productId)
  API->>API: rate limit (feature 12), resolve viewerId, read __Host-consent (empty viewerId without personalization)
  API->>VS: JSON.GET product:<uuid> $.categoryId
  VS-->>API: ["category:<leaf>"] or nil (404)
  API->>VS: XADD events:interaction MAXLEN ~ 1000000 * type view ... ts <now>
  API-->>B: 202 accepted
  W->>VS: XREADGROUP GROUP trending ... BLOCK 5000 STREAMS events:interaction events:order > >
  VS-->>W: entries
  W->>VS: Batch: ZINCRBY + EXPIREAT per scope (global, leaf, parent) and bucket size
  W->>VS: XACKDEL events:interaction trending ACKED IDS n ...
```

### Purchase to buckets and leaderboards

```mermaid
sequenceDiagram
  autonumber
  participant CO as checkout (feature 10)
  participant PG as PostgreSQL
  participant R as relay
  participant VS as valkey-state
  participant W as trending consumer
  CO->>PG: UPDATE orders SET status = 'confirmed', INSERT outbox order.confirmed (items payload), COMMIT
  R->>VS: XADD events:order ... outboxId <id> type order.confirmed payload {...}
  W->>VS: XREADGROUP GROUP trending ... STREAMS events:interaction events:order > >
  W->>VS: EVALSHA zincr_once KEYS dedupe:trending:<outboxId>, buckets, lb:product_sales, lb:vendor_sales
  VS-->>W: 1 (applied) or 0 (already applied)
  W->>VS: XACKDEL events:order trending ACKED IDS 1 <entryId>
```

### Reading a window

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant VC as valkey-cache
  participant VS as valkey-state
  B->>API: GET /api/trending?window=6h (X-Currency, Accept-Language)
  API->>VC: GET cache:v1:trending:<sha256 incl. currency, locale, country>
  alt hit
    VC-->>API: JSON
  else miss or cache down
    API->>VS: EVALSHA zunion_top KEYS 7 hourly buckets ARGV 60 0 weights
    VS-->>API: member, score pairs
    API->>VS: FT.SEARCH idx:products "*" INKEYS n ... RETURN 14 name $.price AS price ...
    API->>VS: MGET stock:product:<uuid> ...
    API->>API: viewer_price (fx:rates) and localize names
    API->>VC: SET cache:v1:trending:<sha256 incl. currency, locale, country> <json> EX 10
  end
  API-->>B: 200 items
```

### Window composition

```mermaid
flowchart LR
  E["event at ts"] --> M5["m5 bucket: ts div 300"]
  E --> H["hourly bucket: ts div 3600"]
  M5 --> W1["1h = 12 m5 buckets + oldest weighted"]
  H --> W6["6h = 6 hourly buckets + oldest weighted"]
  H --> W24["24h = 24 hourly buckets + oldest weighted"]
  W1 --> U["ZUNION WEIGHTS AGGREGATE SUM in zunion_top.lua"]
  W6 --> U
  W24 --> U
  U --> F["filter: active (idx:products FILTER), in stock (stock counter)"]
  F --> C["cache 10 s in valkey-cache"]
```

### Why the API does not write the counters

One path only: the API appends to the stream and the `trending` consumer writes every counter.

- Purchases already arrive through `events:order`, so weights, bucket rules, category resolution and the late-event guard live in one consumer.
- The acceptance criterion is "updates in real time". The consumer wakes as soon as an entry arrives (`BLOCK`), adding well under a second, which the 10 s response cache hides anyway.
- The same entry feeds `recs` and `analytics`, and it can be replayed. A direct `ZINCRBY` in the API would add 6 to 12 writes to the request path and a second code path to keep in sync.

## 6. Consistency, concurrency and failure modes

| Failure | Effect | Handling |
|---------|--------|----------|
| `valkey-state` down | Events rejected, trending unavailable | `POST /api/events/*` returns `202` anyway after logging (events are best effort, the shopper's page must not fail); `GET /api/trending` returns `503 dependency_unavailable` unless the cache has the answer |
| `valkey-cache` down | Every request computes the window | Cache calls time out after 100 ms and count as misses |
| Consumer dies after applying, before `XACKDEL` | Interactions in that batch counted twice; purchases not (dedupe) | Accepted, see section 3. `XAUTOCLAIM events:interaction trending <consumer> 60000 0-0 COUNT 100` takes the batch over |
| Consumer lags more than 2 h | Late interactions would target expired buckets | Skipped by the expiry guard (never deletes a bucket); alert on `stream_group_lag{group="trending"}` |
| `MAXLEN` trims entries the group has not read | Lost interactions | Alert on `XINFO GROUPS` `lag`; interactions are not replayable from PostgreSQL (accepted) |
| PostgreSQL down | No new purchases | Views and add-to-cart keep working |
| Two consumers in the group | Entries split between them | Atomic batch per event and atomic script per purchase, so no partial writes |
| Category changes parent | Old parent keeps the past scores until its buckets expire (at most 25 h) | Accepted |
| Late outbox republish (relay crash) | Duplicate `order.confirmed` entry | `dedupe:trending:<outboxId>` |

### Leaderboard rebuild

`flask leaderboards rebuild --month 202611` is the disaster-recovery path when `valkey-state` lost data. It runs with the `trending` consumer stopped:

1. Compute the boards from PostgreSQL (verified; the 2026-10-31T23:59:59Z order is excluded from November):

   ```sql
   SELECT oi.product_id, sum(oi.quantity) AS units
   FROM shop.order_items oi
   JOIN shop.orders o ON o.id = oi.order_id
   WHERE o.confirmed_at >= make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC')
     AND o.confirmed_at <  make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC') + interval '1 month'
   GROUP BY oi.product_id
   ORDER BY units DESC, oi.product_id;

   -- vendor revenue in the reporting currency: the same integer arithmetic as line_revenue_reporting()
   SELECT oi.vendor_id,
          sum(CASE WHEN o.total_amount = 0 THEN 0
                   ELSE floor((2 * oi.quantity * oi.unit_price_amount * o.reporting_total_amount + o.total_amount)::numeric
                              / (2 * o.total_amount)) END)::bigint AS revenue_amount
   FROM shop.order_items oi
   JOIN shop.orders o ON o.id = oi.order_id
   WHERE o.confirmed_at >= make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC')
     AND o.confirmed_at <  make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC') + interval '1 month'
     AND o.reporting_currency = :reporting_currency      -- orders of another reporting currency are skipped and counted in the log
   GROUP BY oi.vendor_id
   ORDER BY revenue_amount DESC, oi.vendor_id;

   -- exact revenue per order currency (one board per currency)
   SELECT o.currency, oi.vendor_id, sum(oi.quantity * oi.unit_price_amount) AS revenue_amount
   FROM shop.order_items oi
   JOIN shop.orders o ON o.id = oi.order_id
   WHERE o.confirmed_at >= make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC')
     AND o.confirmed_at <  make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC') + interval '1 month'
   GROUP BY o.currency, oi.vendor_id
   ORDER BY o.currency, revenue_amount DESC, oi.vendor_id;
   ```

   Verified (PostgreSQL 18, the seed in section 3): units `P1 2, P2 2`; reporting revenue `vendor A 93836, vendor B 10454`; per currency `EUR {B: 9990}`, `INR {A: 89900, B: 49900}`, `JPY {A: 150000}`; identical to the stream-fed boards.

2. Replace each board (`lb:product_sales`, `lb:vendor_sales`, and one `lb:vendor_sales:<YYYYMM>:<CUR>` per currency in the result) in one atomic batch: `DEL`, `ZADD` in chunks of 500, `EXPIREAT <month start + 400 days>`. A per-currency board that no longer has orders is deleted.
3. Mark the `order.confirmed` events of that month that could still be redelivered (outbox rows are kept 7 days) as applied, so the restarted consumer doesn't count them again: `SET dedupe:trending:<outboxId> 1 NX EX 604800` for each id from:

   ```sql
   SELECT ob.id
   FROM shop.outbox ob
   JOIN shop.orders o ON o.id = ob.aggregate_id
   WHERE ob.aggregate = 'order' AND ob.event_type = 'order.confirmed'
     AND ob.created_at >= now() - interval '7 days'
     AND o.confirmed_at >= make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC')
     AND o.confirmed_at <  make_timestamptz(:year, :month, 1, 0, 0, 0, 'UTC') + interval '1 month'
   ORDER BY ob.id;
   ```

   The trending points of those events are skipped too. Trending buckets are not rebuilt: they are approximate and refill within an hour.
4. Start the consumer.

Cluster mode (not v1): `zincr_once.lua` touches keys of many products and categories, and the batch touches several scopes. In cluster mode the purchase script would split per hash slot with one dedupe key per slot, and the interaction batch would become non-atomic per-slot pipelines. Window reads would need all buckets of a scope in one slot (`trending:{<scope>}:m5:<bucket>`).

## 7. Security

- Viewer identity: `viewerId` comes from the session (`user:<uuid>`) or the guest cookie (`guest:<guestId>`), never from the request body, and goes into the stream only with `personalization` consent (section 3). The trending counters hold no viewer data at all. The guest ID is `secrets.token_urlsafe(16)` in a `__Host-guest` cookie (`Secure; HttpOnly; SameSite=Lax; Path=/`, 30 days), issued by the platform on the first request without one (`platform/viewer.py`, conventions section 9; also used by features 03, 05 and 13).
- `productId` must parse as `product:<uuidv7>` and exist in the read model; the stream never holds an unvalidated value. `ts` is server time.
- Abuse: event endpoints are rate limited by feature 12 (rule `/api/events`: 120 per minute anonymous, 300 authenticated). A bot can still inflate views within the limit. Add-to-cart events (weight 3) come only from the cart service and purchases (weight 5) only from confirmed orders, so neither can be forged through the event endpoints. A bot can still add to a guest cart; that is bounded by the `/api/cart` rate limit and the 50-line, 10-per-line cart caps (feature 03).
- CSRF: signed-in requests need `X-CSRF-Token` (conventions section 8). Guest requests carry no session, and a cross-site POST doesn't carry the `SameSite=Lax` guest cookie, so the most a forged request can do is count one anonymous view.
- The vendor leaderboard shows revenue only to admins; a vendor sees only its own row.
- `HOTKEYS GET` is `@admin`; only the metrics user has `+hotkeys|get` (conventions section 7). The API never runs it.

## 8. Observability

- Metrics: `interaction_events_total{type,viewer="identified|anonymous"}`, `interaction_events_rejected_total{reason}`, `trending_consumer_lag_seconds` (now minus entry time of the last processed entry), `trending_late_bucket_skips_total{size}`, `trending_purchase_dedupe_hits_total`, `trending_render_filtered_total{reason="inactive|out_of_stock"}`, `trending_cache_hits_total`, plus the platform's `stream_group_lag{stream,group}`.
- Logs: `interaction.accepted` (debug, sampled 1%), `trending.purchase_applied` with `outboxId`, `leaderboard.rebuilt` with counts.
- Traces: span `trending.window` with attributes `scope`, `window`, `candidates`, `returned`.
- Grafana panel "Hot keys vs trending": `HOTKEYS GET` output from the metrics exporter (top `product:<uuid>` keys by QPS) next to the 1 h global top 10. A product hot in `HOTKEYS` but missing from trending points to read traffic without events (for example a bot or a broken event call in the storefront).

## 9. Test plan (TDD)

Write the tests in this order. Integration tests use `valkey/valkey-bundle:9.2-alpine` and `postgres:18`.

1. Unit: `window_keys("global", "1h", 1796079302)` returns 13 keys starting `trending:global:m5:1796079300` and last weight `0.9933`; `24h` returns 25 keys with last weight `0.0828`; `6h` returns 7. Hypothesis: weights are 1 except the last, which is in `(0, 1]`.
2. Unit: scope list for a product in a leaf category with a parent is `["global", "cat:<leaf>", "cat:<parent>"]`; for a top-level category it has two entries.
3. Unit: purchase line to script arguments: 9 keys per line (7 for a top-level category), `lb:` increments are quantity, `line_revenue_reporting(...)` and `quantity * unitPriceAmount`, month from `confirmedAtTs` in UTC (an order at `2026-10-31T23:59:59Z` lands in `202610`). `line_revenue_reporting(1, 89900, 144700, 1346) == 836`, with `total == 0` it returns `0`; Hypothesis: for one order the lines sum to within the number of lines of `reporting_total` when the lines sum to `total`.
4. Integration: `test_view_event_is_appended_with_server_timestamp`: with `personalization` consent the entry has `type view`, the product's `categoryId`, the caller's `viewerId`, and `ts` within 1 s of server time even if the body has a `ts` field.
   `test_view_without_consent_has_empty_viewer_id`: no `__Host-consent` cookie, or one without `personalization`, gives an entry with `viewerId` empty and the trending buckets still incremented; `test_view_with_consent_has_viewer_id`; a malformed or old-policy cookie counts as no consent.
5. Integration: `test_unknown_or_malformed_product_is_rejected` (`404 product_not_found`, `400 invalid_id`), nothing appended.
6. Integration: `test_add_to_cart_endpoint_appends_nothing`: `POST /api/events/add-to-cart` and `type add_to_cart` on `/api/recommendations/events` return `202`, `XLEN events:interaction` unchanged. The cart-side emission is tested in feature 03 (`test_cart_add_appends_add_to_cart`).
7. Integration: `test_groups_start_at_zero`: after `flask streams init`, an entry appended before any consumer reads is delivered to `trending`, `recs` and `analytics`.
8. Integration: `test_scores_use_weights_1_3_5`: 2 views + 2 add-to-cart entries (appended with `interactions.record`, as the cart service does) + 1 confirmed order line give score 13 in the 1 h window.
9. Integration: `test_purchase_outranks_add_to_cart_outranks_view`.
10. Integration: `test_windows_differ`: events written into buckets 3 hours old appear in 6 h and 24 h, not in 1 h.
11. Integration: `test_old_bucket_slides_out`: with a fixed clock, a bucket outside the window is not read, and its TTL is `<bucket> + 7200 - now`.
12. Integration: `test_late_event_never_deletes_a_bucket`: an interaction 3 h old leaves existing m5 buckets intact (no `EXPIREAT` in the past).
13. Integration: `test_parent_category_trending_includes_child_products`.
14. Integration: `test_purchase_is_counted_from_order_confirmed` and `test_duplicate_order_confirmed_is_counted_once` (`zincr_once` returns 0 the second time, scores unchanged).
15. Integration: `test_purchase_endpoint_never_increments`; returns `404` for another user's order.
16. Integration: `test_prices_are_returned_in_viewer_currency`: with `fx:rates` from `reference-data.sql`, INR 89900 renders `967` USD, `1560` JPY, `891` EUR; `compareAt` converts too; the cached entry for USD is not served to a JPY viewer (cache key includes currency, locale, country); the response has `Vary: Accept-Language, X-Currency`.
    Integration: `test_archived_and_out_of_stock_are_hidden`: an archived product (index filter) and a product with `stock:` 0 or missing are not returned; `limit` is still met from the over-fetched candidates; each returned card has `slug`, the `price` object, the full `images` array and `ratings`.
17. Integration: `test_event_visible_within_one_second_without_cache`.
18. Integration: `test_trending_is_cached_for_10_seconds` and `test_cache_down_still_answers`.
19. Integration: `test_consumer_redelivery_overcounts_at_most_one_batch` (documents the accepted behaviour).
20. Integration: `test_leaderboard_matches_sql_rebuild`: after N random confirmed orders in INR, JPY, EUR and USD, the stream-fed boards (units, reporting-currency revenue, per-currency revenue) equal the rebuild SQL; the rebuild marks recent outbox IDs so a replay changes nothing.
    `test_vendor_revenue_uses_reporting_amount`: an INR order and a JPY order for the same vendor add their `reporting_total_amount` shares, not raw amounts (vendor A `93836`, B `10454` in the seed of section 3); `test_per_currency_boards_are_exact`; `test_rebuild_skips_other_reporting_currency` (logged count).
21. Contract: every endpoint in section 4 against its Pydantic model, including error bodies; vendor sees only its own leaderboard row, customer gets `403`; `?currency=` returns the exact per-currency board and `400 invalid_currency` for an unknown one.

## 10. Issue breakdown

- [`docs/issues/04-trending/01-interaction-events-api.md`](../../issues/04-trending/01-interaction-events-api.md)
- [`docs/issues/04-trending/02-trending-consumer-buckets.md`](../../issues/04-trending/02-trending-consumer-buckets.md)
- [`docs/issues/04-trending/03-trending-read-api.md`](../../issues/04-trending/03-trending-read-api.md)
- [`docs/issues/04-trending/04-sales-leaderboards.md`](../../issues/04-trending/04-sales-leaderboards.md)
- [`docs/issues/04-trending/05-leaderboard-rebuild-and-hotkeys-panel.md`](../../issues/04-trending/05-leaderboard-rebuild-and-hotkeys-panel.md)

## 11. Open questions

- Should trending be offered per shopper country? v1 does not (section 11, "Country trending"). Operators of one-country shops lose nothing; a multi-country shop sees the same trending list everywhere.
- Should a confirmed order that is later cancelled be subtracted from the leaderboards? This design counts confirmed sales (simpler, and the rebuild agrees). Subtracting needs feature 10's `order.cancelled` event to carry the items and the previous status.

### Country trending (backlog, not built)

`trending:country:<CC>:...` buckets would give each country its own trending list. Not in v1, for these reasons:

- **Memory.** A bucket holding 1,000 products takes 90,392 bytes (`MEMORY USAGE` on Valkey 9.2, members `product:<uuid>`). A scope keeps 24 five-minute and 25 hourly buckets alive (about 49 keys). Per country that is at most about 4.4 MB (49 keys x 90 KB) for the country scope, and the same again for each `(country, category)` pair that gets traffic. With 30 enabled countries and only the country scope that is about 130 MB worst case; with category pairs it grows by the number of active categories. Real buckets are smaller, because few products are viewed in 5 minutes in a small country, but that is a guess until it is measured.
- **Writes.** Every event would add 2 more `ZINCRBY` + `EXPIREAT` pairs (m5 and hourly) for its country, plus 4 more for the country and category scope.
- **Consumer change.** The entry has no country field. The API would add `country` (from the viewer context, never from the body) to `events:interaction`, the order payload would add `shippingCountry`, and `window_keys` would take a country scope. Cart-service entries need the same field. The field is coarse and not personal data, so it needs no consent.
- **Read path.** `GET /api/trending?country=` would fall back to `global` when the country list has fewer than `limit` items.

The backlog issue should start with a measurement on real traffic. The viewer's country is not used anywhere in trending today.
