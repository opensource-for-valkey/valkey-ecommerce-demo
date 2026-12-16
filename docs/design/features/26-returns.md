# 26. Returns and refunds after delivery

> Not a HACKATHON.md challenge: it completes the order lifecycle of challenges 10 and 11. Depends on: 00-platform (outbox, projector, jobs, CronJobs), 10-checkout (orders, payments, `PaymentProvider`, stock gate, `inventory.adjusted` consumer), 11-delivery (`delivered_at`), 17-global-commerce (countries, tax, money, payment provider 17/05), 18-ldap (staff sessions), 21-staff-console (staff shell), 25-email (return emails), 19-storefront-api (orders page). Calls feature 27 (invoices) through a credit-note hook without depending on it.

## 1. Goal and scope

A shopper can return all or part of a delivered order within the return window of the destination country, choosing lines, quantities and a reason. Staff approve or reject the request, then record what arrived and in what condition. The shop refunds exactly what is owed through the payment provider: the line price minus its share of the coupon discount, plus its share of tax, plus shipping once the whole order is back. It puts resellable units back in stock and tells the shopper at each step. A refund can never exceed what was paid, even with retries, races or partial returns.

Out of scope:

- exchanges and replacements;
- store credit and gift cards;
- carrier integration (the return label is a stub);
- returns of orders that weren't delivered (cancel those, feature 10);
- restocking fees;
- claw-back of a coupon whose minimum order is no longer met after a partial return (the shopper keeps the discount);
- restoring a coupon use after a full return (open question 2);
- vendor self-service returns.

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Return window per country, as data | `countries.return_window_days`; deadline = `deliveries.delivered_at + days` of `orders.shipping_country` | `test_request_after_window_is_422`, `test_window_differs_by_country` |
| Request per item and quantity, with reasons | `return_items (line_no, quantity, reason)`; returnable = ordered − open requests − received | `test_cannot_return_more_than_ordered_across_two_requests` |
| Non-returnable products | `products.returnable` | `test_non_returnable_line_is_422` |
| Staff approval | `/api/staff/returns/:id/approve | reject`, roles `support` and `admin` (feature 18) | `test_customer_session_cannot_approve`, `test_reject_needs_reason` |
| Return label (stub) | `ReturnLabelProvider`, `StubLabelProvider`: RMA code and the warehouse | `test_label_has_rma_code_and_warehouse` |
| Receive and inspect | `received_quantity`, `resellable_quantity` per line | `test_receive_more_than_requested_is_422` |
| Refund through the provider, idempotent | `refunds` row with `idempotency_key = refund:<id>`; `PaymentProvider.refund(provider_ref, amount, currency, idempotency_key)` | `test_refund_retry_does_not_refund_twice` |
| Partial refunds never exceed what was paid | Cumulative shares (section 3, Python); `SUM(refunds) + new <= payments.amount` under `FOR UPDATE` on the payment | hypothesis `test_cumulative_refunds_never_exceed_total_and_equal_it_when_all_returned` |
| Coupon discount pro-rated | 27's `invoice_lines`: largest-remainder split of `discount_amount` over coupon-eligible lines, cumulative `credit_share` per unit | `test_discount_shares_sum_to_discount_on_full_return` |
| Tax and shipping rules | Per-line tax from `invoice_lines` (shipping line included), `credit_share` per unit; shipping and its tax refunded once, when every unit is back | `test_exclusive_tax_refund_adds_tax_share`, `test_shipping_refunded_only_on_full_return` |
| Restock resellable units | `UPDATE inventory SET on_hand = on_hand + n` + outbox `inventory.adjusted {delta}`, which the 10-checkout `stock` consumer applies to `stock:<productId>` | `test_resellable_units_restock_gate_once` |
| Credit note for invoices | `CreditNoteIssuer.issue(conn, return_id, refund_id)` in the refund transaction; no-op until feature 27; refund amounts come from 27's `invoice_lines` and `credit_share` (`shop/allocation.py`) | `test_credit_note_issuer_called_once_in_refund_transaction`, `test_refund_equals_credit_note_amounts` |
| Notifications and emails | Outbox `events:return` → `notify` and `email` groups | `test_return_approved_notifies_and_emails_once` |
| Frontend flow | Orders page "Return items", returns list, label page; staff console screens | Vitest and Playwright |

