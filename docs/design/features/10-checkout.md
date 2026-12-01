# 10. Checkout with inventory tracking

> HACKATHON.md: Challenge 10. Depends on: 00-platform, 01-auth (sessions, CSRF), 02-catalog (product read models), 03-cart (cart hash, coupon rules and the `coupon_uses:<CODE>` gate).

## 1. Goal and scope

A signed-in shopper turns the cart into an order. Checkout holds the stock for 10 minutes, takes a payment through a mock provider, and confirms the order exactly once. Stock never goes negative and is never sold twice, even under concurrent checkouts, double clicks, retries, late payment webhooks or a Valkey restart.

The rule that makes this safe: **PostgreSQL decides.** The order state, the reservation and the inventory numbers live in PostgreSQL and change only through conditional statements whose `WHERE` clause is the business rule. Valkey's `stock:<productId>` counter is a fast admission gate that turns away most losing requests before they reach PostgreSQL. If the gate is wrong (lost writes after a restart, a crash between two steps), PostgreSQL still refuses the oversell and the reconciler repairs the gate.

In scope: start, payment, confirm, cancel, automatic expiry, order history and details, the order summary read model, the stock reconciler, a mock payment provider with a signed webhook.

Out of scope: real payment providers, partial shipments, returns and refunds of confirmed orders, multi-warehouse allocation (each product has one `inventory` row, `schema.sql`), admin stock editing screens (the `inventory.adjusted` event they would emit is handled here).

### Changes from HACKATHON.md

| HACKATHON.md | This design | Why |
|--------------|-------------|-----|
| `SET order_status:{orderId} pending` and `EXEC IFEQ order_status:{orderId} ...` | `orders.status` in PostgreSQL, changed by `UPDATE ... WHERE status = 'pending' ... RETURNING` | The cancel example's transaction touches keys of two entities (`order_status:` and `stock:`), which breaks in cluster mode (conventions section 7, item 5). It also cannot be used on a shared GLIDE client (`MULTI` through `custom_command`, conventions section 9) |
| `HSETEX reservation:{orderId} EX 600 FIELDS 1 {productId} 2` | `inventory_reservations` rows plus `orders.expires_at`; the deadline is also a member of `checkout:expiry` | A hash field that expires returns no stock: nothing runs when it disappears, so the units are lost until someone notices. The worker needs the list of lines after the deadline, which is exactly when the field is gone |
| `SET idempotency:{key} {orderId} NX EX 86400` | `idem:<userId>:<key>` holding a request fingerprint, plus `UNIQUE (user_id, idempotency_key)` | The key is global, so two users who pick the same key collide and one sees the other's order. It stores no fingerprint, so the same key with a different cart silently returns the wrong order. It is lost after 24 h or on a Valkey restart, so it can't be the guarantee |
| `JSON.SET {orderId} $ '{...order JSON...}'` as the order record | PostgreSQL `orders` + `order_items`; `order:<uuid>` is a projected summary without address or payment data | PostgreSQL owns every fact the business can't lose (conventions section 3) |
| `ZADD user_orders:{userId} {timestamp} {orderId}` | `orders_user_created_idx (user_id, id DESC)` | UUIDv7 order IDs sort by time; the index gives full history with keyset pagination |
| `"tax": 15300` added on top (`total = subtotal - discount + tax`) | `taxIncluded = (total * 18 + 59) // 118`, already inside `total` | GST is included in prices (frontend, ADR 0013, conventions section 5) |
| "Prevent overselling using Valkey transactions" | Valkey gate + PostgreSQL guarantee | With AOF `everysec` a restart can lose the last second of `INCREX` decrements and make the counter too high. A Valkey-only design would then oversell |
| Start "creates pending order"; acceptance "order is only created after successful payment confirmation" | A `pending` row is a reservation record. It becomes an order (history, analytics, notifications, delivery) only when it is `confirmed` | Both statements hold: history and analytics ignore `pending` and unpaid `cancelled` rows by default |

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Reserve inventory atomically when checkout starts | Valkey gate `INCREX stock:<p> BYINT -q LBOUND 0` per line, then `UPDATE inventory SET reserved = reserved + q WHERE ... on_hand - reserved >= q` in the start transaction (section 5.1) | `test_start_reserves_in_valkey_and_postgres` |
| Release if checkout is abandoned (TTL-based) | `orders.expires_at = now() + 10 min`; `checkout:expiry` sorted set and the `checkout-sweep` CronJob with a PostgreSQL fallback (section 5.4) | `test_abandoned_reservation_is_released_after_deadline` |
| Atomic decrement, inventory never negative | `INCREX ... LBOUND 0` (gate) and the conditional `UPDATE` with `CHECK (reserved <= on_hand)` (guarantee) | `test_50_checkouts_race_for_10_units`, `test_postgres_stops_oversell_when_gate_drifts` |
| Order created on successful payment, inventory updated permanently | Confirm transaction: `status = 'confirmed'` only from `pending` and before `expires_at`; `on_hand -= q`, `reserved -= q` (section 5.3) | `test_confirm_moves_reserved_to_sold` |
| Idempotency against double clicks and retries | `Idempotency-Key` header, `idem:<userId>:<key>` fingerprint, `UNIQUE (user_id, idempotency_key)`, per-user lock `lock:checkout:<userId>` | `test_double_submit_creates_one_order`, `test_same_key_different_body_is_422`, `test_replay_after_valkey_loss_returns_original_order` |
| Duplicate payment submissions are safely rejected | One open payment per order (row lock on the order), `payments_one_capture` partial unique index, confirm only from `pending` | `test_second_payment_while_one_pending_is_409`, `test_two_confirms_capture_once` |
| Late payment for an expired or cancelled order | The confirm `UPDATE` returns no row, so the payment is refunded (mock) and the shopper is notified (section 5.5) | `test_late_payment_after_expiry_is_refunded` |
| Full order history per user | `GET /api/orders` from PostgreSQL, keyset pagination on `orders_user_created_idx` | `test_order_history_paginates_newest_first` |
| `POST /api/checkout/start` | Section 4 | contract test |
| `POST /api/checkout/payment` | Section 4 | contract test |
| `POST /api/checkout/confirm` | Section 4 | contract test |
| `POST /api/checkout/cancel` | Section 4 | contract test |
| `GET /api/orders` | Section 4 | contract test |
| `GET /api/orders/:id` | Section 4, owner or admin only | `test_other_users_order_is_404` |
| Order JSON contract (HACKATHON "Orders") | Section 4, with `taxIncluded` instead of `tax` | `test_order_contract` |
| Non-serviceable addresses rejected before an order exists (Challenge 11) | Start calls feature 11's `serviceability(lat, lng)` for the chosen address | `test_checkout_rejects_unserviceable_address` |
| Per-user checkout lock released only by its owner | `SET lock:checkout:<userId> <requestId> NX EX 30`, `DELEX ... IFEQ <requestId>` | `test_lock_is_released_only_by_owner` |

