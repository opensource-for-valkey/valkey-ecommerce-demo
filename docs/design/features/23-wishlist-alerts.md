# 23. Wishlist, back-in-stock and price-drop alerts

> Not a HACKATHON.md challenge: completes the shop (milestone M6). Depends on: 00-platform (outbox, job queue, notifications), 01-auth, 02-catalog (cards, `viewer_price`), 03-cart-coupons (guest cookie and merge), 10-checkout (`stock:<productId>`, `inventory.adjusted`), 12-rate-limiting, 17-global-commerce (currency, export and deletion), 19-storefront-api (adapters), 25-email (e-mail delivery).

## 1. Goal and scope

Shoppers keep a wishlist on the server: signed in, it follows them across devices; as a guest, it lives behind the guest cookie and merges into the account on sign-in, like the guest cart. On any wishlist item a signed-in shopper can ask for two alerts:

- **Back in stock**: one alert when an out-of-stock product is restocked.
- **Price drop**: an alert when the seller lowers the price to or below a target the shopper set in their own currency.

Alerts arrive as notifications (the stream and SSE of 00-platform, listed by `GET /api/notifications`) and, when the shopper's notification preference is on, by e-mail through 25-email.

Like the cart (conventions section 3), the wishlist and alert subscriptions are Valkey state on `valkey-state` (AOF `everysec`, `noeviction`): they are the shopper's lists, not business facts, and an RPO of one second is accepted. Fired alerts are durable: they are `notifications` rows in PostgreSQL.

Out of scope:

