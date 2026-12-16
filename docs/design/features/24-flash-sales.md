# 24. Flash sales

> Not a HACKATHON.md challenge: completes the storefront's deal sections. Depends on: 00-platform, 02-catalog, 03-cart-coupons, 10-checkout, 17-global-commerce (money), 19-storefront-api, 21-staff-console.

## 1. Goal and scope

A flash sale (a **deal**) sells a limited number of units of one product at a lower price during a fixed UTC window. Shoppers see the deal price, a countdown and how many deal units are left on the home page sections that already exist (`FlashSalesOne`, `DealsOne`, `HotDealsOne`, `DealsSection`, `DaySaleOne`, `BigDealOne`), on the product page and in the cart. Staff create, change and cancel deals in the staff console.

What makes it a Valkey feature: hundreds of shoppers race for a few units in the first seconds. Two `INCREX` gates on `valkey-state` turn the race into single-command admissions (one counts deal units down, one caps each buyer), so PostgreSQL only sees the requests that will succeed. PostgreSQL stays the authority (conditional updates), like the stock gate of feature 10.

Rules:

- One deal per product at a time (a PostgreSQL exclusion constraint). Windows are at most 14 days long and may be back to back.
- The deal price in a currency is the explicit `deal_prices` row for that currency, otherwise `percent_off` of the viewer's normal price (feature 02's `viewer_price`), rounded so the shopper never pays more than the percentage says: `deal = price - price * percent_off // 100`.
- `quantity` deal units, `per_user_limit` units per signed-in buyer (1 to 10). Guests see deals but checkout needs a session (feature 10).
- A deal price is **honoured while the units are reserved**: checkout start takes the deal units together with the stock, and the order keeps the deal price until it is confirmed or released (cancel, expiry, payment failure). A deal that ends while the order is pending does not change the order.
- Deal lines take no coupon discount unless the deal says `coupons_allowed`.
- The cart never locks a deal price: feature 03's price lock keeps holding the normal price, and the deal is applied on top while it is live.

Out of scope: several products per deal (bundles), tiered prices, vendor-created deals (staff only; feature 28 may add a vendor route), waitlists for sold-out deals, a live remaining-units push over SSE (the sections poll; section 11).

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| At most `quantity` units sell at the deal price, under any concurrency | `deal_left:<dealId>` gate `INCREX ... BYINT -q LBOUND 0`, then `UPDATE deals SET claimed = claimed + q WHERE claimed + q <= quantity` | `test_200_buyers_race_for_20_deal_units` |
| A buyer gets at most `per_user_limit` units | `deal_user:<dealId>:<userId>` gate `INCREX ... EX <ttl> ENX UBOUND <limit>`, then the conditional upsert on `deal_user_claims` | `test_buyer_cannot_exceed_per_user_limit_in_parallel` |
| Deal price only inside the window | API and checkout compare `startsAtTs <= now < endsAtTs` on the read model; PostgreSQL re-checks `now() <@ tstzrange(starts_at, ends_at)` in the claim `UPDATE` | `test_deal_price_not_given_before_start_or_after_end` |
| Honoured while reserved, released on cancel or expiry | Order lines store `deal_id` and `list_unit_price_amount`; the release paths of feature 10 return the deal units | `test_cancel_returns_deal_units`, `test_expired_order_returns_deal_units`, `test_pending_order_keeps_deal_price_after_deal_ends` |
| Price in the viewer's currency | `deal_price()` (section 3.3) on top of feature 02's `viewer_price` | `test_deal_price_explicit_currency_and_percent` |
| No overlapping deals on a product | `EXCLUDE USING gist (product_id WITH =, tstzrange(starts_at, ends_at) WITH &&)` | `test_overlapping_deal_is_rejected` |
| Countdown without trusting the browser clock | `serverTime`, `startsAt`, `endsAt` in every response | `Countdown.test.js` |
| Staff manage deals | `/api/admin/deals*`, staff console screen | `test_staff_creates_deal`, `DealsAdmin.test.jsx` |

