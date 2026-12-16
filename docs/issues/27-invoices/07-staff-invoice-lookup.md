---
title: "[Invoices] Staff console: find invoices and credit notes by order or number, download"
labels: [backend, frontend, feature:invoices, tdd]
milestone: "M6 Complete shop"
depends_on: ["27-invoices/03-credit-notes", "27-invoices/05-download-and-orders-page", "21-staff-console/01-staff-shell"]
estimate: 2
start: 2027-10-12
due: 2027-10-13
---
## Context

[Feature 27](../../design/features/27-invoices.md) section 4 (`GET /api/admin/invoices`). Staff `admin` and `support` read; nobody edits documents.

## Tests to write first (red)

- [ ] Contract `GET /api/admin/invoices?orderId=` and `?number=` return the document with lines; `?cursor=` pages by `id`.
- [ ] Contract `test_customer_gets_401_or_403_on_admin_invoices`.
- [ ] Frontend `InvoicesAdmin.test.jsx`: search by number or order ID, shows lines, tax, credit notes, local-currency tax, download button.

## Implementation (green)

- [ ] `features/invoices/admin_api.py`; staff console route `/staff/invoices`.

## Acceptance criteria

- [ ] Support can answer "send me my invoice" from the console.

## Out of scope

Editing or voiding documents (a credit note is the only correction).
