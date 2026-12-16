---
title: "[Returns] Staff approve, reject and receive: inspection, restock through inventory.adjusted, refund, credit-note hook, returns-sweep"
labels: [backend, feature:returns, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["26-returns/02-return-requests", "26-returns/03-partial-refunds-provider", "18-ldap/03-staff-sign-in", "10-checkout/01-stock-gate-and-reconciler"]
estimate: 4
start: 2027-08-26
due: 2027-08-31
---
## Context

[Feature 26](../../design/features/26-returns.md) sections 4 (staff endpoints), 5.2, 5.3 and 6.

- Staff (roles `support` and `admin`, feature 18) approve or reject requests.
- On receive, they record `receivedQuantity` and `resellableQuantity` per line. The receive transaction:
  1. computes the refund with `refund_for`;
  2. adds the resellable units to `inventory.on_hand`, with outbox `inventory.adjusted {delta}` (the 10-checkout `stock` consumer moves `stock:<productId>`);
  3. inserts a `pending` refund and enqueues it.
- The refund-succeeded transaction calls `CreditNoteIssuer.issue(conn, return_id, refund_id)`. `NullCreditNoteIssuer` is the default until feature 27 registers its own.
- The `returns-sweep` CronJob (`*/10 * * * *`) expires approved returns after `arrive_by` and re-enqueues lost refund jobs.

## Tests to write first (red)

- [ ] Contract:
  - `test_customer_session_cannot_approve` (`401` with a shopper cookie);
  - `test_support_cannot_retry_refund` (`403`);
  - `test_reject_needs_reason`;
  - `test_receive_more_than_requested_is_422`;
  - `409 return_state_conflict` on a second approve.
- [ ] Concurrency `test_parallel_receive_one_wins`.
- [ ] Integration:
  - `test_resellable_units_restock_gate_once` (`on_hand` + n, `stock:<p>` + n, duplicate outbox delivery ignored);
  - `test_damaged_units_do_not_restock`;
  - `test_receive_computes_refund_from_received_not_requested`;
  - `test_zero_refund_goes_straight_to_refunded`.
- [ ] Integration hook:
  - `test_credit_note_issuer_called_once_in_refund_transaction` (a fake issuer records the call; a retry of the job does not call it again);
  - `test_issuer_failure_rolls_back_refund_record_and_retries`;
  - `test_credit_note_mismatch_keeps_refund_pending_and_alerts` (a fake issuer raising `credit_note_mismatch`: the row stays `pending`, the retry reuses the provider idempotency key, and after 5 attempts the row is `failed` with the alert metric).
- [ ] Integration sweep:
  - `test_expired_return_frees_quantity`;
  - `test_sweep_enqueues_lost_refund_job`;
  - `test_sweep_takes_job_lock` (two runs, one works).
- [ ] Contract `retry-refund` (admin): `failed` → `pending`, same idempotency key; `409 refund_not_failed` otherwise.
- [ ] Privacy: the staff return view has no shipping address or phone; log records hold no comment text.

## Implementation (green)

- [ ] `features/returns/staff_api.py` under the staff blueprint (feature 18 decorator `require_staff(roles=...)`); service functions `approve`, `reject`, `receive`, `retry_refund`.
- [ ] `features/returns/credit_notes.py` (`CreditNoteIssuer`, `NullCreditNoteIssuer`, `app.extensions["credit_notes"]`).
- [ ] CronJob `returns-sweep` in the k8s manifests and `python -m shop.cron returns-sweep`.
- [ ] Metrics from feature 26 section 8; `returns_open` gauge in the business collector (feature 08).

## Acceptance criteria

- [ ] A return of 1 of 2 units received as resellable raises `stock:<productId>` by 1 and refunds the computed amount once; an approved return left alone is `expired` after `arrive_by`.

## Out of scope

Staff UI (26/07), the invoice and credit note documents (feature 27).
