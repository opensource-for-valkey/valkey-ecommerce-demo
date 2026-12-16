---
title: "[Delivery] Status changes, order shipped/delivered, delivery:<trackingId> read model with merge projection, GET /api/delivery/:trackingId"
labels: [backend, feature:delivery, postgres, valkey, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["11-delivery/02-delivery-creation-and-assignment", "00-platform/06-projector", "17-global-commerce/10-address-validation"]
estimate: 4
start: 2027-05-06
due: 2027-05-11
---
## Context

`11-delivery.md` sections 3, 4 and 5.5. `POST /api/delivery/:trackingId/status` (agent or admin) runs the conditional `UPDATE deliveries ... WHERE status = '<from>'`, `delivery_events`, the order move (`picked_up` makes it `shipped`, `delivered` makes it `delivered`) and outbox rows (`delivery.status_changed` with `trackingId`, `orderId`, `userId`, `status`; `order.shipped` / `order.delivered` when the order moved) in one transaction, then `XADD kind status` and `PUBLISH`. A `failed` delivery leaves the order as it is (v1: it stays `shipped`) and raises the admin alert `DeliveryFailed`. The projector uses `project_delivery.lua` (version guard + `JSON.MERGE`) so live fields from pings survive; it adds and removes `drop:<trackingId>` in `geo:drops`.

## Tests to write first (red)

- [ ] Unit: transition table.
- [ ] `test_status_change_moves_order` and `test_repeated_status_is_409_or_noop`.
- [ ] `test_failed_delivery_leaves_order_shipped` (order still `shipped`, alert raised).
- [ ] `test_status_change_emits_status_changed_event` (payload fields; one row per arrow).
- [ ] `test_projection_keeps_live_location` (ping, then version 2 event: `currentLocation` kept, `history` replaced; version 1 event returns 0).
- [ ] `test_get_delivery_access` (owner, agent and admin get `200`; anyone else `404`; `access` never in the body).
- [ ] `test_drop_member_removed_when_delivery_ends`.
- [ ] `test_assigned_list_for_agent` (`GET /api/delivery/assigned`, `403 not_an_agent` for customers).
- [ ] `test_agent_sees_recipient_only_while_delivery_is_active` (name and E.164 phone from the order's address snapshot while `assigned`, `picked_up` and `in_transit`; absent after `delivered` or `failed`; the owner and other agents get no `recipient`).
- [ ] `test_recipient_never_in_valkey_events_or_logs` (scan `delivery:*`, `delivery_track:*`, `events:delivery`, the outbox payloads and captured logs for the recipient name and phone after a full delivery).
- [ ] Contract: delivery document; order `delivery` block in `GET /api/orders/:id` (feature 10).

## Implementation (green)

- [ ] `features/delivery/scripts/project_delivery.lua`, projector handler for `delivery.*`. The read model carries `country` and no recipient data; the recipient block of `GET /api/delivery/:trackingId` and `/assigned` is read from PostgreSQL (`orders.shipping_address` through the delivery) for the assigned active agent, with `Cache-Control: no-store`.
- [ ] No notification code here: the `notify` group (jobs process, `00-platform/10-notification-consumer`) reads `delivery.status_changed`. The projector only writes the read model and `geo:drops`.

## Acceptance criteria

- [ ] `history` in the read model equals `delivery_events` in PostgreSQL after every test.

## Out of scope

- Proof of delivery photos.
- Showing the recipient contact after the delivery ends.