- Shared or public wishlists, several named lists, notes on items.
- Alerts for guests (an alert needs somewhere to arrive).
- Alerts caused by exchange-rate moves (section 5.3: only a seller's price change fires a price alert).
- Back-in-stock from a cancelled checkout releasing units or from the stock reconciler (they emit no `inventory.adjusted`; open question 1).
- Feeding wishlist adds into recommendations (feature 13 could read `wishlist:` later, behind `personalization` consent).

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Server-side wishlist for signed-in shoppers | `wishlist:user:<uuid>` sorted set, `GET/PUT/DELETE /api/wishlist*` | `test_wishlist_follows_the_user_across_sessions` |
| Guest wishlist merges on sign-in | `wishlist:guest:<id>` from `__Host-guest`; `wishlist_merge.lua` called by login and register next to `cart_merge.lua` | `test_login_merges_guest_wishlist`, `test_merge_keeps_200_newest`, `test_merge_twice_is_a_no_op` |
| Back-in-stock alert | `alerts:stock:<productId>` set; consumer group `alerts` on `events:inventory` fires on `inventory.adjusted` with `delta > 0` when `stock:<productId>` is above 0 | `test_restock_fires_back_in_stock_once` |
| Price-drop alert with a target in the viewer's currency, converted fairly | `alerts:price:<productId>` hash with the target `{amount, currency}` and the seller's reference price; group `alerts` on `events:product` compares `viewer_price()` (feature 02) with the target and fires only when the seller's own price fell | `test_price_cut_below_target_fires`, `test_fx_move_alone_never_fires`, `test_override_price_is_compared_in_its_currency` |
| One alert per change | Per-recipient dedupe `dedupe:alerts:<outboxId>:<userId>`; back-in-stock subscriptions are one-shot; the price reference moves with every change | `test_duplicate_event_sends_nothing_twice`, `test_second_cut_below_target_fires_again` |
| Delivered as notification and e-mail | `notifications` row + `notify()` (00-platform), `jobs:email` job of 25-email | `test_alert_creates_notification_and_sse_message`, `test_alert_email_respects_preference` |
| Privacy | Export keys `wishlist`, `alerts`; deletion removes both sides of every subscription | `test_export_contains_wishlist_and_alerts`, `test_deletion_removes_wishlist_and_alerts` |
| Frontend wishlist page on the API | `wishlist` adapter (19 pattern), `WishListSection.jsx`, alert controls | `wishlist.contract.test.js`, `WishListSection.test.jsx` |

## 3. Data model

### PostgreSQL

No new tables. The feature reads `products` (status, `price_amount`, `currency`), `product_prices` (overrides), `inventory` (through the `stock:` gate) and `users` (`locale`, `currency`, `preferences.notifications`), and inserts `notifications` rows with `kind` `alert.back_in_stock` or `alert.price_drop`.

### Valkey (`valkey-state`)

| Key | Type | Content | TTL |
|-----|------|---------|-----|
| `wishlist:<ownerId>` | Sorted set; `ownerId` is `user:<uuid>` or `guest:<id>` (as `cart:`) | member `product:<uuid>`, score = time added (Unix ms); at most 200 members | none for users; 30 days for guests, refreshed on write |
| `alerts:stock:<productId>` | Set | `user:<uuid>` waiting for a restock | none |
| `alerts:price:<productId>` | Hash | field `user:<uuid>`, value JSON `{"target": {"amount", "currency"}, "refBase": <products.price_amount>, "refOverride": <override amount in the target currency or null>, "createdAt"}` | none |
| `alerts:user:<userId>` | Hash | field `stock:<productId>` or `price:<productId>`, value = createdAt; the user's side, for listing, the cap of 50 and deletion | none |

`alerts:*` keys exist only for signed-in users. Removing a wishlist item removes its alerts in the same script.

Commands not in conventions section 7 (`ZADD ... NX`, `ZSCORE`, `ZREM`, `ZCARD`, `ZREVRANGE`, `ZUNIONSTORE`, `ZREMRANGEBYRANK`, `SADD`, `SREM`, `SSCAN`, `HSET`, `HDEL`, `HGET`, `HSCAN`, `HGETALL`) are standard Valkey commands; their replies are asserted in the wrapper integration tests of issues 01 and 02, not claimed as verified here. The forms from section 7 that this feature relies on: `SET ... NX EX` for dedupe keys, `XADD ... MAXLEN ~`, `XREADGROUP`/`XACKDEL ... ACKED` for the consumer group, GLIDE `Script` + `invoke_script` with every key in `KEYS`, and `custom_command` arguments as `str`.

`platform/scripts/wishlist_add.lua`:

```lua
-- KEYS[1] = wishlist:<ownerId>; ARGV[1] = product:<uuid>, ARGV[2] = now ms, ARGV[3] = ttl seconds ('0' for users)
if server.call('ZSCORE', KEYS[1], ARGV[1]) then return 0 end          -- already there: keep its date
if server.call('ZCARD', KEYS[1]) >= 200 then return -1 end            -- 409 wishlist_full
server.call('ZADD', KEYS[1], ARGV[2], ARGV[1])
if ARGV[3] ~= '0' then server.call('EXPIRE', KEYS[1], ARGV[3]) end
return 1
```

`platform/scripts/wishlist_remove.lua` (removes the item and its alerts):

```lua
-- KEYS[1] = wishlist:<ownerId>, KEYS[2] = alerts:stock:<p>, KEYS[3] = alerts:price:<p>, KEYS[4] = alerts:user:<u>
-- ARGV[1] = product:<uuid>, ARGV[2] = user:<uuid> ('' for a guest), ARGV[3] = bare product uuid
local n = server.call('ZREM', KEYS[1], ARGV[1])
if ARGV[2] ~= '' then
  server.call('SREM', KEYS[2], ARGV[2])
  server.call('HDEL', KEYS[3], ARGV[2])
  server.call('HDEL', KEYS[4], 'stock:' .. ARGV[3], 'price:' .. ARGV[3])
end
return n
```

`platform/scripts/alert_set.lua` writes both sides of a subscription; `alert_fire_stock.lua` removes a fired back-in-stock subscription from both sides and returns `1` only to the caller that removed it.

`platform/scripts/wishlist_merge.lua`:

```lua
-- KEYS[1] = wishlist:user:<uuid>, KEYS[2] = wishlist:guest:<id>
if server.call('EXISTS', KEYS[2]) == 0 then return 0 end
server.call('ZUNIONSTORE', KEYS[1], 2, KEYS[1], KEYS[2], 'AGGREGATE', 'MIN')   -- earliest added date wins
server.call('ZREMRANGEBYRANK', KEYS[1], 0, -201)                              -- keep the 200 newest
server.call('DEL', KEYS[2])
return server.call('ZCARD', KEYS[1])
```

`ZUNIONSTORE` of a missing user key with the guest key creates the user key; the user key has no TTL, so it does not inherit the guest's 30 days.

Cluster mode: `wishlist_remove.lua`, `alert_set.lua` and `alert_fire_stock.lua` touch keys of one user and one product, and `wishlist_merge.lua` two owners; none can share a hash tag. In cluster mode they become separate idempotent calls with the product side written first (a stale user-side field is cleaned by the next list read). v1 is standalone.

## 4. API

Item JSON: `{product: card (feature 02, viewer's currency and locale, with inventory.quantity), addedAt, alerts: {backInStock: bool, priceBelow: {amount, currency} | null}}`. A product that is no longer `active` is returned with `product.status` and `available: false` so the page can say "No longer available".

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/wishlist` | optional (guest cookie) | `limit` 1..100 (default 50), `cursor` (keyset on `[addedAt, productId]`) | `200 {"items": [...], "nextCursor", "count"}` | `400 invalid_cursor` |
| GET | `/api/wishlist/ids` | optional | | `200 {"ids": ["product:..."]}` (≤ 200, for the hearts on product cards) | |
| PUT | `/api/wishlist/:productId` | optional, CSRF with a session | | `200 {"added": true\|false, "count"}`; sets `__Host-guest` for a new guest | `400 invalid_id`, `404 product_not_found` (not `active`), `409 wishlist_full` (`details.max` 200), `403 csrf_failed`, `429` |
| DELETE | `/api/wishlist/:productId` | optional, CSRF with a session | | `200 {"removed": true\|false, "count"}` | `400 invalid_id` |
| PUT | `/api/wishlist/:productId/alerts` | session, CSRF | `{"backInStock": bool, "priceBelow": {"amount", "currency"} \| null}` | `200` item | `401`, `404 not_in_wishlist`, `409 product_in_stock` (back-in-stock asked while `stock:` > 0), `422 target_not_below_price` (`details.current`), `422 currency_not_offered`, `422 validation_error`, `409 alerts_limit` (`details.max` 50) |
| GET | `/api/alerts` | session | | `200 {"items": [{productId, kind, target?, createdAt}]}` | `401` |

`priceBelow.currency` must be an offered currency (17/01); the target must be positive and below the product's current price in that currency (`viewer_price`, feature 02). The response quotes the current price so the page can suggest targets (for example 10 % below).

Rate limiting (12): new rule `('/api/wishlist', 30, 60, 60, 'fixed')`; `/api/alerts` falls under `/api`.

## 5. Flows

### 5.1 Guest wishlist merge

`POST /api/auth/login` and `POST /api/auth/register` (feature 01) call `wishlist_merge.lua` right after `cart_merge.lua` when a valid `__Host-guest` cookie is present. Guest alerts don't exist, so nothing else moves.

### 5.2 Back in stock

```mermaid
sequenceDiagram
  autonumber
  participant Ops as Restock (admin)
  participant PG as PostgreSQL
  participant V as valkey-state
  participant A as alerts group (jobs)
  participant E as jobs:email (25-email)
  participant RT as realtime SSE
  Ops->>PG: UPDATE inventory on_hand + 20, outbox inventory.adjusted {delta: 20}, COMMIT
  Note over V: relay XADD events:inventory, then group stock applies INCREX stock:<p> BYINT 20 LBOUND 0
  A->>V: XREADGROUP GROUP alerts a-1 ... STREAMS events:inventory events:product > >
  A->>V: GET stock:<p> (above 0?)
  A->>V: SSCAN alerts:stock:<p> 0 COUNT 500
  loop each user:<u>
    A->>V: SET dedupe:alerts:<outboxId>:<u> 1 NX EX 604800
    A->>PG: INSERT notifications (alert.back_in_stock)
    A->>V: XADD notifications:<u> ..., PUBLISH notify:<u>
    V-->>RT: message (SSE to the open tab)
    A->>E: XADD jobs:email (template alert.back_in_stock), if preferences.notifications
    A->>V: EVALSHA alert_fire_stock (remove both sides)
  end
  A->>V: XACKDEL events:inventory alerts ACKED IDS 1 <entryId>
```

The `stock` group (feature 10) and the `alerts` group read the same entry independently, so `alerts` may see the event before `stock` applied the delta. When `GET stock:<p>` is still `0` (or missing), the consumer does not acknowledge; it re-reads the entry through `XAUTOCLAIM` after 60 s, at most 5 times, then acknowledges and logs `alerts.stock_not_visible`. A restock that is sold out again before the alert runs fires nothing; the subscription stays.

### 5.3 Price drop, converted fairly

On `product.updated` the consumer loads the product row and its overrides from PostgreSQL (not the read model, which may lag), reads `fx:rates`, and for each field of `alerts:price:<p>` (`HSCAN ... COUNT 500`):

```python
def price_alert_decision(alert: dict, base_amount: int, overrides: dict, quote) -> tuple[bool, dict]:
    """Fire only when the seller's own price fell and the quoted price meets the target.
    `quote(currency)` is feature 02's viewer_price() for this product: (amount, source)."""
    cur = alert["target"]["currency"]
    override = overrides.get(cur, {}).get("amount")
    if override is not None and alert["refOverride"] is not None:
        seller_cut = override < alert["refOverride"]
    elif override is not None:              # an override appeared: compare it with what the shopper saw before
        seller_cut = override < alert["seenAmount"]
    else:
        seller_cut = base_amount < alert["refBase"]
    amount, source = quote(cur)
    meets = source != "base" or cur == alert.get("baseCurrency")   # no fresh rate: can't compare, skip
    fire = seller_cut and meets and amount <= alert["target"]["amount"]
    new_ref = {**alert, "refBase": base_amount, "refOverride": override, "seenAmount": amount}
    return fire, new_ref
```

The reference moves on every product event, up or down. So a cut below the target fires once; a later rise and another cut fires again; an unrelated edit (a new description) fires nothing; and an exchange-rate move, which changes the quoted price without any product event, never fires. The shopper's target is compared in their own currency with the same conversion the shop uses everywhere (`viewer_price`, rounding once, ADR 0016). `seenAmount` (the quoted price at subscribe time or the last evaluation) and `baseCurrency` are stored with the alert by `alert_set.lua`.

A price alert stays active after firing; the shopper removes it or the wishlist item. An `archived` product drops all its alerts (both sides) without notifying.

### 5.4 Delivery of an alert

Like the `notify` group (00-platform section 5): per recipient `SET dedupe:alerts:<outboxId>:<userId> 1 NX EX 604800` (skip on nil), one transaction inserts the `notifications` row, then `notify()` appends to `notifications:<userId>` and publishes `notify:<userId>`. The e-mail is a `jobs:email` job of 25-email/01 with template `alert.back_in_stock` or `alert.price_drop`, the user's locale, the price in the target currency and a link that removes the alert; it is skipped when `users.preferences.notifications` is false. Alerts are requested by the shopper, so they are service messages, not marketing, and don't need `marketing` consent (17 section 5.7); the e-mail still carries the removal link.

## 6. Consistency, concurrency and failure modes

| Failure or race | Behaviour |
|-----------------|-----------|
| Consumer dies after the notification and before removing the stock subscription | Redelivery finds `dedupe:alerts:<outboxId>:<u>` and skips the notification; it still runs `alert_fire_stock.lua`, which is idempotent |
| Consumer dies after the dedupe key and before the PostgreSQL insert | That recipient misses this alert (the same at-most-once window as the `notify` group); the subscription is still there, so the next restock fires. Accepted |
| Two consumers handle the same restock (claim after idle) | Per-recipient dedupe keys; `alert_fire_stock.lua` returns `1` to one caller only |
| Shopper removes the item while an alert fires | `wishlist_remove.lua` and `alert_fire_stock.lua` are atomic; at most the in-flight alert is sent |
| Restock seen before the stock gate updated | Not acknowledged, retried via `XAUTOCLAIM` (section 5.2) |
| `valkey-state` loses the last second (AOF `everysec`) | The last wishlist or alert edit may be lost; fired alerts are in PostgreSQL |
| Large fan-out (10,000 waiting shoppers) | `SSCAN`/`HSCAN` in pages of 500; e-mails go through the queue; the stream entry is acknowledged after the last page. A crash restarts the scan; dedupe keys make the restart cheap |
| `fx:rates` stale or missing a currency | `viewer_price` returns the base price with source `base`; the decision skips that alert and keeps its old reference, so the next product change evaluates it again |
| `valkey-state` down | Wishlist and alerts `503 dependency_unavailable`; the page shows the last list from memory; the consumer waits and retries |

## 7. Security

- A guest wishlist belongs to the `__Host-guest` cookie value (validated with `^[A-Za-z0-9_-]{22}$`, feature 03); the API never shows the cookie value or another owner's list.
- Alerts are only for the signed-in owner; the removal link in e-mails carries a single-use token (25-email) rather than a session.
- Abuse: 200 items, 50 alerts, rate-limit rule, `404` for products that are not `active`.
- Notification payloads carry the product ID, name and price, nothing about other shoppers; logs carry the user ID and product ID, never e-mail addresses.
- Privacy (17/08): the export adds `wishlist` (`[{productId, addedAt}]`) and `alerts` (`[{productId, kind, target, createdAt}]`), read from Valkey. Deletion: the `privacy` consumer reads `HGETALL alerts:user:<u>`, runs `wishlist_remove.lua` for every product in `wishlist:user:<u>` and every field of `alerts:user:<u>`, then deletes `wishlist:user:<u>` and `alerts:user:<u>`; `valkey_keys_of` gains `wishlist:user:<u>` and `alerts:user:<u>` in `state_exact`, after the per-product cleanup. Guest wishlists expire with the cookie (30 days).

## 8. Observability

- Metrics: `wishlist_writes_total{action="add|remove|merge",owner="user|guest"}`, `wishlist_size` (histogram at write time), `alerts_subscriptions_total{kind}`, `alerts_fired_total{kind,channel="notification|email"}`, `alerts_skipped_total{reason="no_rate|dedupe|stock_not_visible|archived"}`, `alerts_fanout_seconds` (histogram per event), consumer lag of the `alerts` group (`XINFO GROUPS`, `lag + pending`, feature 08 collector).
- Logs: `alerts.fired` (`kind`, `productId`, `recipients`), `alerts.stock_not_visible`, `alerts.price_skipped` (`reason`).
- Traces: span `alerts.event` with children `alerts.recipient`; the outbox `traceparent` links it to the restock or price change.
- Alert: `alerts` group `lag + pending > 10000` for 10 minutes.

## 9. Test plan (TDD)

1. Unit `test_price_alert_decision`: base cut below target fires; base cut above target doesn't; FX-only change (same base, lower quote) doesn't; an override in the target currency is compared with `refOverride`; an override that appears below `seenAmount` fires; source `base` for a currency without a rate skips; a rise moves the reference up so the next cut fires (Hypothesis: never fires when `base_amount >= refBase` and no override changed).
2. Unit `test_wishlist_cursor_round_trip`.
3. Integration (wrappers) replies of the sorted-set, set and hash commands listed in section 3 on `valkey-bundle:9.2-alpine`.
4. Integration `wishlist_add.lua`: add, re-add keeps the date, the 201st is `-1`; guest key gets the TTL, user key none.
5. Integration `test_login_merges_guest_wishlist`, `test_merge_keeps_200_newest`, `test_merge_keeps_earliest_added_date`, `test_merge_twice_is_a_no_op`, `test_register_merges_guest_wishlist`.
6. Contract `/api/wishlist*`: every row of the API table; `test_wishlist_follows_the_user_across_sessions`; `test_archived_product_shows_unavailable`.
7. Contract `/api/wishlist/:id/alerts`: `409 product_in_stock`, `422 target_not_below_price` with `details.current`, `422 currency_not_offered`, `409 alerts_limit`, `401` for guests; removing the item removes both alert sides.
8. Integration (consumer) `test_restock_fires_back_in_stock_once`, `test_duplicate_event_sends_nothing_twice`, `test_restock_before_stock_gate_is_retried`, `test_sold_out_again_keeps_subscription`, `test_fanout_of_1200_subscribers_pages_and_completes`.
9. Integration (consumer) `test_price_cut_below_target_fires`, `test_fx_move_alone_never_fires` (`fx-sync` writes new rates, no product event, nothing fires; then a description edit, still nothing), `test_override_price_is_compared_in_its_currency`, `test_second_cut_below_target_fires_again`, `test_archived_product_drops_alerts_silently`.
10. Integration `test_alert_creates_notification_and_sse_message` (row in `notifications`, entry in `notifications:<u>`, message on `notify:<u>`), `test_alert_email_respects_preference` (a `jobs:email` entry only with `preferences.notifications` true).
11. Integration (privacy) `test_export_contains_wishlist_and_alerts`, `test_deletion_removes_wishlist_and_alerts` (no `user:<u>` member left in any `alerts:stock:`/`alerts:price:` key; second run deletes nothing).
12. Frontend `wishlist.contract.test.js` (mock and API), `WishListSection.test.jsx` (server list, unavailable items, move to cart, alert toggles with target input in the viewer's currency, `422` details shown), `WishlistHeart.test.jsx` (hearts from `/api/wishlist/ids`, optimistic toggle rolled back on error), `test_guest_wishlist_survives_sign_in` (component level with the API adapter).

## 10. Issue breakdown

- [`23-wishlist-alerts/01`](../../issues/23-wishlist-alerts/01-wishlist-api-and-guest-merge.md) Wishlist API on Valkey and the guest merge
- [`23-wishlist-alerts/02`](../../issues/23-wishlist-alerts/02-alert-subscriptions.md) Alert subscriptions: back in stock and price below a target
- [`23-wishlist-alerts/03`](../../issues/23-wishlist-alerts/03-back-in-stock-consumer.md) `alerts` consumer group: back-in-stock fan-out and notifications
- [`23-wishlist-alerts/04`](../../issues/23-wishlist-alerts/04-price-drop-evaluation.md) Price-drop evaluation on `product.updated`
- [`23-wishlist-alerts/05`](../../issues/23-wishlist-alerts/05-alert-emails-and-privacy.md) Alert e-mails and privacy hooks
- [`23-wishlist-alerts/06`](../../issues/23-wishlist-alerts/06-wishlist-page-on-the-api.md) Wishlist page, hearts and alert controls on the API

## 11. Open questions

1. Should units released by a cancelled or expired checkout (feature 10) also fire back-in-stock? They come back through PostgreSQL without an `inventory.adjusted` event. Adding an `inventory.released` event would cover it but makes alerts fire for stock that often sells again within minutes.
2. Should a fired back-in-stock alert re-arm automatically when the product sells out again? v1 is one-shot: the shopper asked once and was told once.