## 3. Data model

### PostgreSQL

New tables (proposed for `schema.sql`, next to the coupons section; `btree_gist` is needed for the exclusion constraint on a `uuid`, and verified on `postgres:18`):

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE deals (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id        uuid NOT NULL REFERENCES products (id),
  title             text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  percent_off       smallint CHECK (percent_off BETWEEN 1 AND 90),       -- NULL = only explicit deal_prices
  quantity          integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),   -- deal units, not stock
  claimed           integer NOT NULL DEFAULT 0 CHECK (claimed >= 0),     -- reserved + sold, minus releases
  per_user_limit    smallint NOT NULL DEFAULT 1 CHECK (per_user_limit BETWEEN 1 AND 10),
  coupons_allowed   boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),  -- live/ended follow from the clock
  created_by        text NOT NULL,                                       -- staff uid (feature 18) or 'user:<uuid>' of an admin
  created_at, updated_at, version ...,
  CHECK (ends_at > starts_at),
  CHECK (ends_at - starts_at <= interval '14 days'),
  CHECK (claimed <= quantity),
  EXCLUDE USING gist (product_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status <> 'cancelled')
);

CREATE TABLE deal_prices (deal_id, currency, amount, PRIMARY KEY (deal_id, currency));   -- explicit deal price per currency
CREATE TABLE deal_user_claims (deal_id, user_id, quantity CHECK (quantity >= 0), PRIMARY KEY (deal_id, user_id));

ALTER TABLE order_items
  ADD COLUMN deal_id                uuid REFERENCES deals (id),
  ADD COLUMN list_unit_price_amount bigint CHECK (list_unit_price_amount >= 0),   -- the price without the deal, same currency
  ADD CONSTRAINT order_items_deal_price CHECK ((deal_id IS NULL) = (list_unit_price_amount IS NULL)
                                               AND (list_unit_price_amount IS NULL OR unit_price_amount <= list_unit_price_amount));
```

Status is `scheduled` or `cancelled`; whether a deal is *upcoming*, *live* or *ended* follows from the clock, so no job has to flip a status at the second the window opens. Ranges are half open (`[starts_at, ends_at)`), so a deal ending at 12:00 and the next starting at 12:00 don't overlap.

Verified on `postgres:18` with the full `schema.sql` plus these tables: an overlapping deal on the same product is refused with `deals_product_id_tstzrange_excl`; a back-to-back deal is accepted; `claimed = 21` on a 20-unit deal is refused by `deals_check2`; the conditional claim below returns one row for 20 units and no row for the 21st; the per-user upsert returns `2` and then no row for a third unit with limit 2; an order line with a deal price above its list price is refused by `order_items_deal_price`.

The two authoritative statements, run inside feature 10's start transaction:

```sql
-- deal units: no row = sold out or outside the window (the gate let a request through that PostgreSQL refuses)
UPDATE shop.deals SET claimed = claimed + :q
 WHERE id = :deal_id AND status = 'scheduled' AND now() >= starts_at AND now() < ends_at
   AND claimed + :q <= quantity
RETURNING claimed;

-- per-user cap: the ON CONFLICT row lock serialises one buyer's parallel checkouts
INSERT INTO shop.deal_user_claims (deal_id, user_id, quantity) VALUES (:deal_id, :user_id, :q)
ON CONFLICT (deal_id, user_id) DO UPDATE SET quantity = deal_user_claims.quantity + EXCLUDED.quantity, updated_at = now()
 WHERE deal_user_claims.quantity + EXCLUDED.quantity <= :per_user_limit