## 3. Data model

### PostgreSQL

From [`schema.sql`](../schema.sql), unchanged (`orders.request_hash` and `outbox.traceparent` come from the base migration):

```sql
CREATE TABLE inventory (
  product_id    uuid PRIMARY KEY REFERENCES products (id),
  warehouse_id  uuid NOT NULL REFERENCES warehouses (id),
  on_hand       integer NOT NULL CHECK (on_hand >= 0),
  reserved      integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  ...
  version       bigint NOT NULL DEFAULT 1,
  CHECK (reserved <= on_hand)
);

CREATE TABLE orders (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id               uuid NOT NULL REFERENCES users (id),
  status                text NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'confirmed', 'cancelled', 'shipped', 'delivered')),
  subtotal_amount       bigint NOT NULL CHECK (subtotal_amount >= 0),
  discount_amount       bigint NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  shipping_amount       bigint NOT NULL DEFAULT 0 CHECK (shipping_amount >= 0),
  tax_included_amount   bigint NOT NULL DEFAULT 0 CHECK (tax_included_amount >= 0),
  total_amount          bigint NOT NULL CHECK (total_amount >= 0),
  coupon_id             uuid REFERENCES coupons (id),
  shipping_address      jsonb NOT NULL CHECK (jsonb_typeof(shipping_address) = 'object'),  -- snapshot
  idempotency_key       text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash          char(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),  -- request fingerprint
  expires_at            timestamptz NOT NULL,           -- reservation deadline while pending
  cancel_reason         text CHECK (cancel_reason IN ('expired', 'user', 'payment_failed')),
  confirmed_at          timestamptz,
  ...
  UNIQUE (user_id, idempotency_key),
  CHECK (discount_amount <= subtotal_amount),
  CHECK (total_amount = subtotal_amount - discount_amount + shipping_amount),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))
);
CREATE INDEX orders_user_created_idx ON orders (user_id, id DESC);
CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE status = 'pending';

CREATE TABLE order_items (... quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10), unit_price_amount bigint ...,
  PRIMARY KEY (order_id, line_no), UNIQUE (order_id, product_id));
CREATE TABLE inventory_reservations (order_id uuid, product_id uuid, quantity integer CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id));      -- what a pending order holds; deleted on confirm or cancel
CREATE TABLE coupon_redemptions (coupon_id uuid, user_id uuid, order_id uuid NOT NULL UNIQUE, ...,
  PRIMARY KEY (coupon_id, user_id));        -- a user redeems a coupon once
CREATE TABLE payments (id uuid ..., order_id uuid NOT NULL, provider text NOT NULL, provider_ref text NOT NULL,
  method text CHECK (method IN ('upi', 'card', 'netbanking', 'cod')),
  status text CHECK (status IN ('pending', 'captured', 'failed', 'refunded')), amount bigint, ...,
  UNIQUE (provider, provider_ref));
CREATE UNIQUE INDEX payments_one_capture ON payments (order_id) WHERE status = 'captured';
```

Order state machine (PostgreSQL `orders.status`):

```mermaid
stateDiagram-v2
  [*] --> pending: start (reservation held, expires_at = now + 10 min)
  pending --> confirmed: confirm, payment captured, before expires_at
  pending --> cancelled: user cancel (cancel_reason user)
  pending --> cancelled: sweep after expires_at (cancel_reason expired)
  pending --> cancelled: coupon limit reached at confirm, payment refunded (cancel_reason payment_failed)
  confirmed --> shipped: delivery picked up (feature 11)
  shipped --> delivered: delivery delivered (feature 11)
  cancelled --> [*]
  delivered --> [*]
```

A `failed` delivery (feature 11) does not move the order: in v1 it stays `shipped` (or `confirmed` if the agent never picked it up) and an admin alert is raised; an admin resolves it by hand.

Every arrow is one `UPDATE orders ... WHERE id = :o AND status = '<from>' ... RETURNING`. The row lock serialises competitors; the loser gets no row and does nothing else. In the race test below, confirm and user cancel ran against each of 10 orders at the same moment: 5 confirmed, 5 cancelled, never both.

**Verified statements** (PostgreSQL 18.7, database loaded from `schema.sql`, 50-thread harness in Python with psycopg 3.3.9 and GLIDE 2.6.0):

