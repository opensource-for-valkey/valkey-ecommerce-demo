# 10. Checkout with inventory tracking

> HACKATHON.md: Challenge 10. Depends on: 00-platform, 01-auth (sessions, CSRF), 02-catalog (product read models), 03-cart (cart hash, cart currency, coupon rules and the `coupon_uses:<CODE>` gate), 11-delivery (`serviceability`), and from [17-global-commerce](17-global-commerce.md): `money` (02), viewer context (03), `TaxProvider` and the shipping fee calculator (04), `PaymentProvider` (05), address validation (10).

## 1. Goal and scope

A signed-in shopper turns the cart into an order. Checkout holds the stock for 10 minutes, prices the order in the cart's currency with destination tax and a per-country shipping fee, takes a payment through the `PaymentProvider` interface (mock in v1, with 3-D Secure), and confirms the order exactly once. Stock never goes negative and is never sold twice, even under concurrent checkouts, double clicks, retries, late payment webhooks or a Valkey restart.

The rule that makes this safe: **PostgreSQL decides.** The order state, the reservation and the inventory numbers live in PostgreSQL and change only through conditional statements whose `WHERE` clause is the business rule. Valkey's `stock:<productId>` counter is a fast admission gate that turns away most losing requests before they reach PostgreSQL. If the gate is wrong (lost writes after a restart, a crash between two steps), PostgreSQL still refuses the oversell and the reconciler repairs the gate.

In scope: start (country, tax, shipping, totals), payment through `PaymentProvider` (statuses `pending`, `requires_action`, `captured`, `failed`; 3-D Secure; signed webhook), confirm (with the reporting-currency amount), cancel, automatic expiry, order history and details, the order summary read model, the stock reconciler, `GET /api/checkout/payment-methods`.

Out of scope: real payment providers (Stripe, Adyen: later adapters), US sales tax (needs a provider, ADR 0016), cross-border and carrier shipping, partial shipments, returns and refunds of confirmed orders ([feature 26](26-returns.md); refunds here cover only late payments and a failed confirm), flash-sale deal gates ([feature 24](24-flash-sales.md) adds `409 deal_sold_out` and `409 deal_limit_reached` to start), invoices ([feature 27](27-invoices.md)), multi-warehouse allocation (each product has one `inventory` row, `schema.sql`), admin stock editing screens (the `inventory.adjusted` event they would emit is handled here).

### Changes from HACKATHON.md

| HACKATHON.md | This design | Why |
|--------------|-------------|-----|
| `SET order_status:{orderId} pending` and `EXEC IFEQ order_status:{orderId} ...` | `orders.status` in PostgreSQL, changed by `UPDATE ... WHERE status = 'pending' ... RETURNING` | The cancel example's transaction touches keys of two entities (`order_status:` and `stock:`), which breaks in cluster mode (conventions section 7, item 5). It also cannot be used on a shared GLIDE client (`MULTI` through `custom_command`, conventions section 9) |
| `HSETEX reservation:{orderId} EX 600 FIELDS 1 {productId} 2` | `inventory_reservations` rows plus `orders.expires_at`; the deadline is also a member of `checkout:expiry` | A hash field that expires returns no stock: nothing runs when it disappears, so the units are lost until someone notices. The worker needs the list of lines after the deadline, which is exactly when the field is gone |
| `SET idempotency:{key} {orderId} NX EX 86400` | `idem:<userId>:<key>` holding a request fingerprint, plus `UNIQUE (user_id, idempotency_key)` | The key is global, so two users who pick the same key collide and one sees the other's order. It stores no fingerprint, so the same key with a different cart silently returns the wrong order. It is lost after 24 h or on a Valkey restart, so it can't be the guarantee |
| `JSON.SET {orderId} $ '{...order JSON...}'` as the order record | PostgreSQL `orders` + `order_items`; `order:<uuid>` is a projected summary without address or payment data | PostgreSQL owns every fact the business can't lose (conventions section 3) |
| `ZADD user_orders:{userId} {timestamp} {orderId}` | `orders_user_created_idx (user_id, id DESC)` | UUIDv7 order IDs sort by time; the index gives full history with keyset pagination |
| `"tax": 15300` added on top (`total = subtotal - discount + tax`), and the earlier India-only `taxIncluded = (total * 18 + 59) // 118` | A `tax` object `{amount, inclusive, rateBps, name}` from `tax_rates` of the shipping address. Inclusive tax is already inside `total`, exclusive tax is added (formulas in section 4) | Tax depends on the destination and some countries add it on top (ADR 0016 section 4). For 18 % inclusive the generic formula gives the same number as `(total * 18 + 59) // 118` |
| Shipping `49` below `999` as constants in the frontend | `shipping_rates` per destination country, converted to the order currency (section 4) | Fees differ by country and currency (ADR 0016 section 5) |
| Amounts as whole rupees, `"currency": "INR"` only in the order | Every amount is `{"amount", "currency"}` in minor units; one currency per order | ADR 0016 section 1 |
| A single mock `charge` call | `PaymentProvider` interface with `requires_action` (3-D Secure) and a signed webhook `POST /api/payments/webhook/<provider>` | Cards in many countries need SCA; the provider changes per market (ADR 0016 section 9) |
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
| Order JSON contract (HACKATHON "Orders") | Section 4, with money as `{amount, currency}` pairs and a `tax` object instead of a number | `test_order_contract` |
| Country, tax and shipping rules | Start rejects a disabled country or one without a tax row (`422 country_not_supported`), computes tax with `TaxProvider` and the shipping fee from `shipping_rates` (section 4) | `test_tax_inclusive_modes`, `test_tax_exclusive_added_on_top`, `test_zero_and_three_decimal_currencies`, `test_free_shipping_boundary`, `test_checkout_rejects_disabled_country` |
| One currency per order, never a client price | The order currency is the cart currency; unit prices are re-quoted on the server; a coupon in another currency is refused | `test_requote_uses_cart_currency`, `test_coupon_currency_mismatch_is_422`, `test_request_with_client_prices_is_ignored` |
| Payment with SCA | `requires_action` with a return URL, confirm after the provider reports `captured` (section 5.2) | `test_3ds_flow_requires_action_then_confirm`, `test_webhook_rejects_bad_signature_and_stale_timestamp`, `test_payment_method_not_offered_is_422` |
| Revenue across currencies | The confirm transaction stores `reporting_currency`, `reporting_total_amount`, `fx_as_of` (section 5.3) | `test_confirm_sets_reporting_amount`, `test_confirm_falls_back_to_pg_rates` |
| Non-serviceable addresses rejected before an order exists (Challenge 11) | Start calls feature 11's `serviceability(country, lat=..., lng=...)` for the chosen address: a zone and a warehouse in the destination country, else `422 address_not_serviceable` | `test_checkout_rejects_unserviceable_address`, `test_checkout_rejects_address_without_location` |
| Per-user checkout lock released only by its owner | `SET lock:checkout:<userId> <requestId> NX EX 30`, `DELEX ... IFEQ <requestId>` | `test_lock_is_released_only_by_owner` |