## 3. Data model

### PostgreSQL

Changes (added to `schema.sql` in issue 26/01):

```sql
-- countries: days after delivery during which a return can be requested (EU withdrawal right: 14)
return_window_days  smallint NOT NULL DEFAULT 14 CHECK (return_window_days BETWEEN 0 AND 365),
-- products
returnable          boolean NOT NULL DEFAULT true,

CREATE TABLE returns (
  id                      uuid PRIMARY KEY DEFAULT uuidv7(),
  code                    text NOT NULL UNIQUE CHECK (code ~ '^RET-[A-Z]{2}-[0-9]{8}$'),   -- shown to people: 'RET-DE-04817263'
  order_id                uuid NOT NULL REFERENCES orders (id),
  user_id                 uuid NOT NULL REFERENCES users (id),
  status                  text NOT NULL DEFAULT 'requested'
                          CHECK (status IN ('requested', 'approved', 'rejected', 'cancelled', 'expired', 'received', 'refunded')),
  currency                char(3) NOT NULL REFERENCES currencies (code),                   -- the order's currency
  comment                 text CHECK (length(comment) <= 1000),
  reject_reason           text CHECK (reject_reason IN ('outside_policy', 'not_eligible', 'fraud_suspected', 'other')),
  decided_by              text,                                                            -- staff uid (feature 18)
  received_by             text,
  label_carrier           text,
  label_tracking          text,
  arrive_by               timestamptz,                                                     -- approved returns expire after this
  refund_amount           bigint CHECK (refund_amount >= 0),                               -- set at receive, total paid back
  refund_tax_amount       bigint CHECK (refund_tax_amount >= 0),                           -- tax portion of refund_amount (credit note)
  refund_shipping_amount  bigint CHECK (refund_shipping_amount >= 0),
  idempotency_key         text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  decided_at              timestamptz,
  received_at             timestamptz,
  refunded_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  version                 bigint NOT NULL DEFAULT 1,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (id, order_id),                                                                   -- target of return_items' composite key
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK (status NOT IN ('approved', 'received', 'refunded') OR arrive_by IS NOT NULL),
  CHECK ((status IN ('received', 'refunded')) = (received_at IS NOT NULL)),
  CHECK ((status IN ('received', 'refunded')) = (refund_amount IS NOT NULL)),
  CHECK ((status = 'refunded') = (refunded_at IS NOT NULL)),
  CHECK (refund_tax_amount <= refund_amount AND refund_shipping_amount <= refund_amount)
);
CREATE INDEX returns_order_idx ON returns (order_id);
CREATE INDEX returns_user_idx ON returns (user_id, id DESC);
CREATE INDEX returns_status_idx ON returns (status, id);                                  -- staff queue
CREATE INDEX returns_arrive_by_idx ON returns (arrive_by) WHERE status = 'approved';

CREATE TABLE return_items (
  return_id            uuid NOT NULL,
  order_id             uuid NOT NULL,
  line_no              smallint NOT NULL,
  quantity             integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  reason               text NOT NULL CHECK (reason IN ('changed_mind', 'damaged', 'defective', 'wrong_item', 'not_as_described', 'arrived_late')),
  received_quantity    integer CHECK (received_quantity BETWEEN 0 AND quantity),
  resellable_quantity  integer CHECK (resellable_quantity BETWEEN 0 AND received_quantity),
  refund_amount        bigint CHECK (refund_amount >= 0),
  PRIMARY KEY (return_id, line_no),
  FOREIGN KEY (return_id, order_id) REFERENCES returns (id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (order_id, line_no) REFERENCES order_items (order_id, line_no)
);
CREATE INDEX return_items_order_line_idx ON return_items (order_id, line_no);

CREATE TABLE refunds (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  order_id             uuid NOT NULL REFERENCES orders (id),
  payment_id           uuid NOT NULL REFERENCES payments (id),
  return_id            uuid UNIQUE REFERENCES returns (id),          -- one refund per return; a failed one is retried in place
  amount               bigint NOT NULL CHECK (amount > 0),
  currency             char(3) NOT NULL REFERENCES currencies (code),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  idempotency_key      text NOT NULL UNIQUE,                         -- 'refund:<id>', sent to the provider
  provider_refund_ref  text,
  attempts             smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
  last_error           text CHECK (length(last_error) <= 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'succeeded') = (provider_refund_ref IS NOT NULL))
);
CREATE INDEX refunds_payment_idx ON refunds (payment_id);
CREATE INDEX refunds_order_idx ON refunds (order_id);
CREATE INDEX refunds_open_idx ON refunds (created_at) WHERE status = 'pending';
```

