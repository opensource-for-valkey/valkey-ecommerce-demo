---
title: "[Cart] Guest carts behind __Host-guest and cart_merge.lua on login and register"
labels: [backend, feature:cart-coupons, tdd, valkey, security]
milestone: "M2 Catalog and cart"
depends_on: ["03-cart-coupons/01-cart-items", "01-auth/03-login"]
estimate: 3
start: 2027-03-09
due: 2027-03-11
---
## Context

Feature doc `03-cart-coupons.md` section 5 (merge rule and script). Replaces HACKATHON's `MULTI ... EXEC XX`, which overwrote quantities and is unsafe on a shared GLIDE client.

## Tests to write first (red)

- [ ] Contract `test_guest_gets_cookie_on_first_write_only`: `__Host-guest` (22 chars), `Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`; `GET` with no cookie sets none and returns an empty cart.
- [ ] Contract `test_malformed_guest_cookie_is_replaced`.
- [ ] Integration `cart_merge.lua`: the verified cases (sum and cap, guest `p1` = 6 + user `p1` = 5 → `[2, 0, 1]`; second call `[-1, 0, 0]`; 50-line cart `[1, 1, 0]`; missing user cart created with TTL 604800); lock copied with remaining TTL only when the user has none; user coupon wins.
- [ ] Integration `test_merge_across_currencies_copies_no_lock`: a `EUR` user cart + a `USD` guest cart → `[1, 0, 0]`, the merged cart stays `EUR`, the guest line has no lock; a `JPY` guest cart merged into a user with no cart creates the cart with `currency JPY`, the lock and TTL 604800; an empty user cart (no lines, `EUR`) takes the guest's `USD`.
- [ ] Integration `test_login_merges_guest_cart_and_clears_guest_cookie` and the same for register.
- [ ] Integration `test_double_login_does_not_double_count`.

## Implementation (green)

- [ ] `scripts/cart_merge.lua` (currency rule in the script header); `cart.service.merge_guest(user_id, guest_id) -> MergeResult | None`.
- [ ] Owner resolution: guest cookie validated against `^[A-Za-z0-9_-]{22}$`.
- [ ] Hook called from `features/auth` (login, register).

## Acceptance criteria

- [ ] Guest carts merge into user carts on login; nothing exceeds the line and quantity limits.

## Out of scope

Cluster-mode merge (doc section 3 note).