## 3. Data model

### PostgreSQL

From [`schema.sql`](../schema.sql) (global model, ADR 0016; `orders.request_hash` and `outbox.traceparent` come from the base migration):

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
  tax_amount            bigint NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),     -- the tax inside the total (inclusive) or added on top (exclusive)
  tax_inclusive         boolean NOT NULL,
  tax_rate_bps          integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  total_amount          bigint NOT NULL CHECK (total_amount >= 0),
  currency              char(3) NOT NULL REFERENCES currencies (code),          -- no default
  shipping_country      char(2) NOT NULL REFERENCES countries (code),
  locale                text NOT NULL DEFAULT 'en',
  reporting_currency    char(3) REFERENCES currencies (code),                  -- set at confirm
  reporting_total_amount bigint CHECK (reporting_total_amount >= 0),
  fx_as_of              timestamptz,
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
  CHECK (total_amount = subtotal_amount - discount_amount + shipping_amount
                        + CASE WHEN tax_inclusive THEN 0 ELSE tax_amount END),
  CHECK ((reporting_total_amount IS NULL) = (reporting_currency IS NULL)),
  CHECK (status NOT IN ('confirmed', 'shipped', 'delivered') OR reporting_total_amount IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))
);
CREATE INDEX orders_user_created_idx ON orders (user_id, id DESC);
CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE status = 'pending';

CREATE TABLE order_items (... quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  unit_price_amount bigint ...,   -- minor units of the order's currency, after conversion
  PRIMARY KEY (order_id, line_no), UNIQUE (order_id, product_id));
CREATE TABLE inventory_reservations (order_id uuid, product_id uuid, quantity integer CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id));      -- what a pending order holds; deleted on confirm or cancel
CREATE TABLE coupon_redemptions (coupon_id uuid, user_id uuid, order_id uuid NOT NULL UNIQUE, ...,
  PRIMARY KEY (coupon_id, user_id));        -- a user redeems a coupon once
CREATE TABLE payments (id uuid ..., order_id uuid NOT NULL, provider text NOT NULL, provider_ref text NOT NULL,
  method text CHECK (method ~ '^[a-z0-9_]{2,40}$'),   -- provider-defined: 'card', 'upi', 'ideal', 'sepa_debit', ...
  status text CHECK (status IN ('pending', 'requires_action', 'captured', 'failed', 'refunded')),
  amount bigint, currency char(3) NOT NULL REFERENCES currencies (code), ...,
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
    tax_amount, tax_inclusive, tax_rate_bps, total_amount, currency, shipping_country, locale,
    coupon_id, shipping_address, idempotency_key, request_hash, expires_at)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now() + interval '10 minutes')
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

The `CHECK` on `total_amount` is the last line of defence for the formulas in section 4. Verified on PostgreSQL 18 with `schema.sql` and `reference-data.sql` loaded (script and numbers in section 4): seven orders passed (India, Germany and the UK inclusive; Japan with a zero-decimal currency; an exclusive United States row; a three-decimal KWD order; a GBP shipping fee converted to a USD order), and an exclusive order whose `total_amount` forgot the tax was refused with `violates check constraint "orders_check1"`.

Result with the gate deliberately set to 1000 while PostgreSQL held 10 units: 50 threads, 10 orders, 40 `out_of_stock`, `on_hand = 10, reserved = 10`. PostgreSQL alone stops the oversell.

Coupon checks at start, inside the same transaction (the per-user lock keeps one checkout per user at a time):

```sql
SELECT EXISTS (SELECT 1 FROM shop.coupon_redemptions WHERE coupon_id = %(c)s AND user_id = %(u)s)
    OR EXISTS (SELECT 1 FROM shop.orders WHERE user_id = %(u)s AND coupon_id = %(c)s AND status = 'pending')
    AS already_used;
```

Confirm transaction:

```sql
UPDATE shop.orders SET status = 'confirmed', confirmed_at = now(),
       reporting_currency = %(rc)s, reporting_total_amount = %(rt)s, fx_as_of = %(asof)s
WHERE id = %s AND status = 'pending' AND expires_at > now()
RETURNING version, user_id, coupon_id, total_amount, currency;   -- no row: not the winner, refund (section 5.5)

UPDATE shop.payments SET status = 'captured'
WHERE id = %s AND order_id = %s AND status IN ('pending', 'requires_action')
  AND amount = %s AND currency = %s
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

`%(rc)s` is `REPORTING_CURRENCY`, `%(rt)s` is `total_amount` converted with the rates in force (section 5.3) and `%(asof)s` is the `__asof` field of `fx:rates`. The schema refuses `confirmed` without a reporting amount (`orders_check3`), so a confirm that forgets them fails loudly (verified). The caller has already checked with the provider that the payment is `captured`; the row moves to `captured` only here.

The payment `UPDATE` must return a row. A payment that is `failed`, `refunded`, already `captured`, belongs to another order or has a different amount or currency returns none; the whole transaction, including the order `UPDATE` above it, is rolled back and the caller gets `402 payment_not_captured` (verified: a foreign payment ID and a `failed` payment both returned no row, and after `ROLLBACK` the order was still `pending`).

The `order.confirmed` payload is built inside the same transaction, after the order update, with the statement owned by this feature and consumed by features 04, 08 and 13 (verified on PostgreSQL 18; bare UUIDs, no domain prefix; amounts are integers in the minor unit of `currency`, and the reporting amount is in `reportingCurrency`):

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
FROM shop.orders o
JOIN shop.order_items oi ON oi.order_id = o.id
JOIN shop.products p ON p.id = oi.product_id
WHERE o.id = %(order_id)s
GROUP BY o.id;
-- {"items": [{"lineNo": 1, "quantity": 1, "vendorId": "0192d4e7-...", "productId": "0192d4e6-...",
--   "categoryId": "0192d4e2-...", "unitPriceAmount": 89900}], "userId": "0192d4e0-...",
--   "confirmedAt": "2026-12-02T21:07:09Z", "confirmedAtTs": 1796245629, "currency": "INR",
--   "totalAmount": 179910, "reportingCurrency": "EUR", "reportingTotalAmount": 1782}
```

The payload has exactly these fields (the statement is the same as in `04-trending.md` section 3), so consumers (feature 08 revenue, feature 04 and 13) do not query PostgreSQL for the total. `shippingCountry` is not in it: the projector copies it from the order row into the `order:<uuid>` read model.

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
SELECT id, status, total_amount, currency, shipping_country, expires_at
FROM shop.orders WHERE id = %s AND user_id = %s FOR UPDATE;
SELECT id, status FROM shop.payments WHERE order_id = %s AND status IN ('pending', 'requires_action', 'captured');
INSERT INTO shop.payments (order_id, provider, provider_ref, method, status, amount, currency)
VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING id;     -- status as the provider returned it: pending or requires_action

UPDATE shop.payments SET status = 'requires_action' WHERE id = %s AND status = 'pending';   -- webhook or retrieve says SCA is needed
```

Late payment refund:

```sql
UPDATE shop.payments SET status = 'refunded'
WHERE id = %s AND status IN ('pending', 'requires_action') RETURNING id;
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

`order:<uuid>` read model (also indexed by `idx:orders`, feature 08). No address, no payment data. Amounts are integers in the minor unit of `currency` (one currency per order, so the read model carries it once; the API sends pairs):

```json
{
  "id": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "userId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "status": "confirmed",
  "items": [{"productId": "product:...", "vendorId": "vendor:...", "categoryId": "category:...", "quantity": 1, "price": 199900}],
  "currency": "INR", "shippingCountry": "IN",
  "subtotal": 199900, "discount": 19990, "shipping": 0, "total": 179910,
  "tax": 27444, "taxInclusive": true, "taxRateBps": 1800,
  "reportingCurrency": "EUR", "reportingTotal": 1782,
  "couponCode": "VALKEY10",
  "createdAt": "2025-05-22T09:15:00Z", "createdAtTs": 1747905300,
  "confirmedAtTs": 1747905420,
  "version": 2
}
```

`confirmedAtTs`, `reportingCurrency` and `reportingTotal` are absent while the order is pending or if it was cancelled before payment.

Cluster note: no command here touches two keys, so no hash tags are needed. The `idem:` and `lock:` keys share no slot requirement.

### Request fingerprint

`request_hash = sha256(canonical JSON)` of the inputs that define the order: sorted `[productId, quantity]` pairs from the cart, the cart currency, `addressId`, `couponCode` (upper-case or null). Prices are not part of it: a retry a minute later with a price change must still return the original order, not a new one.

## 4. API