`outbox.aggregate` gains `'return'`, which gives a new outbox stream `events:return`. The ID domains (conventions section 4) gain `return` and `refund`.

Return windows at launch (`reference-data.sql`):

| Countries | Days |
|-----------|------|
| `DE`, `FR` | 14 (the EU 14-day right of withdrawal) |
| `MX` | 30 |
| `IN` | 7 |
| `JP` | 14 |
| `GB`, `US`, `CA`, `AU`, `SG`, `AE` (disabled) | 30, 30, 30, 30, 14, 14 |

`ref-sync` (17/01) copies the column into `ref:countries`, so the storefront can show the policy.

Main statements:

```sql
-- request: lock the order, check ownership, delivery and window
SELECT o.id, o.currency, o.shipping_country, d.delivered_at, c.return_window_days
FROM shop.orders o JOIN shop.deliveries d ON d.order_id = o.id JOIN shop.countries c ON c.code = o.shipping_country
WHERE o.id = %s AND o.user_id = %s AND o.status = 'delivered'
FOR UPDATE OF o;

-- returnable quantity per line (same transaction, after the lock)
SELECT oi.line_no, oi.quantity, p.returnable,
       oi.quantity - COALESCE(SUM(CASE WHEN r.status IN ('requested', 'approved') THEN ri.quantity
                                       WHEN r.status IN ('received', 'refunded') THEN ri.received_quantity
                                       ELSE 0 END), 0) AS returnable_quantity
FROM shop.order_items oi
JOIN shop.products p ON p.id = oi.product_id
LEFT JOIN shop.return_items ri ON ri.order_id = oi.order_id AND ri.line_no = oi.line_no
LEFT JOIN shop.returns r ON r.id = ri.return_id
WHERE oi.order_id = %s
GROUP BY oi.line_no, oi.quantity, p.returnable;

-- state moves: every arrow is a conditional UPDATE plus an outbox row
UPDATE shop.returns SET status = 'approved', decided_by = %s, decided_at = now(), arrive_by = now() + interval '30 days'
WHERE id = %s AND status = 'requested' RETURNING version, order_id, user_id;

-- refund cap, under the payment lock
SELECT p.id, p.provider, p.provider_ref, p.amount, p.currency,
       p.amount - COALESCE((SELECT SUM(f.amount) FROM shop.refunds f
                             WHERE f.payment_id = p.id AND f.status <> 'failed'), 0) AS refundable
FROM shop.payments p WHERE p.order_id = %s AND p.status = 'captured' FOR UPDATE;
```

The order keeps status `delivered`. Returns don't change the order state machine of 10-checkout, so features 04, 08 and 13 need no new order status.

### Valkey (`valkey-state`)

Returns are low-volume business data, and PostgreSQL row locks decide every race, so this feature adds almost nothing to Valkey:

