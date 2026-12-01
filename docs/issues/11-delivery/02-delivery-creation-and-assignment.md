---
title: "[Delivery] Create a delivery on order.confirmed from the nearest warehouse and assign the nearest online free agent"
labels: [backend, feature:delivery, valkey, postgres, geo, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["11-delivery/01-zones-warehouses-serviceability", "10-checkout/03-payment-and-confirm", "00-platform/07-job-queue", "00-platform/05-outbox-relay"]
---
## Context

`11-delivery.md` section 5.2. Consumer group `delivery` on `events:order`: nearest warehouse with `GEOSEARCH geo:warehouses FROMLONLAT <drop> BYRADIUS 20000 km ASC COUNT 1 WITHDIST` (no practical radius limit; alert `ops.delivery_far_warehouse` above 50 km; never a `failed` delivery for a missing warehouse, because checkout start already rejected unserviceable addresses), `INSERT deliveries ... ON CONFLICT (order_id) DO NOTHING`, then a `jobs:delivery-assign` job: `GEOSEARCH geo:agents FROMLONLAT <warehouse> BYRADIUS 5 km ASC COUNT 20 WITHDIST`, `HMGET agents:online`, assign under `SELECT ... FOR UPDATE` on the agent row and write the outbox row `delivery.status_changed` (payload `trackingId`, `orderId`, `userId`, `status`). The `delivery` group runs in the projector process and is created by `flask streams init` (pre-deploy Job, ID `0`); the consumer never creates it. Agent rights come from `delivery_agents.user_id`; no `agent` user role.

## Tests to write first (red)

- [ ] Unit: tracking code `^DEL-[A-Z]{3}-[0-9]{8}$`, city from warehouse code; unique-violation retry.
- [ ] `test_nearest_warehouse_is_selected` (drop 17.4300, 78.4100 picks `HYD-WH-01` at 3.07 km).
- [ ] `test_delivery_created_once_per_order` (event delivered twice).
- [ ] `test_assigns_nearest_online_free_agent` (nearest offline agent skipped, busy agent skipped).
- [ ] Concurrency: `test_two_deliveries_do_not_share_an_agent`.
- [ ] `test_no_agent_schedules_retry` (`jobs:delayed`, alert after 10 tries).
- [ ] `test_far_warehouse_is_used_and_alerts` (only a Mumbai warehouse: the delivery is created from it, `ops.delivery_far_warehouse` fires).
- [ ] `test_empty_warehouse_set_leaves_entry_pending` (no delivery row, entry not acknowledged, `ops.delivery_no_warehouse`).
- [ ] `test_assignment_emits_status_changed`.

## Implementation (green)

- [ ] `features/delivery/consumer.py`, `assign.py`, `repo.py`.
- [ ] Metrics `delivery_assign_attempts_total{result}`.

## Acceptance criteria

- [ ] Every confirmed order in the integration suite gets exactly one delivery.

## Out of scope

- Multi-order batching per agent.
