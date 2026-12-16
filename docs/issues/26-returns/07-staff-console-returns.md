---
title: "[Staff console] Returns queue, approve and reject, receive with per-line inspection, refund status and admin retry"
labels: [frontend, feature:returns, tdd]
milestone: "M6 Complete shop"
depends_on: ["26-returns/04-staff-review-and-receive", "21-staff-console/01-staff-shell"]
estimate: 2
start: 2027-10-08
due: 2027-10-11
---
## Context

[Feature 26](../../design/features/26-returns.md) section 4 (staff endpoints) inside the staff shell of feature 21.

- Returns queue with a status filter (default `requested`) and age.
- The detail page shows the order lines, reasons and comment (escaped), with approve and reject (reason select plus note).
- The receive form has `receivedQuantity` and `resellableQuantity` per line and shows the computed refund from the response.
- The refund status shows a "Retry refund" button for `admin` when the refund `failed`.

## Tests to write first (red)

- [ ] `adapters/staffReturns.contract.test.js` (mock and API): `list`, `get`, `approve`, `reject`, `receive`, `retryRefund`; `return_state_conflict` reloads the return and shows "someone else already handled this".
- [ ] `ReturnsQueue.test.jsx`: filter and cursor paging; the age badge turns amber after 48 h.
- [ ] `ReceiveReturn.test.jsx`: `resellableQuantity` can't exceed `receivedQuantity`, which can't exceed the requested quantity; the computed refund is shown from the response, never computed in the browser.
- [ ] `RefundStatus.test.jsx`: "Retry refund" visible only to `admin` and only when `failed`.
- [ ] Accessibility: every form control has a label (`@testing-library/jest-dom` `toHaveAccessibleName`).

## Implementation (green)

- [ ] Staff console routes `/staff/returns`, `/staff/returns/:id`; components and adapters.

## Acceptance criteria

- [ ] The Playwright test from feature 26 section 9 step 11 passes in CI (staff half: approve, receive, refund visible).

## Out of scope

Bulk actions, fraud scoring.