| Key | Command | Reply |
|-----|---------|-------|
| `events:return` | relay: `XADD events:return MAXLEN ~ 1000000 * ...` (outbox stream, ADR 0006) | entry ID |
| `order:<uuid>` | projector on `return.*`: reads every return of the order from PostgreSQL, then `JSON.SET order:<uuid> $.returns '[{"id":"return:...","code":"RET-DE-04817263","status":"approved"}]'` | `OK` |
| `stock:<productId>` | unchanged path: `inventory.adjusted {delta}` → `stock` consumer → `INCREX stock:<p> BYINT <delta> LBOUND 0` after `SET dedupe:stock:<outboxId> 1 NX EX 604800` (10-checkout section 6) | `[v, delta]` |
| `notifications:<userId>` | `notify` group on `events:return`: `XADD ... MAXLEN ~ 200 * kind return.approved payload <json>` (00-platform) | entry ID |
| `jobs:payments` | `XADD jobs:payments MAXLEN ~ 100000 * kind refund refundId <uuid>` (queue from 10-checkout) | entry ID |
| `lock:job:returns-sweep` | `SET lock:job:returns-sweep <owner> NX PX 120000` | `OK` / nil |

The projector rebuilds the whole `$.returns` array from PostgreSQL on every return event. Out-of-order delivery is therefore harmless, and the array needs no version guard of its own. The order document still holds no address.

### Python (refund amounts, `features/returns/amounts.py`)

A refund and its credit note (feature 27) must agree to the minor unit, and 27 rejects a mismatch (`credit_note_mismatch`). So the refund is **not** computed separately. It is built from the same line split and the same cumulative-floor function that 27 uses for credit notes ([27-invoices](27-invoices.md) sections 3.3 and 3.4):

- `invoice_lines` splits the order discount over the coupon-eligible lines and the order tax over every line after discount plus shipping;
- `credit_share` gives the cumulative-floor share of a line's discount or tax for `qty` more units.

The three functions (`allocate`, `invoice_lines`, `credit_share`) live once in `backend/src/shop/allocation.py`, a pure module with no feature dependency. Whichever of 26/01 and 27/02 lands first creates it, and both features import it, so neither issue depends on the other and the rounding can't diverge.

All amounts are integers in the order's minor unit (conventions section 5). Lines are refunded by `received_quantity`, not the requested quantity.

```python
from shop.allocation import credit_share, invoice_lines      # shared with feature 27; one implementation


@dataclass(frozen=True)
class OrderAmounts:
    lines: list[tuple[int, int, int]]   # (line_no, quantity, unit_price_amount) from order_items
    eligible: set[int]                  # coupon-eligible line_no: the same input 27 uses (feature 03 rule)
    discount: int
    shipping: int
    tax: int
    tax_inclusive: bool


@dataclass(frozen=True)
class RefundAmounts:
    amount: int                          # returns.refund_amount: what the provider pays back
    tax: int                             # returns.refund_tax_amount: the credit note's tax
    shipping: int                        # returns.refund_shipping_amount (shipping net; its tax is in `tax`)
    lines: list[tuple[int, int, int, int]]   # (line_no, qty, refund_amount, tax) -> return_items.refund_amount


def refund_for(order: OrderAmounts, before: dict[int, int], now: dict[int, int]) -> RefundAmounts:
    """before: units of each line already refunded by earlier returns; now: units received in this return."""
    rows, ship_tax = invoice_lines(order.lines, order.discount, order.shipping, order.tax, order.eligible)
    lines, total, tax_total = [], 0, 0
    for (ln, qty, unit), (_, _amount, disc, tax) in zip(order.lines, rows):
        q = now.get(ln, 0)
        if q == 0:
            continue
        b = before.get(ln, 0)
        d = credit_share(disc, qty, b, q)     # raises credit_exceeds_invoice past the ordered quantity
        t = credit_share(tax, qty, b, q)
        line_refund = unit * q - d + (0 if order.tax_inclusive else t)
        lines.append((ln, q, line_refund, t))
        total += line_refund
        tax_total += t
    back_before = all(before.get(ln, 0) == qty for ln, qty, _ in order.lines)
    back_after = all(before.get(ln, 0) + now.get(ln, 0) == qty for ln, qty, _ in order.lines)
    shipping = order.shipping if back_after and not back_before else 0    # credited whole or not at all (27 section 3.4)
    if shipping:
        total += shipping + (0 if order.tax_inclusive else ship_tax)
        tax_total += ship_tax
    return RefundAmounts(total, tax_total, shipping, lines)
```

Properties checked with hypothesis, for any order and any sequence of partial returns:

