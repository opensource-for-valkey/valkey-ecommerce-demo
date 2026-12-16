---
title: "[Returns] Shopper return requests: returnable lines, POST /api/returns (idempotent, locked), list, cancel, stub label, order read model"
labels: [backend, feature:returns, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["26-returns/01-policy-schema-and-refund-math", "10-checkout/05-order-history-and-read-model", "11-delivery/04-status-changes-and-read-model", "00-platform/06-projector", "12-rate-limiting/02-fixed-window-middleware"]
estimate: 4
start: 2027-08-05
due: 2027-08-10
---
## Context

[Feature 26](../../design/features/26-returns.md) sections 4 (shopper endpoints), 5.1 and 6. A request:

1. locks the order row;
2. checks ownership, `delivered`, the window (`delivered_at + return_window_days` of the shipping country), `products.returnable` and the returnable quantity per line;
3. inserts `returns` and `return_items` with outbox `return.requested`.

The projector writes `$.returns` into `order:<uuid>`. The label comes from `StubLabelProvider` (carrier `self`, the order's warehouse).

## Tests to write first (red)

- [ ] Contract `GET /api/orders/:id/returnable`: `returnableUntil`, `windowDays`, `returnableQuantity` per line; `409 order_not_delivered` for a shipped order; `404` for another user's order.
- [ ] Contract `POST /api/returns`:
  - `201`;
  - `422 return_window_closed` (fake clock one day after the window);
  - `422 product_not_returnable`;
  - `422 quantity_exceeds_returnable`;
  - `400 validation_error` (quantity 0, duplicate `lineNo`, unknown reason, comment over 1000 characters);
  - `test_idempotent_request_replay` (same key and body → `200` with the same return; other body → `422 idempotency_key_reused`).
- [ ] Integration:
  - `test_window_differs_by_country` (`IN` 7 days, `MX` 30);
  - `test_cannot_return_more_than_ordered_across_two_requests`;
  - `test_cancelled_return_frees_quantity`.
- [ ] Concurrency `test_parallel_requests_for_last_unit_one_wins` (10 threads, one `201`).
- [ ] Contract: `GET /api/returns` newest first with a cursor; `GET /api/returns/:id` for another user → `404 return_not_found`; `POST /api/returns/:id/cancel` from `requested` and `approved`, `409 return_state_conflict` from `received`.
- [ ] Contract `GET /api/returns/:id/label`: `409 return_not_approved` before approval; `test_label_has_rma_code_and_warehouse`, with no shopper address.
- [ ] Projection `test_order_read_model_lists_returns` (out-of-order events give the latest PostgreSQL state).
- [ ] Rule `/api/returns/`: anonymous `401`; the 21st call in a minute → `429`.

## Implementation (green)

- [ ] `features/returns/{api,service,repo,labels,models}.py`; RMA code `RET-<CC>-<8 digits>` with a retry on a unique violation.
- [ ] Projector handler for `events:return` (`JSON.SET order:<uuid> $.returns`); `flask streams init` creates the `projector` group on `events:return`.
- [ ] `GET /api/orders/:id` gains `returns` and `returnableUntil`.
- [ ] `rate_limit_rules` row `('/api/returns/', 0, 20, 60, 'fixed')`.

## Acceptance criteria

- [ ] A delivered demo order shows its returnable lines, a request appears in `GET /api/returns` and in `order:<uuid>` `$.returns` within a second.

## Out of scope

Staff decisions and refunds (26/04), the UI (26/06).