RETURNING quantity;
```

Release (cancel, expiry, payment failure, late payment refund) runs in the same transaction that wins the order's status change (feature 10 section 5.4): `UPDATE deals SET claimed = claimed - q` and `UPDATE deal_user_claims SET quantity = quantity - q` for each order line with a `deal_id`. A confirmed order keeps its claim: `claimed` then counts sold units.

Changes are written with an outbox row, aggregate `deal` (`deal.created`, `deal.updated`, `deal.cancelled`; `deal.claimed` is **not** emitted per checkout, the counter is in Valkey). The `outbox.aggregate` list gains `'deal'`.

### Valkey (`valkey-state`)

Verified with `valkey-cli` against `valkey/valkey-bundle:9.2-alpine` (Valkey 9.2.0):

| Key | Command | Reply (verified) |
|-----|---------|------------------|
| `deal:<uuid>` | JSON read model (below), written by the projector with `project_json.lua` (00-platform) | |
| `deals:by_end` | `ZADD deals:by_end <endsAtMs> deal:<uuid>` (scheduled deals only; removed on cancel and by `deal-tick` one hour after the end) | `1` |
| | `ZRANGEBYSCORE deals:by_end (<nowMs> +inf LIMIT 0 200` | live and upcoming deals, soonest end first |
| `deals:product:<productId>` | `ZADD deals:product:<p> <startsAtMs> deal:<uuid>` | `1` |
| | `ZREVRANGEBYSCORE deals:product:<p> <nowMs> -inf LIMIT 0 1` | the latest deal that has started (`deal:a` for scores 1000 and 5000 at now 3000; empty at now 500); the caller checks `endsAtTs` |
| `deal_left:<dealUuid>` | `SET deal_left:<d> <quantity - claimed> NX EX <ttl>` (seed; `ttl = endsAt - now + 86400`) | `OK`, nil if it exists |
| | `INCREX deal_left:<d> BYINT -2 LBOUND 0` on 20 | `[18, -2]` |
| | `INCREX deal_left:<d> BYINT -1 LBOUND 0` on a **missing** key | `[0, 0]` and the key is not created: seed from PostgreSQL with `SET ... NX EX` and retry once, as for `stock:` |
| | `deal_release.lua` (below) `+2` on 18 | `20`; TTL kept (3600 stayed 3600) |
| | `deal_release.lua` on a missing key | nil, nothing created |
| `deal_user:<dealUuid>:<userUuid>` | `INCREX deal_user:<d>:<u> BYINT 2 EX <ttl> ENX UBOUND 2` on a missing key | `[2, 2]`, TTL set |
| | same with `BYINT 1` | `[2, 0]`: blocked, TTL unchanged |
| | `INCREX deal_user:<d>:<u> BYINT -2 LBOUND 0` (release) | `[0, -2]`, TTL kept |

The deal gate counts **down** on purpose. An `INCREX ... BYINT 1 UBOUND 20` on a missing key creates it at `1` without a TTL (verified: `[1, 1]`, then `TTL` `-1`), which would let a lost key admit `quantity` more buyers. Counting down from a seeded value fails closed: a missing key looks sold out until it is seeded from PostgreSQL. The per-user gate may count up, because `ENX` gives the key its TTL on creation and PostgreSQL's upsert is the real cap.

```lua
-- deal_release.lua: KEYS[1] = deal_left:<d>, ARGV[1] = units. Never re-creates an expired or missing gate:
-- the next checkout seeds it from PostgreSQL, which already has the release.
if server.call('EXISTS', KEYS[1]) == 1 then return server.call('INCRBY', KEYS[1], ARGV[1]) end
return false
```

`INCREX` is all or nothing: `BYINT -3` with 2 left returns `[2, 0]` and takes nothing (verified with `BYINT 3 UBOUND 2` on 0: `[0, 0]`).

`deal:<uuid>` read model (amounts in the catalog currency; the API converts per viewer):

```json
{
  "id": "deal:0192d4ea-1a2b-7c3d-8e4f-5a6b7c8d9e0f",
  "productId": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f",
  "title": "Galaxy Ultra Pro: 30% off for 2 hours",
  "startsAt": "2027-06-01T10:00:00Z", "startsAtTs": 1811844000,
  "endsAt": "2027-06-01T12:00:00Z", "endsAtTs": 1811851200,
  "percentOff": 30,
  "prices": {"EUR": 1499},
  "quantity": 20, "perUserLimit": 2, "couponsAllowed": false,
  "status": "scheduled",
  "version": 3
}
```

`claimed` is not in the read model: the live count is `quantity - deal_left`, read with `MGET deal_left:<d1> deal_left:<d2> ...` when a list is served (a missing value is shown as `quantity` minus PostgreSQL's `claimed`, read once and used to seed).

Cluster note: `deal_left:<d>` and `deal_user:<d>:<u>` are touched by separate single-key commands; no hash tags are needed.

### 3.3 Pricing (pure Python, `features/deals/pricing.py`)

```python
def deal_price(normal: int, currency: str, percent_off: int | None, prices: dict[str, int]) -> int | None:
    """Deal unit price in `currency` minor units, or None when the deal has no price in that currency."""
    if currency in prices:
        return min(prices[currency], normal)        # an explicit price never exceeds the normal price
    if percent_off is None:
        return None                                  # explicit-only deal, no row for this currency: no deal here
    return normal - normal * percent_off // 100      # the discount rounds down, like coupons (conventions section 5)


def is_live(deal: dict, now_ts: int) -> bool:
    return deal["status"] == "scheduled" and deal["startsAtTs"] <= now_ts < deal["endsAtTs"]


assert deal_price(199900, "INR", 30, {}) == 139930
assert deal_price(3000, "JPY", 33, {}) == 2010
assert deal_price(1999, "EUR", 30, {"EUR": 1499}) == 1499
assert deal_price(1299, "EUR", None, {"EUR": 1499}) == 1299
assert deal_price(1999, "USD", None, {"EUR": 1499}) is None
```

`normal` is the price the shopper would pay without the deal: feature 03's unit price (the lower of the live price lock and `viewer_price`).

## 4. API

Responses carry `serverTime` (ISO 8601 UTC) so the countdown uses the server clock. Amounts are `{"amount", "currency"}` in the viewer's currency (ADR 0016).

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/deals` | none | `?state=live\|upcoming\|all` (default `live`), `?categoryId=`, `?limit=1..50` (20) | `200 {"serverTime", "items": [deal summary]}` sorted by `endsAt` | `400 validation_error` |
| GET | `/api/deals/:id` | none | | `200` deal summary | `400 invalid_id`, `404 deal_not_found` (also cancelled) |
| GET | `/api/products/:id` | (feature 02) | | gains `"deal": deal summary \| null` for a live or next upcoming deal | |
| GET | `/api/cart` | (feature 03) | | each line gains `"deal": {"id", "endsAt", "price", "maxQuantity", "remaining"} \| null`; `unitPrice` is the deal price while live | |
| POST | `/api/admin/deals` | staff `admin`, CSRF | `{"productId", "title", "startsAt", "endsAt", "percentOff"?, "prices"?: {"EUR": 1499}, "quantity", "perUserLimit", "couponsAllowed"}` | `201` deal (from PostgreSQL) | `400 validation_error`, `404 product_not_found`, `409 deal_overlaps` (`details.dealId`), `422 deal_price_not_lower` (an explicit price at or above the normal price in that currency) |
| PATCH | `/api/admin/deals/:id` | staff `admin`, CSRF | before start: any field; after start: `endsAt` (only later, within 14 days), `quantity` (only up), `title` | `200` deal | `409 deal_started` (field not changeable now), `409 deal_ended`, `409 deal_overlaps` |
| POST | `/api/admin/deals/:id/cancel` | staff `admin`, CSRF | | `200` deal (`status: cancelled`); pending orders keep their reservation and price | `409 deal_ended` |
| GET | `/api/admin/deals` | staff `admin` or `support` | `?state=`, `?cursor=` | `200 {"items": [deal with claimed, sold, revenue]}` from PostgreSQL | |

Deal summary:

```json
{
  "id": "deal:0192d4ea-...", "productId": "product:0192d4e6-...", "title": "...",
  "state": "live", "startsAt": "2027-06-01T10:00:00Z", "endsAt": "2027-06-01T12:00:00Z",
  "price": {"amount": 139930, "currency": "INR"}, "listPrice": {"amount": 199900, "currency": "INR"},
  "percentOff": 30, "quantity": 20, "remaining": 7, "perUserLimit": 2
}
```

`percentOff` in the summary is the effective discount `(list - price) * 100 // list` so an explicit price shows a correct badge. A deal with no price in the viewer's currency is left out of lists and is `null` on the product.

Checkout (feature 10) gains two errors on `POST /api/checkout/start`: `409 deal_sold_out` and `409 deal_limit_reached` (`details.productId`, `details.dealId`, `details.allowed`). The shopper is not silently charged the normal price: the next cart read shows the normal price and the shopper starts checkout again.

Caching: `GET /api/deals` is cached for 10 s in `valkey-cache` (`cache:v1:deals:<sha256(query + currency + locale + country)>`) **without** `remaining`; `remaining` is overlaid after the cache read with one `MGET` on `valkey-state`, so the sold-out bar is live while the list costs one cache read.

## 5. Flows

### 5.1 Checkout start with a deal line

Feature 10 section 5.1, with the deal steps inserted after repricing and before the stock gate:

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as api
  participant V as valkey-state
  participant P as PostgreSQL
  B->>A: POST /api/checkout/start
  A->>V: idempotency key, checkout lock, cart, product read models (feature 10)
  A->>V: ZREVRANGEBYSCORE deals:product:p now -inf LIMIT 0 1, JSON.GET deal:d
  A->>A: is_live(deal), deal_price(normal, currency), q <= perUserLimit
  A->>V: INCREX deal_user:d:u BYINT q EX ttl ENX UBOUND limit
  alt change is 0
    A-->>B: 409 deal_limit_reached
  end
  A->>V: INCREX deal_left:d BYINT -q LBOUND 0
  alt reply [0, 0] and key missing
    A->>P: SELECT quantity - claimed FROM deals
    A->>V: SET deal_left:d value NX EX ttl, retry INCREX once
  end
  alt change is 0
    A->>V: INCREX deal_user:d:u BYINT -q LBOUND 0
    A-->>B: 409 deal_sold_out
  end
  A->>V: INCREX stock:p BYINT -q LBOUND 0 (feature 10)
  A->>P: BEGIN, INSERT orders, order_items with deal_id and list_unit_price_amount
  A->>P: UPDATE deals SET claimed = claimed + q WHERE live and claimed + q <= quantity
  A->>P: upsert deal_user_claims WHERE quantity + q <= limit
  A->>P: UPDATE inventory reserved, INSERT inventory_reservations, outbox order.created, COMMIT
  alt PostgreSQL refused a deal row
    A->>P: ROLLBACK
    A->>V: compensate stock, deal_release.lua deal_left:d +q, deal_user -q
    A-->>B: 409 deal_sold_out or deal_limit_reached
  end
  A-->>B: 201 pending order at the deal price
```

Gates are taken per user first (cheap, local to one buyer), then the deal, then stock, and compensated in reverse on any failure, in the same `finally` as feature 10's stock compensation.

### 5.2 Release

Feature 10's cancel, expiry sweep and failed-payment paths already return stock only from the session that wins the `UPDATE orders ... RETURNING`. That same session, in the same transaction, returns the deal units in PostgreSQL; after `COMMIT` it runs `deal_release.lua` on `deal_left:<d>` and `INCREX deal_user:<d>:<u> BYINT -q LBOUND 0`. A released unit can then be bought by the next shopper while the deal is live; if the deal has ended, the release only changes PostgreSQL.

### 5.3 Projection and `deal-tick`

```mermaid
flowchart LR
  W[admin write: deals + outbox deal.*] --> R[relay: events:deal]
  R --> PJ[projector]
  PJ --> J[deal:uuid JSON]
  PJ --> Z1[deals:by_end]
  PJ --> Z2[deals:product:productId]
  PJ --> S[SET deal_left:uuid NX EX]
  T[deal-tick CronJob, every minute] --> C{ended more than 1 h ago?}
  C -- yes --> D[ZREM deals:by_end and deals:product:p]
  T --> REC[deal reconciler: two-run drift check, SET deal_left IFEQ]
```

`deal-tick` (lock `lock:job:deal-tick`) also reconciles `deal_left` with `quantity - claimed` using feature 10's two-run rule: a difference is fixed only when `deals.version` and the Valkey value were the same one run earlier, with `SET deal_left:<d> <expected> IFEQ <observed>`. It keeps its notes in the hash `deal_reconcile` (field = deal UUID, field TTL 15 min), like `stock_reconcile`.

## 6. Consistency, concurrency and failure modes

| Situation | Behaviour |
|-----------|-----------|
| 200 buyers race for 20 units | The `deal_left` gate admits 20; 180 get `409 deal_sold_out` from Valkey without touching PostgreSQL. The conditional `UPDATE` is the backstop if the gate was wrong |
| One buyer opens 5 tabs | `lock:checkout:<userId>` (feature 10) serialises them; the per-user gate and the upsert's row lock cap the units even after the lock's 30 s |
| Process dies after the gates, before `COMMIT` | Valkey shows fewer units than PostgreSQL (safe, turns buyers away); `deal-tick` fixes `deal_left` within two runs |
| `deal_left` lost (restore from an older AOF) | Missing key looks sold out; the first checkout seeds it from PostgreSQL |
| Deal ends while an order is pending | The order keeps the deal price; confirm within `expiresAt` succeeds; expiry releases the units (no effect on sales after the end) |
| Deal cancelled while orders are pending | Same as above; new checkouts stop because `status = 'cancelled'` |
| Staff lowers `quantity` below `claimed` | Refused (`quantity` can only go up after the start); before the start, `claimed` is 0 |
| Clock skew between API pods | PostgreSQL's `now()` in the claim `UPDATE` decides; a pod a second ahead can only get a rejected claim, compensated |
| Normal price falls below the deal price | `deal_price` takes `min(explicit, normal)`; percentage deals follow the normal price |
| `valkey-cache` down | Lists are built from `valkey-state` each time, a little slower |

## 7. Security

- Deal writes need a staff session with role `admin` (feature 18; with `LDAP_ENABLED=false`, `users.role = 'admin'`). `support` can read the admin list.
- The client never sends a price or a deal ID to checkout: the server finds the deal from the product.
- Bots: buying needs a signed-in account, each account is capped, and `POST /api/checkout/start` already has a rate-limit rule (feature 12). A per-deal rule (`/api/checkout/start/` stays the path; the subject is the user) is enough; IP-based caps would punish shared networks.
- `title` is plain text (rendered as text by React, never as HTML).

## 8. Observability

- Metrics: `deal_gate_total{gate="user|units|stock",result="admitted|rejected|seeded"}`, `deal_claims_total{result="committed|refused_by_pg"}` (non-zero `refused_by_pg` means the gate drifted), `deal_reconcile_fixes_total`, `deal_units_remaining{deal}` gauge for live deals (at most 200 series).
- Logs: `deal_created`, `deal_cancelled` (staff uid, deal ID), `deal_sold_out` once per deal.
- Spans: `deals.gate`, `deals.claim`, `deals.release`.
- Analytics (feature 08) can group revenue by `order_items.deal_id`.

## 9. Test plan (TDD)

1. Unit `test_deal_price_explicit_currency_and_percent` (the asserts in 3.3), `test_is_live_half_open_window`, `test_effective_percent_off`.
2. Integration (PG) `test_overlapping_deal_is_rejected`, `test_back_to_back_deals_are_allowed`, `test_claim_beyond_quantity_returns_no_row`, `test_per_user_upsert_caps_quantity`.
3. Integration (projector) `test_deal_projection_writes_json_and_sets`, `test_cancel_removes_from_sets`, `test_seed_does_not_overwrite_live_gate`.
4. Contract `GET /api/deals` live/upcoming/all, `remaining` from Valkey after a cached read, `serverTime` present, currency without a price omitted.
5. Contract (cart) `test_cart_line_shows_deal_price_and_max_quantity`, `test_coupon_skips_deal_lines_unless_allowed`, `test_price_lock_keeps_normal_price_during_deal`.
6. Integration (checkout) `test_deal_price_not_given_before_start_or_after_end`, `test_checkout_takes_deal_and_stock_units`, `test_deal_sold_out_is_409_and_compensates_stock`, `test_missing_gate_is_seeded_once`.
7. Concurrency `test_200_buyers_race_for_20_deal_units`: 200 users, one thread each, one unit; exactly 20 pending orders at the deal price, `deals.claimed = 20`, `deal_left = 0`, stock down by 20, 180 `409 deal_sold_out`, no `refused_by_pg`.
8. Concurrency `test_buyer_cannot_exceed_per_user_limit_in_parallel`: one user, limit 2, 10 parallel starts with different idempotency keys after the checkout lock expires (lock TTL patched to 100 ms): at most 2 units claimed.
9. Integration (release) `test_cancel_returns_deal_units`, `test_expired_order_returns_deal_units`, `test_pending_order_keeps_deal_price_after_deal_ends`, `test_release_after_end_does_not_recreate_gate`.
10. Integration `test_deal_tick_fixes_drift_on_second_run`, `test_deal_tick_removes_ended_deals`.
11. Contract (admin) `test_staff_creates_deal`, `test_patch_after_start_only_extends`, `test_cancel_keeps_pending_orders`.
12. Frontend `Countdown.test.js` (server time offset), `FlashSalesOne.test.jsx` (renders deals from the adapter, hides ended), `deals.contract.test.js` (mock and API adapters), `DealsAdmin.test.jsx`.

## 10. Issue breakdown

1. [`24-flash-sales/01`](../../issues/24-flash-sales/01-deal-schema-and-projection.md) Deal tables, write service and projection
2. [`24-flash-sales/02`](../../issues/24-flash-sales/02-deals-read-api.md) Deals read API and the product overlay
3. [`24-flash-sales/03`](../../issues/24-flash-sales/03-cart-deal-pricing.md) Deal prices in the cart
4. [`24-flash-sales/04`](../../issues/24-flash-sales/04-checkout-deal-gates.md) Checkout gates, claims and release
5. [`24-flash-sales/05`](../../issues/24-flash-sales/05-deal-tick-and-reconcile.md) `deal-tick` CronJob and reconciler
6. [`24-flash-sales/06`](../../issues/24-flash-sales/06-staff-deal-admin.md) Staff deal admin API and screen
7. [`24-flash-sales/07`](../../issues/24-flash-sales/07-storefront-deals.md) Storefront deal sections on the API

## 11. Open questions

1. Push `remaining` over SSE (`deal:remaining:<d>` Pub/Sub) instead of polling every 10 s? Polling with the cache overlay is enough for the demo.
2. Should a sold-out deal offer "buy at the normal price" in one click? v1 shows the normal price on the next cart read.
3. Vendor-funded deals (feature 28): who pays the discount is an accounting question the schema does not record yet.
