---
title: "[Invoices] Credit notes: issue_credit_note() for refund transactions and the order.refunded event contract"
labels: [backend, feature:invoices, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["27-invoices/02-issue-on-confirm"]
estimate: 3
start: 2027-09-06
due: 2027-09-08
---
## Context

[Feature 27](../../design/features/27-invoices.md) section 3.4. Feature 26 (returns) calls its hook `credit_notes.issue(conn, return_id)` inside its refund transaction; this issue registers the real hook, which calls `issue_credit_note(conn, order_id, refund_ref, lines, shipping, reason)`. Other refund paths call the function directly or emit `order.refunded` with `{"refundId", "lines": [{"lineNo", "quantity"}], "shipping", "reason"}` for the `invoices` consumer. Cumulative shares give back exactly the invoiced discount and tax over any number of partial credits. The original invoice row is locked while crediting.

## Tests to write first (red)

- [ ] Unit `test_credit_share_cumulative` (property: any split of the quantity returns the line total exactly) and `credit_exceeds_invoice`.
- [ ] Integration `test_partial_credits_add_up_to_the_invoice` (3 units credited 1 + 2, then shipping).
- [ ] Integration `test_credit_beyond_invoice_is_refused` (the caller's transaction rolls back).
- [ ] Integration `test_order_refunded_event_and_direct_call_create_one_credit_note` (same `refundId`).
- [ ] Concurrency `test_two_parallel_credits_cannot_exceed_the_invoice`.
- [ ] Integration `test_credit_note_uses_credit_note_series_and_references_invoice`.
- [ ] Integration `test_receipt_gets_credit_note_too`.
- [ ] Integration `test_returns_issuer_registers_and_issues_in_refund_transaction` (26's `app.extensions["credit_notes"]` hook, `source_ref` `refund:<refundId>`; no credit note for a zero refund).
- [ ] Integration `test_credit_note_mismatch_with_refund_amount_rolls_back` (`refund_tax_amount` differs from the computed tax).

## Implementation (green)

- [ ] `features/invoices/credit.py`; consumer handler for `order.refunded`; event payload model; `ReturnsCreditNoteIssuer` registered as `app.extensions["credit_notes"]` for feature 26.

## Acceptance criteria

- [ ] Feature 26 can credit any part of an order with one function call and never over-credit.

## Out of scope

Moving money (feature 26 and the payment provider).
