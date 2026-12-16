---
title: "[Cart] Cart hash with cart_upsert.lua: add, update, remove, clear (qty 1-10, max 50 lines, 7-day TTL)"
labels: [backend, feature:cart-coupons, tdd, valkey]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/03-valkey-clients", "01-auth/02-sessions-and-csrf", "02-catalog/01-product-read-model", "04-trending/01-interaction-events-api", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context"]
estimate: 4
start: 2027-02-23
due: 2027-02-26
---
## Context

Feature doc `docs/design/features/03-cart-coupons.md` sections 3 and 4. `cart:<ownerId>` on `valkey-state`; checked writes go through `platform/scripts/cart_upsert.lua` (no `MULTI` on the shared GLIDE client). Product read model fields used: `$.price` (`{amount, currency, compareAt}`), `$.priceOverrides` (explicit prices per currency, `{}` when none), `$.categoryId`, `$.status` (feature 02). The cart has **one currency** (hash field `currency`, set by the first item); `price_lock` and every amount are minor units of it (ADR 0016, 17/02 and 17/03). The script takes the viewer's currency and the quoted unit price from the service; computing the quote and re-quoting a cart is issue 06. The script returns `{status, quantity, increase}`; when `increase > 0` the service calls feature 04's `interactions.record("add_to_cart", product_id, viewer_id)`, which appends one `add_to_cart` entry to `events:interaction` (fields `type productId categoryId viewerId ts`, the stream defined in feature 04).

## Tests to write first (red)

- [ ] Integration `cart_upsert.lua` (price `8999900`, currency `INR`): add 2 → `[1, 2, 2]` and `HGET currency` is `INR`; add 3 → `[1, 5, 3]` and the lock stays `8999900`; add 6 → `[-3, 5, 0]`; set 7 → `[1, 7, 2]`; set 3 → `[1, 3, -4]`; set 3 again → `[1, 3, 0]`; set missing → `[-1, 0, 0]`; 51st line → `[-2, 50, 0]`; adding 1 to an existing line of a full cart → `[1, 2, 1]`; add with currency `USD` to the `INR` cart → `[-4, 0, 0]` and the cart is unchanged.
- [ ] Integration `test_cart_add_appends_add_to_cart`: one `events:interaction` entry per successful add and per raising `PATCH`, with the product's `categoryId`, the owner as `viewerId` (`user:<uuid>` or `guest:<id>`) and a server `ts`.
- [ ] Integration `test_set_without_increase_appends_nothing`: lowering or keeping a quantity, a rejected write and `DELETE` append nothing.
- [ ] Integration `test_add_succeeds_when_interaction_append_fails`.
- [ ] Integration `test_write_refreshes_cart_ttl_to_7_days` (`TTL` 604800 after each write).
- [ ] Contract `POST /api/cart/items`: `404 product_not_found` for a missing or archived product; `400 invalid_id` for a UUIDv4; `409 quantity_limit` with `details.max`/`details.current`; `409 cart_full`.
- [ ] Contract `PATCH /api/cart/items/:productId`: quantity 0 → `400 validation_error`; not in cart → `404 cart_item_not_found`.
- [ ] Contract `DELETE /api/cart/items/:productId` removes the line and its `price_lock:` field; idempotent.
- [ ] Contract `DELETE /api/cart` → `204`, key gone.
- [ ] Contract `test_cart_survives_new_session`: sign in again, same cart.
- [ ] Concurrency: 20 threads add 1 of the same product → quantity 10, 10 `quantity_limit`; 60 threads add 60 products → 50 lines, 10 `cart_full`.

## Implementation (green)

- [ ] `features/cart/keys.py`, `scripts/cart_upsert.lua` (with the `currency` argument and the `-4` status) loaded through `Script` + `invoke_script`.
- [ ] `features/cart/service.py`: `add`, `set_quantity`, `remove`, `clear`; owner resolution from `g.user_id` (guest handling in issue 04); `interactions.record("add_to_cart", product_id, viewer_id)` (feature 04) after an increase, logged and counted on failure.
- [ ] `features/cart/api.py` endpoints; all script arguments passed as `str` (GLIDE rejects `int`).

## Acceptance criteria

- [ ] No cart write path lets a line exceed 10 or a cart exceed 50 lines, under concurrency.
- [ ] A cart never holds lines or locks in two currencies.
- [ ] Every `add_to_cart` entry on `events:interaction` comes from a cart write that raised a quantity.

## Out of scope

Totals and coupons (issues 02, 05), quoting and re-quoting (issue 06), guest carts (issue 04), turning `POST /api/events/add-to-cart` into a no-op (feature 04's issues), the consumers of `events:interaction` (features 04, 08, 13).