- the running sum never exceeds `total_amount`;
- the sum equals `total_amount` once every unit is back;
- the tax portions sum to `tax_amount`;
- shipping is refunded once;
- each step's `amount` and `tax` equal what `issue_credit_note` computes for the same lines and shipping flag (`test_refund_equals_credit_note_amounts`, with 27's function, or the shared module alone before 27 exists).

A return whose refund is 0 (fully discounted lines) writes no `refunds` row and no credit note.

## 4. API

Shopper endpoints (session, CSRF on unsafe methods; rule `/api/returns/`, 0 anonymous and 20 authenticated per minute):

| Method | Path | Request | Response | Errors |
|--------|------|---------|----------|--------|
| GET | `/api/orders/:id/returnable` | | `{"returnableUntil": "...Z", "windowDays": 14, "lines": [{"lineNo", "productId", "name", "quantity", "returnableQuantity", "returnable", "unitPrice": {amount, currency}}], "reasons": [...]}` | `404 order_not_found`, `409 order_not_delivered` |
| POST | `/api/returns` | header `Idempotency-Key`; `{"orderId", "items": [{"lineNo", "quantity", "reason"}], "comment"?}` | `201` return; the same key and body → `200` with the same return | `400 validation_error`, `404 order_not_found`, `409 order_not_delivered`, `422 return_window_closed` (`details.returnableUntil`), `422 product_not_returnable` (`details.lineNo`), `422 quantity_exceeds_returnable` (`details.lineNo`, `details.returnableQuantity`), `422 idempotency_key_reused` |
| GET | `/api/returns` | `?cursor&limit` | `{"items": [return], "nextCursor"}`, newest first (keyset on `returns_user_idx`) | |
| GET | `/api/returns/:id` | | return with `items`, `status`, `refund` `{amount, currency}` once received, `timeline` | `404 return_not_found` (also for another user's return) |
| POST | `/api/returns/:id/cancel` | | `200` return (`cancelled`) | `409 return_state_conflict` (not `requested` or `approved`) |
| GET | `/api/returns/:id/label` | | `{"code", "carrier": "self", "tracking": null, "shipTo": {"warehouseCode", "warehouseName", "country"}, "items": [...], "instructions"}` | `409 return_not_approved` |

Staff endpoints (staff session from feature 18, `X-CSRF-Token`, roles `support` and `admin`; `admin` only for `retry-refund`):

| Method | Path | Request | Response | Errors |
|--------|------|---------|----------|--------|
| GET | `/api/staff/returns` | `?status=requested&cursor&limit` | page of returns with order code, item count, age | `401`, `403 forbidden` |
| GET | `/api/staff/returns/:id` | | return with order lines, payment method and refund state; no shopper address | `404` |
| POST | `/api/staff/returns/:id/approve` | | `200` (`approved`, label created) | `409 return_state_conflict` |
| POST | `/api/staff/returns/:id/reject` | `{"reason", "note"?}` | `200` (`rejected`) | `400 validation_error`, `409` |
| POST | `/api/staff/returns/:id/receive` | `{"items": [{"lineNo", "receivedQuantity", "resellableQuantity"}]}` | `200` (`received`, refund queued) with the computed refund | `422 quantity_exceeds_requested`, `409` |
| POST | `/api/staff/returns/:id/retry-refund` | | `202` | `409 refund_not_failed` |

The order response of 10-checkout (`GET /api/orders/:id`) gains `returns: [{id, code, status}]` and `returnableUntil` (null when not delivered).

Errors use the HACKATHON format. IDs use the `return:<uuid>` domain.

## 5. Flows

### 5.1 State machine

```mermaid
stateDiagram-v2
  [*] --> requested: POST /api/returns
  requested --> approved: staff approve (label created, arrive_by = now + 30 d)
  requested --> rejected: staff reject (reason)
  requested --> cancelled: shopper cancel
  approved --> cancelled: shopper cancel
  approved --> expired: returns-sweep after arrive_by
  approved --> received: staff receive (quantities, restock, refund row pending)
  received --> refunded: provider refund succeeded (credit note)
  refunded --> [*]
```

Each arrow is `UPDATE returns SET status = '<to>' ... WHERE id = %s AND status = '<from>' RETURNING version`, plus an outbox row `return.<to>` with `{"returnId", "orderId", "userId", "status"}` (bare UUIDs) in the same transaction. A losing concurrent move gets no row and answers `409 return_state_conflict`.

### 5.2 Receive and refund

```mermaid
sequenceDiagram
  autonumber
  participant S as Staff console
  participant A as api
  participant P as PostgreSQL
  participant J as jobs worker
  participant M as PaymentProvider
  S->>A: POST /api/staff/returns/:id/receive items
  A->>P: BEGIN, SELECT order FOR UPDATE, SELECT return (approved)
  A->>P: UPDATE return_items received and resellable, then compute refund_for(before, now)
  A->>P: UPDATE inventory on_hand + resellable, outbox inventory.adjusted per product
  A->>P: SELECT payment FOR UPDATE, check refund <= refundable
  A->>P: INSERT refunds pending, UPDATE returns received, outbox return.received, COMMIT
  A->>J: XADD jobs:payments kind refund refundId
  A-->>S: 200 received, refund amount
  J->>P: UPDATE refunds SET attempts + 1 WHERE status pending RETURNING
  J->>M: refund(provider_ref, amount, currency, idempotency_key refund:id)
  alt succeeded
    J->>P: BEGIN, UPDATE refunds succeeded, UPDATE returns refunded
    J->>P: CreditNoteIssuer.issue(conn, return_id, refund_id), outbox return.refunded, COMMIT
  else transient error
    J->>J: retry with backoff (jobs:delayed), after 5: refunds failed, alert
  end
```

`PaymentProvider.refund` gains an amount and an idempotency key. 17/05 and 10-checkout section 5.2 change from `refund(provider_ref)` to:

```python
class PaymentProvider(Protocol):
    def refund(self, provider_ref: str, amount: int | None = None, currency: str | None = None,
               idempotency_key: str | None = None) -> RefundResult: ...   # None amount = full refund (late payments)
```

The mock provider:

- keeps refunds per `idempotency_key`; a repeat returns the same `RefundResult(refund_ref, status)`;
- rejects an amount above the captured amount minus earlier refunds;
- supports `tok_refund_fail` to test failures.

When the sum of succeeded refunds equals `payments.amount`, the same transaction sets `payments.status = 'refunded'`.

A zero refund happens when a fully discounted order or `received_quantity = 0` leaves nothing to pay back. Then no `refunds` row is written, and the return moves `received → refunded` in the receive transaction.

### 5.3 Credit note hook

```python
class CreditNoteIssuer(Protocol):
    def issue(self, conn, return_id: str, refund_id: str) -> str | None: ...    # credit note display number, or None


class NullCreditNoteIssuer:
    def issue(self, conn, return_id: str, refund_id: str) -> str | None:
        return None
```

The refund-succeeded transaction calls `credit_notes.issue(conn, return_id, refund_id)` before its commit. A credit note number is therefore allocated only if the refund is recorded, and both happen together. `returns.service` resolves the issuer from `app.extensions["credit_notes"]` and defaults to `NullCreditNoteIssuer`.

Feature 27 registers `ReturnsCreditNoteIssuer`. It credits the return's `return_items` (`line_no`, `received_quantity`) and the shipping flag (`refund_shipping_amount > 0`) with `refund_ref = "refund:<refundId>"`, which reuses the `refund` ID domain of 27 and the `refunds.idempotency_key` of this feature. It then checks that the credit note equals `refund_amount` and `refund_tax_amount`.

- A mismatch raises `credit_note_mismatch`. That rolls back the refund-succeeded transaction: the provider has refunded, but the refund row stays `pending`. The job retries, the provider returns the same refund for the same idempotency key, and after 5 attempts the refund is marked `failed` and an alert fires.
- Because section 3 uses 27's own functions, a mismatch means a bug or a hand edit, never rounding.

## 6. Consistency, concurrency and failure modes

| Failure or race | Behaviour |
|-----------------|-----------|
| Two requests for the same lines at once | Both lock the order row (`FOR UPDATE OF o`); the second sees the first's quantities and gets `422 quantity_exceeds_returnable` |
| Double click on submit | `Idempotency-Key` plus `UNIQUE (user_id, idempotency_key)`. The same body returns the same return; a different body is `422 idempotency_key_reused` (sha256 of the body is kept in the first response check) |
| Two staff receive the same return | Conditional `UPDATE ... WHERE status = 'approved'`; one wins, the other gets `409` |
| Crash after the receive commit, before `XADD jobs:payments` | `returns-sweep` (every 10 min) enqueues `refunds` that are `pending`, older than 10 min and have fewer than 5 attempts |
| Provider times out after refunding | The retry sends the same `idempotency_key`, so the provider returns the earlier refund and nothing is paid twice |
| Provider rejects permanently | `refunds.status = 'failed'`, metric and alert; the return stays `received`; an admin uses `retry-refund` after fixing the cause (it resets the row to `pending`, same key) |
| Refund would exceed the payment | The cap check under the payment lock fails, and the receive transaction rolls back with `409 refund_exceeds_payment`. This should be impossible by section 3's math; it guards against data fixes done by hand |
| Late-payment refund (10-checkout) and a return refund on one payment | Both lock the payment row; a late payment never reaches `delivered`, so the two can't overlap in practice |
| Restock event delivered twice | `dedupe:stock:<outboxId>` (10-checkout) |
| Gate drift after restock | The stock reconciler repairs `stock:<productId>` from `on_hand - reserved` |
| Approved return never arrives | `returns-sweep` moves it to `expired` after `arrive_by` and frees the quantity |
| Product archived after the order | Return still allowed if `returnable`; restock still increments `on_hand` |
| `valkey-state` down | Requests and staff actions still commit in PostgreSQL. The relay publishes the outbox rows later, and the refund job is enqueued by the sweep. Shoppers see their returns from PostgreSQL (`GET /api/returns` doesn't read Valkey) |

## 7. Security

- A shopper sees and acts only on their own returns. Another user's return or order is `404`, not `403`.
- Staff endpoints need a staff session (feature 18). `support` can approve, reject and receive. `retry-refund` is `admin` only, because it moves money again.
- The amounts are never taken from the client. The server computes the refund from PostgreSQL, and the staff request carries quantities only.
- `comment` and reject `note` are free text: trimmed, at most 1000 characters, NFC, stored but never logged, and escaped in every UI.
- The label endpoint reveals the warehouse code, name and country (business data) and no shopper data. The staff view shows the order lines and payment method, not the shipping address. The address is not needed to inspect a parcel, and the RMA code identifies it.
- Rate limits: `/api/returns/` 20 per minute per user. Staff routes are under the `/api/staff/` rule of feature 18.
- Abuse: fraud signals (many returns per user, high value) are out of scope. `reject_reason = 'fraud_suspected'` records the decision, and metrics give the rate per reason.

## 8. Observability

- Metrics:
  - `returns_requested_total{reason}`;
  - `returns_decided_total{decision="approved|rejected"}`;
  - `returns_received_total`;
  - `returns_expired_total`;
  - `refunds_total{result="succeeded|failed|retried"}`;
  - `refund_amount_total{currency}` (minor units; feature 08 can subtract it from revenue);
  - `return_restocked_units_total`;
  - `returns_open` gauge by status (business collector, feature 08);
  - `refund_duration_seconds` (histogram, receive to refunded).
- Alerts: any `refunds{status="failed"}`; `pending` refunds older than 1 h; `returns_open{status="requested"}` older than 48 h (staff backlog).
- Logs: `return.requested`, `return.approved`, `return.rejected`, `return.received`, `refund.succeeded`, `refund.failed`, with `returnId`, `orderId`, `refundId`, amounts, `staffUid` hash and `traceId`. No comment text and no address.
- Spans: `returns.receive`, `payments.refund`.

## 9. Test plan (TDD)

1. Unit `amounts.py` (on the shared `shop/allocation.py`): `test_discount_shares_sum_to_discount_on_full_return`, `test_ineligible_lines_get_no_discount`, `test_refund_equals_credit_note_amounts`, `test_single_unit_refund_inclusive_tax`, `test_exclusive_tax_refund_adds_tax_share`, `test_shipping_refunded_only_on_full_return`, `test_zero_value_order_refunds_zero`. hypothesis `test_cumulative_refunds_never_exceed_total_and_equal_it_when_all_returned`, over random lines and coupon eligibility, discount ≤ the eligible subtotal, shipping, inclusive or exclusive tax, currencies with 0, 2 and 3 decimals, and random split sequences. Check every total against the `orders` `CHECK` formula.
2. Migration: the new tables and columns apply. `return_items` rejects `resellable_quantity > received_quantity` and a `line_no` that is not in the order. `refunds` rejects `succeeded` without `provider_refund_ref`. `returns` rejects `rejected` without a reason.
3. Contract (shopper): every endpoint and error code in section 4; `test_request_after_window_is_422`; `test_window_differs_by_country` (`IN` 7 days, `MX` 30); `test_non_returnable_line_is_422`; `test_cannot_return_more_than_ordered_across_two_requests`; `test_other_users_return_is_404`; `test_idempotent_request_replay`.
4. Concurrency: `test_parallel_requests_for_last_unit_one_wins` (10 threads); `test_parallel_receive_one_wins`.
5. Contract (staff): `test_customer_session_cannot_approve`, `test_support_cannot_retry_refund`, `test_reject_needs_reason`, `test_receive_more_than_requested_is_422`.
6. Integration refund: `test_refund_retry_does_not_refund_twice` (provider times out after recording), `test_failed_refund_then_admin_retry_succeeds`, `test_full_return_marks_payment_refunded`, `test_refund_cap_blocks_hand_edited_overrefund`, `test_sweep_enqueues_lost_refund_job`.
7. Integration stock: `test_resellable_units_restock_gate_once`, `test_damaged_units_do_not_restock`.
8. Integration hook: `test_credit_note_issuer_called_once_in_refund_transaction`, `test_issuer_failure_rolls_back_refund_record_and_retries`, `test_credit_note_mismatch_keeps_refund_pending_and_alerts`.
9. Integration events: `test_order_read_model_lists_returns`, `test_return_approved_notifies_and_emails_once`, `test_expired_return_frees_quantity`.
10. Frontend (Vitest): `ReturnRequestForm.test.jsx`, `ReturnsList.test.jsx`, `ReturnLabel.test.jsx`, staff `ReturnsQueue.test.jsx` and `ReceiveReturn.test.jsx`, against mock and API adapters.
11. End-to-end (Playwright): deliver an order → request a return of 1 of 2 units → staff approve → receive as resellable → refund visible on the order, notification shown, email in Mailpit, `stock:<productId>` up by 1.

## 10. Issue breakdown

- [`26-returns/01`](../../issues/26-returns/01-policy-schema-and-refund-math.md) Return windows, schema and refund amounts
- [`26-returns/02`](../../issues/26-returns/02-return-requests.md) Shopper return requests, cancel, label stub, order read model
- [`26-returns/03`](../../issues/26-returns/03-partial-refunds-provider.md) Partial, idempotent refunds through `PaymentProvider`
- [`26-returns/04`](../../issues/26-returns/04-staff-review-and-receive.md) Staff approve, reject, receive, restock, refund, credit-note hook, `returns-sweep`
- [`26-returns/05`](../../issues/26-returns/05-return-notifications-and-emails.md) Return notifications and emails
- [`26-returns/06`](../../issues/26-returns/06-frontend-shopper-returns.md) Storefront returns flow on the orders page
- [`26-returns/07`](../../issues/26-returns/07-staff-console-returns.md) Staff console returns screens

## 11. Open questions

1. Should a return of a `changed_mind` item deduct the return shipping cost? v1 deducts nothing because the label is a stub. A real carrier label would add `return_shipping_amount` per country.
2. After a full return, should the coupon redemption and `coupon_uses:<CODE>` be released, so the shopper can use the coupon again? v1 keeps them used.
3. Auto-approval for low-value `damaged` or `wrong_item` claims, to cut staff work.