All routes need a session (01-auth); unsafe methods need `X-CSRF-Token`. IDs are `domain:uuidv7`; amounts are `{"amount": <integer minor units>, "currency": "<ISO 4217>"}` (ADR 0016). Responses carry `Content-Language` and `Vary: Accept-Language, X-Currency`.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/checkout/start` | session, CSRF | Header `Idempotency-Key: <8..128 chars [A-Za-z0-9_-]>`; body `{"addressId": "addr:...", "couponCode": "VALKEY10" \| null}`. The cart is read from `cart:<userId>` | `201` order (status `pending`) with `expiresAt`; `200` with the same order on a replay | `400 invalid_idempotency_key`, `400 cart_empty`, `400 invalid_id`, `404 address_not_found`, `422 country_not_supported` (country disabled, or no `tax_rates` or `shipping_rates` row), `422 address_not_serviceable` (feature 11: no zone or no warehouse in the destination country, or the address has no coordinates; `details.reason`), `422 currency_unavailable` (the cart currency is disabled or has no fresh rate), `422 coupon_currency_mismatch`, `409 checkout_in_progress` (+ `Retry-After: 1`), `409 out_of_stock` (`details.productId`), `409 product_unavailable`, `422 idempotency_key_reused`, `422 coupon_invalid` (`details.reason`), `409 coupon_exhausted`, `409 coupon_already_used`, `503 dependency_unavailable` |
| GET | `/api/checkout/payment-methods` | session | `?country=<ISO>&currency=<ISO>` (default: viewer context). Both must be enabled | `200 {"methods": [{"id": "card", "label": "Card", "requiresAction": "possible"}, ...]}` from `PaymentProvider.methods(country, currency)` | `422 country_not_supported`, `422 currency_unavailable` |
| POST | `/api/checkout/payment` | session, CSRF | `{"orderId": "order:...", "method": "<id from payment-methods>", "paymentToken": "<opaque, from the provider's hosted fields>", "returnUrl": "https://<site origin>/checkout/return"}` | `201 {"paymentId": "payment:...", "status": "pending" \| "requires_action" \| "captured", "transactionId": "mock_...", "action": null \| {"type": "redirect", "url": "https://..."}}`. `captured` means the provider holds the money; the order is confirmed by `/confirm` or the webhook | `404 order_not_found`, `409 order_not_pending`, `409 order_expired`, `409 payment_in_progress`, `422 payment_method_not_available`, `422 invalid_return_url` (not an https URL of the site origin), `402 payment_failed` (`details.paymentId`; the order stays `pending` and a new payment may be tried until `expiresAt`) |
| POST | `/api/checkout/confirm` | session, CSRF | `{"orderId": "order:...", "paymentId": "payment:..."}`. The server asks the provider for the payment's status (`PaymentProvider.retrieve`); the request never says "paid" | `200` order (status `confirmed`); `200` again on a repeat with the same payment | `404 order_not_found`, `409 payment_pending` (still `pending` or `requires_action` at the provider: retry or wait for the webhook), `402 payment_not_captured`, `409 order_expired` (payment refunded), `409 order_cancelled` (payment refunded) |
| POST | `/api/checkout/cancel` | session, CSRF | `{"orderId": "order:..."}` | `200` order (status `cancelled`, `cancelReason: "user"`) | `404 order_not_found`, `409 order_not_pending` |
| POST | `/api/payments/webhook/<provider>` | provider signature (mock: `X-Mock-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>." + raw body with MOCK_WEBHOOK_SECRET>`, at most 300 s old) | provider event, mock: `{"eventId": "evt_...", "transactionId": "mock_...", "status": "captured" \| "requires_action" \| "failed"}` | `204` | `401 invalid_signature` (bad HMAC, or timestamp older than 300 s), `404 unknown_provider`, `404 payment_not_found` |
| GET | `/api/orders` | session | `?cursor=&limit=1..100&status=all` (default: confirmed, shipped, delivered) | `200 {"items": [order summary], "nextCursor": "..." \| null}` | `400 invalid_cursor` |
| GET | `/api/orders/:id` | session (owner) or admin | | `200` order | `400 invalid_id`, `404 order_not_found` (also for another user's order) |

There is no cash-on-delivery route. `cod` or `upi` exist only as method ids a provider may list in `payment-methods` (the mock lists `upi` for `IN`/`INR`); the checkout code never branches on a method id.

Order response (HACKATHON "Orders" contract, read from PostgreSQL, not the read model, so it reflects the write that just happened):

```json
{
  "id": "order:0192d4e8-5e6f-7c8d-8a0b-2c3d4e5f6a7b",
  "userId": "user:0192d4e0-7b3a-7f5c-9e1a-4b8c2d6f0a1e",
  "status": "confirmed",
  "items": [
    {"productId": "product:0192d4e6-2c4e-7a6b-8d8f-0a1b2c3d4e5f", "sku": "ELEC-PHN-SAM-001",
     "name": "Galaxy Ultra Pro 256GB", "quantity": 1, "price": {"amount": 199900, "currency": "INR"},
     "vendorId": "vendor:0192d4e7-4d5e-7b7c-9e9f-1a2b3c4d5e6f"}
  ],
  "subtotal": {"amount": 199900, "currency": "INR"},
  "discount": {"amount": 19990, "currency": "INR"},
  "couponCode": "VALKEY10",
  "shipping": {"amount": 0, "currency": "INR"},
  "tax": {"amount": 27444, "inclusive": true, "rateBps": 1800, "name": "GST"},
  "total": {"amount": 179910, "currency": "INR"},
  "shippingCountry": "IN",
  "locale": "en-IN",
  "shippingAddress": {"recipientName": "Asha Rao", "line1": "42 MG Road, Banjara Hills", "line2": "", "city": "Hyderabad",
                      "region": "TS", "postalCode": "500034", "country": "IN", "lat": 17.4156, "lng": 78.4347},
  "payment": {"method": "card", "transactionId": "mock_01a22eb2ae3c", "status": "captured"},
  "delivery": null,
  "expiresAt": null,
  "cancelReason": null,
  "createdAt": "2025-05-22T09:15:00Z",
  "createdAtTs": 1747905300,
  "updatedAt": "2025-05-22T09:17:00Z"
}
```

The reporting amount (`reportingCurrency`, `reportingTotalAmount`) is internal: it is in the `order.confirmed` event and the `order:<uuid>` read model, not in the shopper-facing order. The `shippingAddress` snapshot is the address as it was at start, including the phone in E.164 when the shopper gave one; it is never logged (feature 09 redaction list).

Deviation from HACKATHON.md: `tax` is an object, not a number. HACKATHON's example adds tax on top (`89999 - 5000 + 15300 = 100299`). Here the `orders` `CHECK` is `total = subtotal - discount + shipping + (tax if exclusive)`: an inclusive tax (GST, VAT) is already inside the total and `tax.inclusive` is `true`; an exclusive tax is added and `tax.inclusive` is `false`. `tax.name` comes from the `tax_rates` row of the shipping address (see section 11 on storing it). `delivery` is filled by feature 11 once a delivery exists (`trackingId`, `status`, `estimatedAt`).

### Totals (exact formulas)

Start computes everything in the **cart's currency** (the order currency), in this order:

1. **Country.** The address `country` must be enabled in `countries`, and `tax_rates` and `shipping_rates` must have a row for it. Otherwise `422 country_not_supported`. Then `serviceability(country, lat=..., lng=...)` (feature 11); no zone or no warehouse in that country gives `422 address_not_serviceable`.
2. **Unit prices.** From feature 03's quote: its price lock (stored in the cart currency) when one is alive, otherwise `price_for(product, currency)` from 17/02: the `product_prices` override, or the base price converted with `fx:rates`. Request bodies carry no prices. A cart currency that is disabled or has no rate younger than `FX_MAX_AGE_HOURS` gives `422 currency_unavailable`.
3. `subtotal = sum(quantity * unit_price)`. Line totals are the converted unit price times the quantity; nothing is converted back.
4. **Coupon.** `coupon_problem(coupon, cart_currency, subtotal, ...)` (feature 03) takes the cart currency and returns `coupon_currency_mismatch` when `coupons.currency` differs; checkout maps it to `422 coupon_currency_mismatch`. Checkout charges the cart's `unit_price` as quoted by feature 03 (already in the cart currency) and never recomputes a price in another currency. A percentage discount rounds down: `min(max_discount, eligible_subtotal * percent // 100)`; a fixed discount is `min(value, subtotal)`. `discount <= subtotal` is a schema `CHECK`.
5. **Shipping.** The row of `shipping_rates` for the address country has a fee and a free-from amount in its own currency. If that currency differs from the order currency, both are converted (`money.convert`). `shipping = 0` when `subtotal - discount >= free_from`, else `fee`. `free_from` NULL means never free.
6. **Tax.** `TaxProvider.quote(country, region, base, currency)` returns `(rate_bps, inclusive, name, amount)`. The table-based provider looks up `(country, region)` and falls back to `(country, '')`. `base = subtotal - discount + shipping`.
   - inclusive: `tax = (base * bps + (10000 + bps) // 2) // (10000 + bps)` (inside the total)
   - exclusive: `tax = (base * bps + 5000) // 10000` (added)
7. `total = subtotal - discount + shipping + (tax if exclusive else 0)`.

```python
def order_totals(subtotal, discount, shipping, bps, inclusive):
    base = subtotal - discount + shipping
    tax = ((base * bps + (10000 + bps) // 2) // (10000 + bps)) if inclusive else ((base * bps + 5000) // 10000)
    return dict(tax=tax, total=base + (0 if inclusive else tax))
```

Verified (Python 3.14 harness plus PostgreSQL 18 with `schema.sql` and `reference-data.sql`; every row was inserted into `orders` and passed the `total_amount` `CHECK`). FX rates are the seeded ECB rates of 2026-12-02:

| Case | Currency | subtotal | discount | shipping | base | rate | tax | total |
|------|----------|---------:|---------:|---------:|-----:|------|----:|------:|
| India, `VALKEY10` (10 %, max 100000), free shipping (net 179910 >= 99900) | INR | 199900 | 19990 | 0 | 179910 | 18 % inclusive | 27444 | 179910 |
| India, shipping 4900 (net 89900 < 99900) | INR | 89900 | 0 | 4900 | 94800 | 18 % inclusive | 14461 | 94800 |
| Germany, free over 5000 | EUR | 12999 | 0 | 0 | 12999 | 19 % inclusive | 2075 | 12999 |
| Japan, zero-decimal | JPY | 3000 | 0 | 500 | 3500 | 10 % inclusive | 318 | 3500 |
| United States, California (test row, `US` enabled) | USD | 5000 | 500 | 599 | 5099 | 7.25 % **exclusive** | 370 | 5469 |
| Kuwait, three decimals (test-only country `KW`, KWD enabled) | KWD | 12345 | 345 | 1500 | 13500 | 5 % **exclusive** | 675 | 14175 |
| UK address, order in USD: fee 399 GBP converts to 519 cents | USD | 3000 | 0 | 519 | 3519 | 20 % inclusive | 587 | 3519 |

JPY 3500 is ¥3,500, KWD 14175 is 14.175 KWD. The old India example (`1999` with `VALKEY10`: discount 199, total 1800, `taxIncluded` 275) is the first row, now in paise: the discount rounds to a paisa (19990 instead of 199 rupees), so the total is 1799.10 and the tax 274.44. For 18 % inclusive the generic formula equals the old `(total * 18 + 59) // 118` on whole-rupee totals (checked for 20000 random orders). An exclusive order that forgets the tax (`total_amount` 5000 where 5369 is needed) is refused by `orders_check1`.

The seed has no exclusive rows and `US` is disabled (sales tax is state and local and needs a provider, ADR 0016). The exclusive tests enable `US` and `KW` in the test database only.

The frontend constants `DELIVERY_FEE = 49` and `FREE_DELIVERY_FROM = 999` become the `IN` row of `shipping_rates` (4900 and 99900); the storefront reads the fee from the API (17/09).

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
  A->>A: address country enabled and tax_rates, shipping_rates rows exist, else 422 country_not_supported
  A->>V: serviceability of the address (geohash probe in the country, PHPREFIXES delivery_zones), 422 address_not_serviceable
  A->>A: reprice lines in the cart currency, coupon currency check, shipping fee, TaxProvider quote, totals
  A->>V: INCREX coupon_uses:CODE BYINT 1 UBOUND limit (if the coupon has a limit)
  loop every line in productId order
    A->>V: INCREX stock:productId BYINT -q LBOUND 0
    alt applied is 0
      A->>V: compensate lines already taken (INCREX +q) and the coupon gate (-1)
      A-->>B: 409 out_of_stock
    end
  end
  A->>P: BEGIN, INSERT orders (currency, tax fields, shipping_country, locale) ON CONFLICT DO NOTHING, order_items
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

`PaymentProvider` (17/05) is the only thing checkout knows about payment services:

```python
class PaymentProvider(Protocol):
    name: str
    def methods(self, country: str, currency: str) -> list[Method]: ...
    def create_payment(self, order_id, amount: int, currency: str, method: str,
                       token: str, return_url: str) -> PaymentResult: ...   # status: pending | requires_action | captured | failed
    def retrieve(self, provider_ref: str) -> PaymentResult: ...
    def verify_webhook(self, headers, raw_body: bytes, now: int) -> WebhookEvent: ...   # raises InvalidSignature
    def refund(self, provider_ref: str, amount: int | None = None, currency: str | None = None,
               idempotency_key: str | None = None) -> "RefundResult": ...   # full refund by default; partial refunds for returns (feature 26)
```

`PaymentResult.action` is `None` or `{"type": "redirect", "url": ...}` (3-D Secure challenge). The `payments` row records what the provider said (`pending`, `requires_action`, `failed`); it becomes `captured` only in the confirm transaction (section 5.3), together with the order.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as api
  participant P as PostgreSQL
  participant M as PaymentProvider (mock)
  B->>A: GET /api/checkout/payment-methods, country and currency
  A->>M: methods(country, currency)
  A-->>B: methods the provider offers here
  B->>A: POST /api/checkout/payment orderId, method, paymentToken, returnUrl
  A->>P: BEGIN, SELECT order FOR UPDATE (owner, pending, not expired)
  A->>P: SELECT open payment (pending, requires_action or captured)
  alt open payment exists
    A-->>B: 409 payment_in_progress
  end
  A->>A: method must be in methods(order country, order currency), returnUrl must be https on the site origin
  A->>M: create_payment(amount, currency, method, token, returnUrl)
  M-->>A: pending, requires_action with a redirect URL, captured or failed
  A->>P: INSERT payments (status as returned, provider_ref), COMMIT
  alt failed
    A->>P: UPDATE payments SET status failed
    A-->>B: 402 payment_failed (order stays pending, retry allowed until expiresAt)
  else requires_action
    A-->>B: 201 status requires_action, action redirect url
    B->>M: 3-D Secure challenge at the issuer
    M-->>B: redirect to returnUrl
    B->>A: POST /api/checkout/confirm orderId, paymentId
    A->>M: retrieve(provider_ref)
    M-->>A: captured
    A->>A: confirm transaction (section 5.3)
  else captured or pending
    A-->>B: 201 status captured or pending
  end
  M-->>A: later: POST /api/payments/webhook/mock (signed)
  A->>A: verify signature, retrieve, confirm transaction
```

The row lock on the order and the unique open payment rule make a second payment attempt impossible while one is open. A 3-D Secure payment that the shopper abandons stays `requires_action` until the order expires; the sweep then cancels the order, and a capture that arrives afterwards is refunded (section 5.5). The `returnUrl` is checked against the site origin (`PUBLIC_BASE_URL`, https only) so a payment can't send the shopper to another site.

The mock provider is `shop.features.checkout.payments.MockProvider`. Tokens `tok_ok`, `tok_fail`, `tok_3ds` (returns `requires_action`; the test calls `MockProvider.complete_action(provider_ref, "captured" | "failed")`, which sends the signed webhook) and `tok_late` (`pending`, then a webhook after a delay) let tests choose the outcome. `methods()` lists `card` everywhere, `upi` for `IN`/`INR`, `sepa_debit` and `ideal` for EUR countries, as test data. The webhook body is signed with HMAC-SHA256 over `"<t>." + raw body` using `MOCK_WEBHOOK_SECRET` (from `.env` / a Kubernetes Secret), checked with `hmac.compare_digest`, and rejected when `t` is more than 300 s from now (verified: valid signature accepted, a body changed by one byte rejected, a timestamp 301 s old rejected). The mock never sees card numbers or wallet IDs: the browser sends an opaque token from the provider's hosted fields, as a real provider widget would (PCI DSS SAQ A).

### 5.3 Confirm

Called by `POST /api/checkout/confirm` (the browser, after the payment step or the 3-D Secure return) and by the webhook. Both run the same function, so whichever comes first confirms and the other sees "already confirmed with this payment" and returns `200` with the order.

```mermaid
sequenceDiagram
  autonumber
  participant C as confirm caller (api or webhook)
  participant P as PostgreSQL
  participant V as valkey-state
  participant M as PaymentProvider
  C->>M: retrieve(provider_ref)
  M-->>C: captured (pending or requires_action: 409 payment_pending, failed: 402)
  C->>V: HGETALL fx:rates
  C->>C: reporting total = convert(total, order currency, REPORTING_CURRENCY), PG fx_rates if the hash is empty
  C->>P: BEGIN
  C->>P: UPDATE orders SET status confirmed, reporting_currency, reporting_total_amount, fx_as_of WHERE pending and expires_at in the future RETURNING
  alt no row
    C->>P: ROLLBACK
    C->>C: order already confirmed by this payment? return it
    C->>C: otherwise refund (section 5.5)
  end
  C->>P: UPDATE payments SET status captured WHERE pending or requires_action, this order, same amount and currency RETURNING id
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

**Reporting amount.** `reporting_total_amount = convert(total_amount, currency, REPORTING_CURRENCY)` with `Decimal` and round half up (17/02 `money.convert`), using the hash `fx:rates` (`__asof` becomes `fx_as_of`). If the hash is empty (a flush), the confirm reads the `fx_rates` table in the same transaction. Orders already in `REPORTING_CURRENCY` store the total unchanged. The rate may be older than `FX_MAX_AGE_HOURS` at this point: the money is already captured, so a stale rate is used and `fx_as_of` records its age (alert in feature 09). Verified against the seeded rates: INR 179910 gives EUR 1782, INR 94800 gives 939, JPY 3500 gives 1998, and a missing rate raises `KeyError` instead of storing a wrong number. The conversion never goes back to the order currency.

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
| Webhook or confirm for an order that is still `pending` but past `expires_at` | Confirm `UPDATE` returns no row. Payment `pending` or `requires_action` → `refunded` with `PaymentProvider.refund(provider_ref)`; outbox `order.payment_refunded` (aggregate `order`, version unchanged) so the notification consumer tells the shopper. `409 order_expired` to the browser. The sweep cancels the order on its next run |
| Payment for a `cancelled` order | Same, `409 order_cancelled` |
| A second successful payment for a `confirmed` order (should not happen: one open payment per order) | Refunded the same way; `payments_one_capture` would reject a second capture anyway |
| The same confirm twice (browser and webhook) | The second finds `status = 'confirmed'` and its own payment `captured`: `200` with the order, no side effects |

Refunds are idempotent because the `UPDATE ... WHERE status IN ('pending', 'requires_action')` runs before the provider call: the second attempt finds nothing to refund. If the provider call fails after the row changed, a `jobs:payments` retry job calls `refund` again (the mock is idempotent on `provider_ref`). The refund is always the full amount in the payment's currency; partial refunds and refunds of delivered orders are out of scope.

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
| Shopper changes currency between start and payment | Order currency is fixed at start | The order keeps its currency and amounts; the payment is created in that currency. A new currency needs a new cart and a new order |
| 3-D Secure abandoned | Payment stays `requires_action` | Order expires; a later capture is refunded (section 5.5) |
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
- Prices, discounts, shipping, tax and totals are computed on the server. The request carries no amounts and no currency: the order currency is the cart's. A coupon in another currency is refused.
- The shipping address `country` is validated against `countries.enabled` before anything is reserved. Address validation (postal code regex, E.164 phone) happened when the address was saved (17/10); start re-checks only that the address belongs to the user and its country is enabled.
- Address data (recipient name, line1, line2, phone, postal code) is personal data: it is in `orders.shipping_address` for the courier and for tax records, never in the `order:<uuid>` read model, logs, metrics or outbox payloads (feature 09 redaction list). It is nulled by the `pii-purge` job after `ORDER_RETENTION_YEARS` (17/08).
- Quantities are 1 to 10 per line (`order_items` `CHECK`), at most 50 lines per order; `addressId` must belong to the user.
- The webhook route `/api/payments/webhook/<provider>` accepts only a valid signature (constant-time compare, timestamp within 300 s) and is excluded from the session/CSRF middleware. It trusts nothing in the body: it calls `retrieve(provider_ref)` and acts on what the provider returns. `MOCK_WEBHOOK_SECRET` lives in `.env` (gitignored) and `.env.example` has a placeholder. A real provider brings its own signature scheme behind `verify_webhook`.
- Card data never reaches our servers: the provider's hosted fields or redirect collect it, so the backend stays in PCI DSS SAQ A scope. Logs never contain `paymentToken` (in `REDACT_FIELDS`, feature 09).
- `returnUrl` must be an https URL on the site origin; anything else is `422 invalid_return_url`. The `order:<uuid>` read model has no address or payment data.
- Rate limits (feature 12): `/api/checkout/start` 5 per minute per user (sliding); other checkout routes use the `/api` rule; all `/api/checkout/*` fail closed.

## 8. Observability

- Metrics: `checkout_started_total{result="created|replayed|out_of_stock|conflict|coupon|country|unserviceable|currency"}`, `checkout_confirmed_total{currency}` (label values are the enabled currencies only, bounded), `payments_total{result,method}` (`method` is limited to the provider's list), `payment_requires_action_total`, `checkout_confirm_stale_fx_total`, `checkout_expired_total`, `checkout_cancelled_total{reason}`, `payments_refunded_total{reason}`, `checkout_gate_compensations_total`, `stock_reconcile_fixes_total`, `stock_reconcile_drift_units` (gauge), `checkout_duration_seconds` (histogram).
- Log events: `checkout.started`, `checkout.out_of_stock`, `checkout.confirmed`, `checkout.expired`, `checkout.refunded`, `stock.reconciled` with `orderId`, `traceId`, never the address, phone or recipient name.
- Spans: `checkout.start` with children `valkey INCREX`, `pg start_tx`; `checkout.confirm`; `checkout.sweep`.
- Alert: `stock_reconcile_fixes_total` increasing for 3 runs in a row (systematic gate drift), `checkout:expiry` oldest score older than 3 minutes.

## 9. Test plan (TDD)

Write the tests in this order.

1. Unit: totals with the table in section 4 as fixtures, each row a test: `test_tax_inclusive_modes` (IN, DE, JP, GB rows: total unchanged by tax, `tax` as listed), `test_tax_exclusive_added_on_top` (US-CA row: 5099 base, tax 370, total 5469), `test_zero_and_three_decimal_currencies` (JPY 3000 + 500 gives total 3500, tax 318; KWD 13500 base gives tax 675, total 14175), `test_free_shipping_boundary` (net exactly equal to `free_from` is free, one minor unit less pays the fee; NULL `free_from` never free), `test_shipping_fee_converted_to_order_currency` (399 GBP gives 519 USD cents), `test_percentage_discount_rounds_down`. Properties (hypothesis): inclusive `total == subtotal - discount + shipping` and `0 <= tax <= total`; exclusive `total == subtotal - discount + shipping + tax`; for 1800 bps inclusive `tax == (total * 18 + 59) // 118`.
1a. Unit: `convert` and the reporting amount: INR 179910 gives EUR 1782; a missing rate raises instead of returning a number; same currency returns the amount unchanged.
1b. Integration (PG, loaded with `schema.sql` and `reference-data.sql`): every row of the section 4 table inserts into `orders` without violating a `CHECK`; an exclusive order with a total that omits the tax violates `orders_check1`; confirming without `reporting_total_amount` violates `orders_check3`.
2. Unit: `request_fingerprint` ignores line order and prices, changes with quantity, cart currency, address or coupon.
2a. Integration: `test_checkout_rejects_disabled_country` (`US` disabled, or an enabled country without a `tax_rates` row: `422 country_not_supported`, nothing reserved), `test_checkout_rejects_unserviceable_address` (enabled country, no zone or no warehouse in it), `test_checkout_rejects_address_without_location`, `test_coupon_currency_mismatch_is_422` (INR coupon, EUR cart), `test_requote_uses_cart_currency` (the same product in an INR and a EUR cart: order unit prices are the converted prices and the order stores the cart currency), `test_request_with_client_prices_is_ignored`, `test_currency_unavailable_is_422` (cart currency disabled or rate older than 3 days).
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
17. Integration: `test_late_payment_after_expiry_is_refunded` (also when the payment was `requires_action`) and `test_webhook_rejects_bad_signature_and_stale_timestamp` (changed body, wrong secret and a timestamp 301 s old: `401`).
17a. Integration: `test_3ds_flow_requires_action_then_confirm` (`tok_3ds`: payment returns `requires_action` with a redirect URL, confirm before the challenge completes is `409 payment_pending`, after `complete_action(..., "captured")` the order is `confirmed`), `test_3ds_abandoned_order_expires_and_late_capture_is_refunded`, `test_payment_methods_depend_on_country_and_currency` (`upi` only for `IN`/`INR`), `test_payment_method_not_offered_is_422`, `test_invalid_return_url_is_422`, `test_webhook_before_confirm_confirms_once`.
17b. Integration: `test_confirm_sets_reporting_amount` (INR order gives `reporting_currency = EUR`, 1782, `fx_as_of` equal to `fx:rates` `__asof`), `test_confirm_falls_back_to_pg_rates` (empty `fx:rates`).
18. Integration: `test_coupon_redeemed_once_per_user` and `test_coupon_gate_never_exceeds_limit` (20 users race for a coupon with `usage_limit = 5`).
19. Integration: reconciler: drift fixed only on the second run with unchanged version; a live checkout between read and write makes `SET ... IFEQ` return nil.
20. Integration: `inventory.adjusted` consumer applies a restock once (duplicate delivery ignored by the `dedupe:` key).
21. Contract: every route in section 4 against Pydantic models, including the `tax` object `{amount, inclusive, rateBps, name}`, money as `{amount, currency}` pairs and no `taxIncluded` field; `GET /api/orders/:id` of another user is `404`.
22. Integration: `test_order_history_paginates_newest_first` (25 orders, `limit=10`, three pages, pending excluded by default, `status=all` includes them).

## 10. Issue breakdown

- [`10-checkout/01-stock-gate-and-reconciler`](../../issues/10-checkout/01-stock-gate-and-reconciler.md)
- [`10-checkout/02-checkout-start`](../../issues/10-checkout/02-checkout-start.md)
- [`10-checkout/03-payment-and-confirm`](../../issues/10-checkout/03-payment-and-confirm.md)
- [`10-checkout/04-cancel-and-expiry-sweep`](../../issues/10-checkout/04-cancel-and-expiry-sweep.md)
- [`10-checkout/05-order-history-and-read-model`](../../issues/10-checkout/05-order-history-and-read-model.md)

## 11. Open questions

- Coupon use is counted in PostgreSQL only at confirm (as decided), so a drifted `coupon_uses:<CODE>` gate can let a paid order fail its coupon check. Recommendation: also increment `coupons.used_count` and insert `coupon_redemptions` in the start transaction (released on cancel), so PostgreSQL guarantees the limit at start, the same way it does for stock.
- The order stores `tax_rate_bps` but not the tax name, so `tax.name` is read from `tax_rates` by `(shipping_country, region)` when an order is rendered. If an operator renames a tax later, old orders show the new name. Recommendation: add `tax_name text NOT NULL DEFAULT ''` to `orders` (shared file `schema.sql`, reported to the lead).
- The storefront shows GST on the amount before shipping and rounds discounts with `Math.round`; the backend uses the formulas in section 4. The frontend should show the API's numbers once it reads them (17/09).
- US sales tax needs a `TaxProvider` that calls a tax service. Until then `US` is disabled and an exclusive-tax order is only covered by tests with a test row.
