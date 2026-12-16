---
title: "[Wishlist] Wishlist on Valkey: add, remove, list with cards, ids for hearts, guest wishlist merged on sign-in"
labels: [backend, feature:wishlist-alerts, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["02-catalog/02-catalog-read-api", "03-cart-coupons/04-guest-cart-merge", "01-auth/03-login", "12-rate-limiting/02-fixed-window-middleware"]
estimate: 3
start: 2027-07-12
due: 2027-07-14
---
## Context

[Feature 23](../../design/features/23-wishlist-alerts.md) sections 3, 4 and 5.1. `wishlist:<ownerId>` sorted sets (score = added time) with `wishlist_add.lua`, `wishlist_remove.lua` and `wishlist_merge.lua`. The owner is `user:<uuid>` or `guest:<id>` from `__Host-guest`, as for the cart.

## Tests to write first (red)

- [ ] Integration (wrappers) replies of `ZADD`, `ZSCORE`, `ZREM`, `ZCARD`, `ZREVRANGE ... WITHSCORES`, `ZUNIONSTORE ... AGGREGATE MIN`, `ZREMRANGEBYRANK key 0 -201` on `valkey-bundle:9.2-alpine`.
- [ ] Integration `wishlist_add.lua`: `1` new, `0` already there (date kept), `-1` at 200; guest key gets a 30-day TTL, user key none.
- [ ] Integration `test_login_merges_guest_wishlist`, `test_register_merges_guest_wishlist`, `test_merge_keeps_200_newest`, `test_merge_keeps_earliest_added_date`, `test_merge_twice_is_a_no_op`, `test_merged_user_key_has_no_ttl`.
- [ ] Unit `test_wishlist_cursor_round_trip` (keyset on `[addedAt, productId]`).
- [ ] Contract `PUT /api/wishlist/:productId`: `200 {"added": true}`, then `false`; `404 product_not_found` for a `draft` product; `409 wishlist_full` with `details.max`; sets `__Host-guest` for a new guest; `403 csrf_failed` with a session and no token.
- [ ] Contract `GET /api/wishlist`: cards in the viewer's currency and locale with `inventory.quantity`; an archived product has `available: false`; pages by cursor; `GET /api/wishlist/ids` returns at most 200 IDs.
- [ ] Contract `test_wishlist_follows_the_user_across_sessions`.
- [ ] Contract `DELETE /api/wishlist/:productId` → `{"removed": true}`, then `false`.
- [ ] Integration `test_wishlist_is_503_when_valkey_is_down`.

## Implementation (green)

- [ ] `features/wishlist/{api,service,keys,models}.py`, `platform/scripts/wishlist_{add,remove,merge}.lua`.
- [ ] Login and register call `wishlist_merge.lua` after `cart_merge.lua`.
- [ ] Rate-limit seed row `('/api/wishlist', 30, 60, 60, 'fixed')`.

## Acceptance criteria

- [ ] A guest's wishlist is in the account after sign-in, and the account's wishlist is the same on every device.

## Out of scope

Alerts (issue 02), the page (issue 06).
