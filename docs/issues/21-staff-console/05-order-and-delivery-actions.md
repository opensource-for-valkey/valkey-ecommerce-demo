---
title: "[Staff] Order detail with audited address view, staff cancel of pending orders, delivery assignment and reassignment"
labels: [backend, feature:staff-console, feature:checkout, feature:delivery, postgres, valkey, security, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/04-staff-list-endpoints", "10-checkout/04-cancel-and-expiry-sweep", "10-checkout/05-order-history-and-read-model", "11-delivery/02-delivery-creation-and-assignment", "11-delivery/04-status-changes-and-read-model"]
estimate: 4
start: 2027-08-12
due: 2027-08-17
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 3, 4.1, 6 and 7.2. Support needs to open an order, see where it goes, cancel it while it is still pending, and move a delivery to another agent when none was found or the agent went offline. Cancel reuses feature 10's cancel transaction with `cancel_reason = 'staff'` (stock and coupon release unchanged). Assignment reuses feature 11's lock order (agent row `FOR UPDATE`, active-delivery count) and works only while the delivery is `created` or `assigned`. The address is returned only with `include=address` and `orders.read_pii`, after the `order.view_pii` audit row is written.

## Tests to write first (red)

- [ ] Contract `test_staff_order_detail_without_address` (`shippingAddress: null`), `test_merchandiser_cannot_see_address` (`403`), `test_order_pii_view_is_audited` (audit row before the response; audit insert fails → `503`, no address).
- [ ] Integration `test_shopper_order_route_is_owner_only` (`GET /api/orders/:id` with a staff cookie only → `401`).
- [ ] Integration (PG + Valkey) `test_staff_cancel_releases_stock_and_coupon` (`stock:<productId>` back up, `coupon_uses:<CODE>` released, outbox `order.cancelled`, `cancelReason: "staff"`, audit with `note`).
- [ ] Contract `test_staff_cancel_confirmed_order_is_409` (`409 order_not_pending`, `details.status`).
- [ ] Concurrency `test_staff_cancel_races_confirm`: 20 rounds; exactly one of cancel or confirm wins; a losing capture is refunded (10 section 5.5).
- [ ] Integration `test_assign_created_delivery` (outbox `delivery.status_changed`), `test_reassign_moves_delivery_to_free_agent` (outbox `delivery.agent_changed`, read model updated, both agents notified).
- [ ] Integration `test_reassign_after_pickup_is_409` (`delivery_not_assignable`), `test_reassign_to_busy_agent_is_409`, `test_reassign_to_offline_agent_is_409_unless_admin_forces` (`force` refused for support).
- [ ] Concurrency `test_two_reassigns_race_for_one_agent`: two deliveries, one free agent, 50 rounds; the agent never holds two active deliveries.
- [ ] Integration `test_mark_failed_by_staff_is_audited` (`POST /api/delivery/:trackingId/status` `failed` with `deliveries.assign`).

## Implementation (green)

- [ ] `features/staff/orders.py`: detail (order contract from PostgreSQL, payments history, delivery), `include=address` with audit first; `cancel` calling `features/checkout/service.cancel(order_id, reason="staff")`.
- [ ] `features/staff/deliveries.py`: `assign(tracking_id, agent_id, force)`; new outbox event `delivery.agent_changed` (projector updates `agentId`; notify consumer messages the old and new agent).

## Acceptance criteria

- [ ] No staff path returns a customer address without an audit row.
- [ ] Staff cancel and reassignment keep every invariant of features 10 and 11 (stock, coupon uses, one active delivery per agent).

## Out of scope

Cancelling or refunding confirmed orders (returns feature), editing addresses on an order.