Start transaction (one per checkout, lines in `product_id` order so two checkouts lock inventory rows in the same order and can't deadlock):

```sql
INSERT INTO shop.orders (user_id, subtotal_amount, discount_amount, shipping_amount,
    tax_included_amount, total_amount, coupon_id, shipping_address, idempotency_key,
    request_hash, expires_at)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now() + interval '10 minutes')
ON CONFLICT (user_id, idempotency_key) DO NOTHING
RETURNING id, version, expires_at;

INSERT INTO shop.order_items (order_id, line_no, product_id, vendor_id, sku, name,
    quantity, unit_price_amount) VALUES (%s, %s, %s, %s, %s, %s, %s, %s);

UPDATE shop.inventory SET reserved = reserved + %(q)s
WHERE product_id = %(p)s AND on_hand - reserved >= %(q)s
RETURNING on_hand - reserved AS available;          -- no row: out of stock, roll back

INSERT INTO shop.inventory_reservations (order_id, product_id, quantity) VALUES (%s, %s, %s);

INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload, traceparent)
VALUES ('order', %s, 'order.created', %s, %s, %s);  -- traceparent of the request span (feature 09)
```

Result with the gate deliberately set to 1000 while PostgreSQL held 10 units: 50 threads, 10 orders, 40 `out_of_stock`, `on_hand = 10, reserved = 10`. PostgreSQL alone stops the oversell.

Coupon checks at start, inside the same transaction (the per-user lock keeps one checkout per user at a time):

```sql
SELECT EXISTS (SELECT 1 FROM shop.coupon_redemptions WHERE coupon_id = %(c)s AND user_id = %(u)s)
    OR EXISTS (SELECT 1 FROM shop.orders WHERE user_id = %(u)s AND coupon_id = %(c)s AND status = 'pending')
    AS already_used;
```

Confirm transaction:

```sql
UPDATE shop.orders SET status = 'confirmed', confirmed_at = now()
WHERE id = %s AND status = 'pending' AND expires_at > now()
RETURNING version, user_id, coupon_id, total_amount;   -- no row: not the winner, refund (section 5.5)

UPDATE shop.payments SET status = 'captured'
WHERE id = %s AND order_id = %s AND status = 'pending' AND amount = %s
RETURNING id;                                         -- no row: ROLLBACK, 402 payment_not_captured

DELETE FROM shop.inventory_reservations WHERE order_id = %s RETURNING product_id, quantity;

UPDATE shop.inventory SET on_hand = on_hand - %(q)s, reserved = reserved - %(q)s
WHERE product_id = %(p)s;                             -- one per line, product_id order

INSERT INTO shop.coupon_redemptions (coupon_id, user_id, order_id) VALUES (%s, %s, %s);

UPDATE shop.coupons SET used_count = used_count + 1
WHERE id = %s AND (usage_limit IS NULL OR used_count < usage_limit)
RETURNING used_count;                                 -- no row: limit reached, roll back (section 6)

INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload, traceparent)
VALUES ('order', %s, 'order.confirmed', %s, %s, %s);
```

The payment `UPDATE` must return a row. A payment that is `failed`, `refunded`, already `captured`, belongs to another order or has a different amount returns none; the whole transaction, including the order `UPDATE` above it, is rolled back and the caller gets `402 payment_not_captured` (verified: a foreign payment ID and a `failed` payment both returned no row, and after `ROLLBACK` the order was still `pending`).

The `order.confirmed` payload is built inside the same transaction, after the order update, with the statement owned by this feature and consumed by features 04, 08 and 13 (verified on PostgreSQL 18; bare UUIDs, no domain prefix):

```sql
SELECT jsonb_build_object(
         'userId', o.user_id,
         'confirmedAt', to_char(o.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
         'confirmedAtTs', extract(epoch FROM o.confirmed_at)::bigint,
         'items', jsonb_agg(jsonb_build_object(
                    'lineNo', oi.line_no,
                    'productId', oi.product_id,
                    'vendorId', oi.vendor_id,
                    'categoryId', p.category_id,
                    'quantity', oi.quantity,
                    'unitPriceAmount', oi.unit_price_amount) ORDER BY oi.line_no)) AS payload
FROM shop.orders o
JOIN shop.order_items oi ON oi.order_id = o.id
JOIN shop.products p ON p.id = oi.product_id
WHERE o.id = %(order_id)s
GROUP BY o.id;
-- {"items": [{"lineNo": 1, "quantity": 1, "vendorId": "0192d4e7-...", "productId": "0192d4e6-...",
--   "categoryId": "0192d4e2-...", "unitPriceAmount": 899}], "userId": "0192d4e0-...",
--   "confirmedAt": "2026-11-30T23:03:12Z", "confirmedAtTs": 1796079792}
```

The payload has exactly these four fields. Consumers that need the order total (feature 08) read `total_amount` by primary key.

`RETURNING version` returns the value set by the `touch_row` trigger (verified: 1 after insert, 2 after confirm). A second capture for the same order fails with `duplicate key value violates unique constraint "payments_one_capture"`; a second redemption of the same coupon by the same user fails on `coupon_redemptions_pkey`; with `used_count = usage_limit` the coupon `UPDATE` returns no row.

Cancel and expiry (same statements, different `cancel_reason` and condition):

```sql
UPDATE shop.orders SET status = 'cancelled', cancel_reason = %s      -- 'user' or 'expired'
WHERE id = %s AND status = 'pending'
  [AND user_id = %s]                 -- user cancel
  [AND expires_at <= now()]          -- sweep
RETURNING version, coupon_id;        -- no row: someone else already moved the order on

DELETE FROM shop.inventory_reservations WHERE order_id = %s RETURNING product_id, quantity;
UPDATE shop.inventory SET reserved = reserved - %s WHERE product_id = %s;   -- per line, product_id order
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload)
VALUES ('order', %s, 'order.cancelled', %s, %s);
```

The `[...]` parts are alternatives the repository function appends; they are not SQL syntax.

Fallback sweep (uses `orders_pending_expiry_idx`, verified with `EXPLAIN`: `Index Scan using orders_pending_expiry_idx`):

```sql
SELECT id FROM shop.orders
WHERE status = 'pending' AND expires_at <= now() - interval '1 minute'
ORDER BY expires_at LIMIT 100;
```

Order history (verified `Index Scan using orders_user_created_idx`, status as a filter):

```sql
SELECT id, status, total_amount, created_at FROM shop.orders
WHERE user_id = %(u)s AND status IN ('confirmed', 'shipped', 'delivered') AND id < %(cursor)s
ORDER BY id DESC LIMIT %(limit_plus_one)s;
```

Payment attempt (serialised per order by the row lock):

```sql
SELECT id, status, total_amount, expires_at FROM shop.orders WHERE id = %s AND user_id = %s FOR UPDATE;
SELECT id, status FROM shop.payments WHERE order_id = %s AND status IN ('pending', 'captured');
INSERT INTO shop.payments (order_id, provider, provider_ref, method, status, amount)
VALUES (%s, 'mock', %s, %s, 'pending', %s) RETURNING id;
```

Late payment refund:

```sql
UPDATE shop.payments SET status = 'refunded' WHERE id = %s AND status = 'pending' RETURNING id;
```

Stock reconciler read: `SELECT product_id, on_hand - reserved, version FROM shop.inventory ORDER BY product_id;`

`orders.request_hash` stores the request fingerprint, so a replay after the 24 h Valkey key has gone can still tell "same request" from "same key, different request". The API domain `payment` (`payment:<uuid>`, conventions section 4) and the `stock_reconcile` registry row (conventions section 6) are in the shared documents.

### Valkey

All keys on `valkey-state`. Verified with `valkey-cli` against `valkey/valkey-bundle:9.2-alpine` (Valkey 9.2.0). `INCREX` replies `[value, applied]`, where `applied` is the change actually made (`-3`, `3`) and `0` means a bound blocked it.

| Key | Command | Reply (verified) |
|-----|---------|------------------|
| `stock:<productId>` | `SET stock:<p> 10 NX` (seed from PostgreSQL `on_hand - reserved` when missing) | `OK`; nil if it exists |
| | `INCREX stock:<p> BYINT -3 LBOUND 0` on 10 | `[7, -3]` |
| | `INCREX stock:<p> BYINT -8 LBOUND 0` on 7 | `[7, 0]`: rejected, value unchanged |
| | `INCREX stock:<p> BYINT 3` (compensation or release) | `[10, 3]` |
| | `INCREX stock:<missing> BYINT -1 LBOUND 0` | `[0, 0]` and the key is **not** created: a missing gate looks like "sold out", so the service seeds it with `SET ... NX` and retries once |
| | `SET stock:<p> 7 IFEQ 10` (reconciler) | `OK`; nil when the value is no longer 10 |
| `idem:<userId>:<key>` | `SET idem:<u>:<k> <sha256> NX EX 86400` | `OK` first time, nil on a repeat; then `GET` to compare fingerprints |
| `lock:checkout:<userId>` | `SET lock:checkout:<u> <requestId> NX EX 30`, `requestId = uuid.uuid4().hex` (never the trace ID, which a caller can influence) | `OK`, or nil while another checkout of this user runs |
| | `DELEX lock:checkout:<u> IFEQ <requestId>` | `1` by the owner, `0` for anyone else |
| `checkout:expiry` | `ZADD checkout:expiry <expiresAtMs> <orderUuid>` | `1` |
| | `ZRANGEBYSCORE checkout:expiry -inf <nowMs> LIMIT 0 100` | due order IDs |
| | `ZREM checkout:expiry <orderUuid>` | `1`, or `0` if already removed |
| `coupon_uses:<CODE>` (owned by 03; seeded by 03's coupon projector with `SET coupon_uses:<CODE> <used_count + pending reservations> NX`). If the key is missing at checkout, call 03's `features/cart/coupons.py: seed_uses(coupon_id)` first: `INCREX` on a missing key would start at 1 and admit too many uses | `INCREX coupon_uses:<CODE> BYINT 1 UBOUND <usage_limit>` | with limit 2: `[1, 1]`, `[2, 1]`, then `[2, 0]` (rejected) |
| | `INCREX coupon_uses:<CODE> BYINT -1 LBOUND 0` (release) | `[1, -1]`, `[0, -1]`, then `[0, 0]`: never negative |
| `stock_reconcile` | `HSETEX stock_reconcile EX 900 FIELDS 1 <p> <version>:<value>`, `HGET`, `HDEL` | |
| `order:<uuid>` | Written by the projector with `project_json.lua` (00-platform) | |
| `product:<uuid>` (read) | `JSON.GET product:<uuid> $.price.amount $.status $.sku $.name $.vendorId $.categoryId` | |
| `cart:<userId>` (read, owned by 03) | `HGETALL cart:<u>`; after confirm `HDEL cart:<u> <productId> ... coupon` | |

`order:<uuid>` read model (also indexed by `idx:orders`, feature 08). No address, no payment data:

```json
{
  "id": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "userId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "status": "confirmed",
  "items": [{"productId": "product:...", "vendorId": "vendor:...", "categoryId": "category:...", "quantity": 1, "price": 1999}],
  "subtotal": 1999, "discount": 199, "shipping": 0, "total": 1800, "taxIncluded": 275,
  "couponCode": "VALKEY10",
  "createdAt": "2025-05-22T09:15:00Z", "createdAtTs": 1747905300,
  "confirmedAtTs": 1747905420,
  "version": 2
}
```

`confirmedAtTs` is absent while the order is pending or if it was cancelled before payment.

Cluster note: no command here touches two keys, so no hash tags are needed. The `idem:` and `lock:` keys share no slot requirement.

### Request fingerprint

`request_hash = sha256(canonical JSON)` of the inputs that define the order: sorted `[productId, quantity]` pairs from the cart, `addressId`, `couponCode` (upper-case or null). Prices are not part of it: a retry a minute later with a price change must still return the original order, not a new one.

## 4. API

All routes need a session (01-auth); unsafe methods need `X-CSRF-Token`. IDs are `domain:uuidv7`; amounts are whole rupees.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/checkout/start` | session, CSRF | Header `Idempotency-Key: <8..128 chars [A-Za-z0-9_-]>`; body `{"addressId": "addr:...", "couponCode": "VALKEY10" \| null}`. The cart is read from `cart:<userId>` | `201` order (status `pending`) with `expiresAt`; `200` with the same order on a replay | `400 invalid_idempotency_key`, `400 cart_empty`, `400 invalid_id`, `404 address_not_found`, `422 address_not_serviceable` (feature 11 zones), `409 checkout_in_progress` (+ `Retry-After: 1`), `409 out_of_stock` (`details.productId`), `409 product_unavailable`, `422 idempotency_key_reused`, `422 coupon_invalid` (`details.reason`), `409 coupon_exhausted`, `409 coupon_already_used`, `503 dependency_unavailable` |
| POST | `/api/checkout/payment` | session, CSRF | `{"orderId": "order:...", "method": "upi" \| "card" \| "netbanking", "paymentToken": "<opaque, from the provider widget>"}` | `201 {"paymentId": "payment:...", "status": "succeeded", "transactionId": "mock_..."}` only when the payment succeeded | `404 order_not_found`, `409 order_not_pending`, `409 order_expired`, `409 payment_in_progress`, `402 payment_failed` (`details.paymentId`; the order stays `pending` and a new payment may be tried until `expiresAt`) |
| POST | `/api/checkout/confirm` | session, CSRF | `{"orderId": "order:...", "paymentId": "payment:..."}` | `200` order (status `confirmed`); `200` again on a repeat with the same payment | `404 order_not_found`, `402 payment_not_captured`, `409 order_expired` (payment refunded), `409 order_cancelled` (payment refunded) |
| POST | `/api/checkout/cancel` | session, CSRF | `{"orderId": "order:..."}` | `200` order (status `cancelled`, `cancelReason: "user"`) | `404 order_not_found`, `409 order_not_pending` |
| POST | `/api/checkout/webhooks/mock` | `X-Mock-Signature: <hex HMAC-SHA256 of the raw body with MOCK_WEBHOOK_SECRET>` | `{"transactionId": "mock_...", "status": "succeeded" \| "failed"}` | `204` | `401 invalid_signature`, `404 payment_not_found` |
| GET | `/api/orders` | session | `?cursor=&limit=1..100&status=all` (default: confirmed, shipped, delivered) | `200 {"items": [order summary], "nextCursor": "..." \| null}` | `400 invalid_cursor` |
| GET | `/api/orders/:id` | session (owner) or admin | | `200` order | `400 invalid_id`, `404 order_not_found` (also for another user's order) |

`POST /api/checkout/cod` is not offered; `cod` stays valid in the schema for a later feature.

Order response (HACKATHON "Orders" contract, read from PostgreSQL, not the read model, so it reflects the write that just happened):

```json
{
  "id": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "userId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "status": "confirmed",
  "items": [
    {"productId": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f", "sku": "ELEC-PHN-SAM-001",
     "name": "Galaxy Ultra Pro 256GB", "quantity": 1, "price": 1999,
     "vendorId": "vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f"}
  ],
  "subtotal": 1999,
  "discount": 199,
  "couponCode": "VALKEY10",
  "taxIncluded": 275,
  "shipping": 0,
  "total": 1800,
  "currency": "INR",
  "shippingAddress": {"street": "42 MG Road, Banjara Hills", "city": "Hyderabad", "state": "Telangana",
                      "postalCode": "500034", "country": "IN", "lat": 17.4156, "lng": 78.4347},
  "payment": {"method": "upi", "transactionId": "mock_01a22eb2ae3c", "status": "captured"},
  "delivery": null,
  "expiresAt": null,
  "cancelReason": null,
  "createdAt": "2025-05-22T09:15:00Z",
  "createdAtTs": 1747905300,
  "updatedAt": "2025-05-22T09:17:00Z"
}
```

Deviation from HACKATHON.md: `taxIncluded` replaces `tax`. HACKATHON's example adds tax on top (`89999 - 5000 + 15300 = 100299`); here `total = subtotal - discount + shipping` (the `orders` `CHECK`) and `taxIncluded = (total * 18 + 59) // 118` is the GST share already inside `total` (ADR 0013). `delivery` is filled by feature 11 once a delivery exists (`trackingId`, `status`, `estimatedAt`).

Money rules (conventions section 5, frontend `frontend/src/helper/shop.js`):

- `subtotal = sum(quantity * unitPrice)`; unit prices come from the server (feature 03's quote: its price lock when one is alive, otherwise `product:<uuid>` `$.price.amount`), never from the request.
- `discount` from feature 03's coupon rules; percentage discounts round down: `min(max_discount, eligible_subtotal * percent // 100)`.
- `shipping = 0 if subtotal - discount >= 999 else 49` (`FREE_DELIVERY_FROM = 999`, `DELIVERY_FEE = 49`); an empty cart never reaches checkout.
- `total = subtotal - discount + shipping`; `taxIncluded = (total * 18 + 59) // 118`.

Worked examples (verified with Python): subtotal 1999 with `VALKEY10` (10 %, max 1000) gives discount 199, shipping 0, total 1800, `taxIncluded` 275. Subtotal 899 gives shipping 49, total 948, `taxIncluded` 145. The frontend computes the displayed GST on the amount before shipping and rounds the discount with `Math.round`; the backend follows conventions section 5, so the two can differ by a rupee. See section 11.

## 5. Flows

### 5.1 Start

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as api
  participant V as valkey-state
  participant P as PostgreSQL
  B->>A: POST /api/checkout/start, Idempotency-Key k
  A->>A: validate key (8 to 128 chars), compute request fingerprint h
  A->>V: SET idem:user:k h NX EX 86400
  alt key existed with a different fingerprint
    A-->>B: 422 idempotency_key_reused
  end
  A->>V: SET lock:checkout:user requestId NX EX 30 (requestId is uuid4 hex)
  alt lock held
    A-->>B: 409 checkout_in_progress, Retry-After 1
  end
  A->>P: SELECT id, request_hash FROM orders WHERE user_id and idempotency_key
  alt order exists
    A-->>B: 200 original order (or 422 if the fingerprint differs)
  end
  A->>V: HGETALL cart:user, JSON.GET product read models, coupon read model
  A->>V: serviceability of the address (geohash probe, PHPREFIXES delivery_zones), 422 if none
  A->>A: reprice lines, apply coupon rules, shipping, taxIncluded
  A->>V: INCREX coupon_uses:CODE BYINT 1 UBOUND limit (if the coupon has a limit)
  loop every line in productId order
    A->>V: INCREX stock:productId BYINT -q LBOUND 0
    alt applied is 0
      A->>V: compensate lines already taken (INCREX +q) and the coupon gate (-1)
      A-->>B: 409 out_of_stock
    end
  end
  A->>P: BEGIN, INSERT orders ON CONFLICT DO NOTHING, order_items
  A->>P: per line UPDATE inventory SET reserved = reserved + q WHERE available >= q
  A->>P: INSERT inventory_reservations, INSERT outbox order.created, COMMIT
  alt PostgreSQL refused (no row, conflict, error)
    A->>V: compensate every gate decrement
    A-->>B: 409 out_of_stock, or the original order on a conflict
  end
  A->>V: ZADD checkout:expiry expiresAtMs orderId
  A->>V: DELEX lock:checkout:user IFEQ requestId
  A-->>B: 201 pending order with expiresAt
```

The lock is released in a `finally` block on every path. If the process dies while holding it, it expires after 30 s. A checkout that takes longer than 30 s loses the lock, which only weakens the double-click protection: the PostgreSQL unique key and conditional updates still hold.

The compensation is also in a `finally`: a flag records which gate decrements were applied and clears them only after the `COMMIT`. If the process crashes between the gate and the commit, Valkey shows less stock than PostgreSQL (safe: it can only turn buyers away), and the reconciler repairs it.

### 5.2 Payment

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as api
  participant P as PostgreSQL
  participant M as mock provider
  B->>A: POST /api/checkout/payment orderId, method, paymentToken
  A->>P: BEGIN, SELECT order FOR UPDATE (owner, pending, not expired)
  A->>P: SELECT open payment (pending or captured) for the order
  alt open payment exists
    A-->>B: 409 payment_in_progress
  end
  A->>P: INSERT payments (status pending, provider mock, provider_ref mock_id), COMMIT
  A->>M: charge(amount, method, token)
  M-->>A: succeeded or failed
  alt failed
    A->>P: UPDATE payments SET status failed WHERE id and status pending
    A-->>B: 402 payment_failed (order stays pending, retry allowed until expiresAt)
  end
  A-->>B: 201 paymentId, status succeeded
  M-->>A: later: POST /api/checkout/webhooks/mock (signed)
```

The mock provider is `shop.features.checkout.payments.MockProvider`. Tokens `tok_ok`, `tok_fail` and `tok_late` (webhook only, after a delay) let tests choose the outcome. The webhook body is signed with HMAC-SHA256 using `MOCK_WEBHOOK_SECRET` (from `.env` / a Kubernetes Secret) and checked with `hmac.compare_digest`. The mock never sees card numbers or UPI IDs: the browser sends an opaque token, as a real provider widget would.

### 5.3 Confirm

Called by `POST /api/checkout/confirm` (the browser, after a successful payment) and by the webhook. Both run the same function, so whichever comes first confirms and the other sees "already confirmed with this payment" and returns `200` with the order.

```mermaid
sequenceDiagram
  autonumber
  participant C as confirm caller (api or webhook)
  participant P as PostgreSQL
  participant V as valkey-state
  C->>C: provider says the payment succeeded
  C->>P: BEGIN
  C->>P: UPDATE orders SET status confirmed WHERE pending and expires_at in the future RETURNING
  alt no row
    C->>P: ROLLBACK
    C->>C: order already confirmed by this payment? return it
    C->>C: otherwise refund (section 5.5)
  end
  C->>P: UPDATE payments SET status captured WHERE pending, this order, same amount RETURNING id
  alt no payment row
    C->>P: ROLLBACK
    C-->>C: 402 payment_not_captured
  end
  C->>P: DELETE inventory_reservations RETURNING lines
  C->>P: per line UPDATE inventory SET on_hand - q, reserved - q
  C->>P: INSERT coupon_redemptions, UPDATE coupons SET used_count + 1 WHERE below limit
  C->>P: INSERT outbox order.confirmed, COMMIT
  C->>V: ZREM checkout:expiry orderId
  C->>V: HDEL cart:user purchased productIds and coupon (best effort)
```

Confirming does not touch `stock:<productId>`: the units left the gate at start and stay sold.

Consumer groups that read `order.confirmed` on `events:order` (00-platform section 3): `projector` (`order:<uuid>`), `trending` (feature 04), `recs` (feature 13), `graph` (feature 13), `delivery` (feature 11), all in the projector process; `analytics` (feature 08) and `notify` (00-platform notification consumer), in the jobs process. Every group is created by `flask streams init` in the pre-deploy Job.

### 5.4 Cancel and expiry

```mermaid
sequenceDiagram
  autonumber
  participant K as checkout-sweep CronJob (every minute)
  participant V as valkey-state
  participant P as PostgreSQL
  K->>V: SET lock:job:checkout-sweep pod NX PX 120000
  loop until fewer than 100 due
    K->>V: ZRANGEBYSCORE checkout:expiry -inf nowMs LIMIT 0 100
    loop each orderId
      K->>P: BEGIN, UPDATE orders SET cancelled, expired WHERE pending and expires_at passed RETURNING
      alt row returned (this run won)
        K->>P: DELETE inventory_reservations RETURNING lines, UPDATE inventory reserved - q
        K->>P: INSERT outbox order.cancelled, COMMIT
        K->>V: INCREX stock:productId BYINT q, per line
        K->>V: INCREX coupon_uses:CODE BYINT -1 LBOUND 0, if a coupon was used
      else no row (confirmed or cancelled already)
        K->>P: ROLLBACK
      end
      K->>V: ZREM checkout:expiry orderId
    end
  end
  K->>P: fallback, SELECT pending orders with expires_at older than 1 minute LIMIT 100
  K->>K: same release for each, in case the ZSET entry was lost
  K->>V: DELEX lock:job:checkout-sweep IFEQ pod
```

User cancel is the same release with `cancel_reason = 'user'`, the `user_id` condition and no deadline condition. Only the session that gets a row back from the `UPDATE` gives stock back to Valkey, so a cancel racing with the sweep, or two sweeps, can't return the same units twice. This replaces HACKATHON's cross-entity `EXEC IFEQ` (conventions section 7, item 5).

If the CronJob dies after `COMMIT` and before `INCREX`, Valkey shows fewer units than PostgreSQL until the reconciler fixes it: never an oversell.

### 5.5 Late or duplicate payment

| Situation | What happens |
|-----------|--------------|
| Webhook or confirm for an order that is still `pending` but past `expires_at` | Confirm `UPDATE` returns no row. Payment `pending → refunded` with `MockProvider.refund(provider_ref)`; outbox `order.payment_refunded` (aggregate `order`, version unchanged) so the notification consumer tells the shopper. `409 order_expired` to the browser. The sweep cancels the order on its next run |
| Payment for a `cancelled` order | Same, `409 order_cancelled` |
| A second successful payment for a `confirmed` order (should not happen: one open payment per order) | Refunded the same way; `payments_one_capture` would reject a second capture anyway |
| The same confirm twice (browser and webhook) | The second finds `status = 'confirmed'` and its own payment `captured`: `200` with the order, no side effects |

Refunds are idempotent because the `UPDATE ... WHERE status = 'pending'` runs before the provider call: the second attempt finds nothing to refund. If the provider call fails after the row changed, a `jobs:payments` retry job calls `refund` again (the mock is idempotent on `provider_ref`).

### 5.6 Stock reconciler and gate seeding

CronJob `stock-reconcile` every 5 minutes (`lock:job:stock-reconcile`). For each `inventory` row, `expected = on_hand - reserved`:

```mermaid
flowchart TD
  A[read inventory row: expected, version] --> B{stock key exists?}
  B -- no --> S[SET stock key expected NX]
  B -- yes --> C{Valkey value equals expected?}
  C -- yes --> OK[HDEL stock_reconcile field, done]
  C -- no --> D{previous run saw the same version and value?}
  D -- no --> M[HSETEX stock_reconcile field version:value, wait for next run]
  D -- yes --> F["SET stock key expected IFEQ value"]
  F --> R{OK?}
  R -- yes --> FIX[fixed, count stock_reconcile_fixes_total]
  R -- no --> RACE[value moved: live checkout, look again next run]
```

Why two runs: at any moment, checkouts in flight have taken units from the gate that PostgreSQL has not reserved yet, and releases have returned units to PostgreSQL that the gate has not got back yet. Those differences are real and short-lived (the checkout lock is 30 s). Every PostgreSQL reservation, confirm or release bumps `inventory.version` (`touch_row`), so "same version and same Valkey value five minutes apart" means nothing moved and the difference is drift. `SET ... IFEQ <value>` then makes sure no checkout touched the key between the read and the write.

Verified (Python harness, `reconcile.py`): gate set 7 too high, run 1 records it (`suspect`), run 2 fixes it to the PostgreSQL value; a gate 1 too low recorded on run 3 is not fixed on run 4 because the inventory version moved.

The reconciler also writes the `items_in_stock` gauge for feature 08: `HSETEX metrics:gauges EX 900 FIELDS 1 items_in_stock <sum of expected>`.

Stock changes outside checkout (restock, manual correction) are written to PostgreSQL with an `inventory.adjusted` outbox event carrying `{"delta": n}`. Consumer group `stock` on `events:inventory` (projector process; created by `flask streams init` like every group) applies `INCREX stock:<p> BYINT <delta> LBOUND 0` after `SET dedupe:stock:<outboxId> 1 NX EX 604800` (non-idempotent effect, 00-platform). A negative delta that the bound blocks is left to the reconciler. When the gate key is missing, the consumer seeds it with `SET ... NX` from PostgreSQL instead.

## 6. Consistency, concurrency and failure modes

| Failure or race | Effect | Handling |
|-----------------|--------|----------|
| 50 buyers race for the last 10 units | Exactly 10 pending orders | Verified: 10 `201`, 40 `out_of_stock`, PostgreSQL `on_hand 10, reserved 10`, gate `0` |
| Gate too high (lost decrements after a Valkey restart) | More requests reach PostgreSQL | The conditional `UPDATE` refuses; gate compensated; reconciler repairs. Verified with the gate at 1000 |
| Gate too low (crash before compensation or release) | Some buyers see `out_of_stock` early | Reconciler fixes within two runs (10 min) |
| Gate key missing | `INCREX` returns `[0, 0]` | Seed with `SET ... NX` from PostgreSQL, retry once |
| Double click, same key, concurrently | One order | Verified: 10 parallel requests produced 1 order; the others got `409 checkout_in_progress` and a retry returns the order |
| Same key, different cart | | `422 idempotency_key_reused` (verified) |
| Retry after the `idem:` key is gone | | PostgreSQL `UNIQUE (user_id, idempotency_key)` + `request_hash` returns the original order (verified) |
| Confirm and expiry at the deadline | One wins | Row lock; conditions `expires_at > now()` and `expires_at <= now()` exclude each other |
| Confirm and user cancel at the same time | One wins | Verified: 10 races, 5 confirmed and 5 cancelled, never both; `on_hand` and the gate both ended at 5 |
| Two confirms (browser + webhook) | One capture | Status condition; `payments_one_capture` |
| Coupon limit reached between start and confirm | Only possible if `coupon_uses:<CODE>` drifted (it counts pending + confirmed uses) | Confirm rolls back, refunds the payment and cancels the order with `cancel_reason = 'payment_failed'`, outbox `order.cancelled` with `{"reason": "coupon_exhausted"}`. See section 11 |
| Deadlock between checkouts with overlapping products | | Lines are always locked in `product_id` order. A `40P01` is retried once |
| PostgreSQL down | No checkout | `503 dependency_unavailable` before touching the gate (health check) or after compensating it |
| `valkey-state` down | No checkout | `503`; the rate limiter fails closed on `/api/checkout/*` (feature 12). Stock stays correct because nothing was reserved |
| Relay or projector lag | `order:<uuid>` and analytics a second behind | API responses read PostgreSQL |
| Lost `checkout:expiry` entry (AOF `everysec`) | Order would stay pending | Fallback sweep over `orders_pending_expiry_idx` |
| Clock skew | `expires_at` uses PostgreSQL `now()`; ZSET scores use the same value from `RETURNING expires_at` | Only PostgreSQL time decides |

## 7. Security

- Only the order owner can pay, confirm or cancel (`user_id` in every statement); another user's order returns `404`, not `403`, so IDs can't be probed.
- `Idempotency-Key` must match `^[A-Za-z0-9_-]{8,128}$`; it is scoped by user in both Valkey and PostgreSQL.
- Prices, discounts and totals are computed on the server. The request carries no amounts.
- Quantities are 1 to 10 per line (`order_items` `CHECK`), at most 50 lines per order; `addressId` must belong to the user.
- The webhook route accepts only a valid HMAC signature (constant-time compare) and is excluded from the session/CSRF middleware. `MOCK_WEBHOOK_SECRET` lives in `.env` (gitignored) and `.env.example` has a placeholder. A real provider would replace it with its own signature scheme.
- No card or UPI data reaches the backend; logs never contain `paymentToken` (in `REDACT_FIELDS`, feature 09). The `order:<uuid>` read model has no address or payment data.
- Rate limits (feature 12): `/api/checkout/start` 5 per minute per user (sliding); other checkout routes use the `/api` rule; all `/api/checkout/*` fail closed.

## 8. Observability

- Metrics: `checkout_started_total{result="created|replayed|out_of_stock|conflict|coupon"}`, `checkout_confirmed_total`, `checkout_expired_total`, `checkout_cancelled_total{reason}`, `payments_total{result}`, `payments_refunded_total{reason}`, `checkout_gate_compensations_total`, `stock_reconcile_fixes_total`, `stock_reconcile_drift_units` (gauge), `checkout_duration_seconds` (histogram).
- Log events: `checkout.started`, `checkout.out_of_stock`, `checkout.confirmed`, `checkout.expired`, `checkout.refunded`, `stock.reconciled` with `orderId`, `traceId`, never the address.
- Spans: `checkout.start` with children `valkey INCREX`, `pg start_tx`; `checkout.confirm`; `checkout.sweep`.
- Alert: `stock_reconcile_fixes_total` increasing for 3 runs in a row (systematic gate drift), `checkout:expiry` oldest score older than 3 minutes.

## 9. Test plan (TDD)

Write the tests in this order.

1. Unit: `money.order_totals(lines, discount)`: 1999 with `VALKEY10` gives `(1999, 199, 0, 1800, 275)`; 899 gives shipping 49, total 948, `taxIncluded` 145; property (hypothesis): `total == subtotal - discount + shipping`, `0 <= taxIncluded <= total`.
2. Unit: `request_fingerprint` ignores line order and prices, changes with quantity, address or coupon.
3. Unit: `Idempotency-Key` validation (7 chars rejected, 8 and 128 accepted, 129 rejected, spaces rejected).
4. Integration (Valkey): gate wrappers: `take(p, q)` returns False on `[v, 0]`; missing key is seeded from a PostgreSQL value and retried; compensation restores the value.
5. Integration (PG): `test_start_reserves_in_valkey_and_postgres`: one checkout leaves `reserved = q`, an `inventory_reservations` row, an `order.created` outbox row and a `checkout:expiry` member.
6. Integration: `test_out_of_stock_compensates_gate`: a two-line cart whose second line is short leaves both gates unchanged and no order.
7. Concurrency: `test_50_checkouts_race_for_10_units`: 50 users, 1 unit each, 10 units: exactly 10 orders, `reserved = 10`, gate `0`, never negative (sampled during the run).
8. Concurrency: `test_postgres_stops_oversell_when_gate_drifts`: gate set to 1000, same race: still 10 orders.
9. Concurrency: `test_double_submit_creates_one_order`: 10 parallel requests, same user and key: one order; every later retry returns it with `200`.
10. Integration: `test_same_key_different_body_is_422`, `test_replay_after_valkey_loss_returns_original_order` (delete `idem:`; PostgreSQL decides).
11. Integration: `test_lock_is_released_only_by_owner`.
12. Integration: `test_confirm_moves_reserved_to_sold`: `on_hand -= q`, `reserved -= q`, reservations gone, payment `captured`, outbox `order.confirmed`.
13. Integration: `test_two_confirms_capture_once`, `test_second_payment_while_one_pending_is_409`, `test_confirm_with_failed_or_foreign_payment_is_rejected` (a `failed` payment, another order's payment and a wrong amount each give `402 payment_not_captured`; the order stays `pending`, stock and coupon unchanged) and `test_failed_payment_is_402` (`tok_fail`: `402 payment_failed`, payment row `failed`, order `pending`; `201` only for `succeeded`).
14. Concurrency: `test_confirm_and_cancel_race`: per order, exactly one of the two wins; final `on_hand`, `reserved` and gate agree.
15. Integration: `test_abandoned_reservation_is_released_after_deadline` (deadline set in the past): sweep cancels with `expired`, gate and `coupon_uses` restored once, even when two sweeps run together.
16. Integration: `test_fallback_sweep_releases_orders_missing_from_zset`.
17. Integration: `test_late_payment_after_expiry_is_refunded` and `test_webhook_rejects_bad_signature`.
18. Integration: `test_coupon_redeemed_once_per_user` and `test_coupon_gate_never_exceeds_limit` (20 users race for a coupon with `usage_limit = 5`).
19. Integration: reconciler: drift fixed only on the second run with unchanged version; a live checkout between read and write makes `SET ... IFEQ` return nil.
20. Integration: `inventory.adjusted` consumer applies a restock once (duplicate delivery ignored by the `dedupe:` key).
21. Contract: every route in section 4 against Pydantic models, including `taxIncluded` and no `tax` field; `GET /api/orders/:id` of another user is `404`.
22. Integration: `test_order_history_paginates_newest_first` (25 orders, `limit=10`, three pages, pending excluded by default, `status=all` includes them).

## 10. Issue breakdown

- [`10-checkout/01-stock-gate-and-reconciler`](../../issues/10-checkout/01-stock-gate-and-reconciler.md)
- [`10-checkout/02-checkout-start`](../../issues/10-checkout/02-checkout-start.md)
- [`10-checkout/03-payment-and-confirm`](../../issues/10-checkout/03-payment-and-confirm.md)
- [`10-checkout/04-cancel-and-expiry-sweep`](../../issues/10-checkout/04-cancel-and-expiry-sweep.md)
- [`10-checkout/05-order-history-and-read-model`](../../issues/10-checkout/05-order-history-and-read-model.md)

## 11. Open questions

- Coupon use is counted in PostgreSQL only at confirm (as decided), so a drifted `coupon_uses:<CODE>` gate can let a paid order fail its coupon check. Recommendation: also increment `coupons.used_count` and insert `coupon_redemptions` in the start transaction (released on cancel), so PostgreSQL guarantees the limit at start, the same way it does for stock.
- The frontend shows GST on the amount before shipping and rounds discounts with `Math.round`; the backend uses conventions section 5 (`taxIncluded` on `total`, discounts rounded down). Should the frontend switch to the backend numbers once the API exists?
