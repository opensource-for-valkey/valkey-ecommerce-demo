---
title: "[Checkout] POST /api/checkout/cancel and checkout-sweep CronJob (checkout:expiry + PostgreSQL fallback)"
labels: [backend, feature:checkout, valkey, postgres, cron, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["10-checkout/02-checkout-start"]
estimate: 3
start: 2027-05-13
due: 2027-05-17
---
## Context

`10-checkout.md` section 5.4. Release = `UPDATE orders SET status = 'cancelled', cancel_reason = ... WHERE id = :o AND status = 'pending' ... RETURNING`; only the session that gets a row releases PostgreSQL `reserved`, deletes reservations, returns units with `INCREX stock:<p> BYINT q`, releases `coupon_uses:<CODE>` with `BYINT -1 LBOUND 0`, and `ZREM checkout:expiry`. Replaces HACKATHON's cross-entity `EXEC IFEQ` and `reservation:` hash.

## Tests to write first (red)

- [ ] `test_user_cancel_releases_once` (`409 order_not_pending` on a second cancel; gate restored once).
- [ ] `test_abandoned_reservation_is_released_after_deadline`.
- [ ] Concurrency: `test_two_sweeps_release_once` (two sweep processes on the same due orders).
- [ ] `test_fallback_sweep_releases_orders_missing_from_zset` (ZSET entry deleted first).
- [ ] `test_sweep_skips_confirmed_order_and_removes_zset_member`.
- [ ] `test_sweep_releases_coupon_gate_never_below_zero`.
- [ ] `test_expired_order_with_requires_action_payment_is_cancelled` (a 3-D Secure payment left open; the sweep cancels the order, a later capture is refunded, see issue 03).

## Implementation (green)

- [ ] `features/checkout/release.py` shared by cancel and sweep.
- [ ] `shop.cron checkout-sweep` (every minute, `concurrencyPolicy: Forbid`, `lock:job:checkout-sweep`): ZSET batches of 100 until fewer than 100 are due, then the PostgreSQL pass on `orders_pending_expiry_idx`.
- [ ] Metrics `checkout_expired_total`, `checkout_cancelled_total{reason}`; alert when the oldest `checkout:expiry` score is older than 3 minutes.

## Acceptance criteria

- [ ] An abandoned checkout releases its stock within 11 minutes of starting.
- [ ] Gate, `inventory.reserved` and `inventory_reservations` agree after every test.

## Out of scope

- Cancelling confirmed orders.
