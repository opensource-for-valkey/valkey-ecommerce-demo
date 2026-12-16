---
title: "[Invoices] GET /api/orders/:id/invoices, GET /api/invoices/:id/pdf (302 to a 5-minute presigned URL) and the orders page link"
labels: [backend, frontend, feature:invoices, tdd]
milestone: "M6 Complete shop"
depends_on: ["27-invoices/04-pdf-render-job", "10-checkout/05-order-history-and-read-model", "12-rate-limiting/02-fixed-window-middleware", "19-storefront-api/04-checkout-orders-profile"]
estimate: 3
start: 2027-09-09
due: 2027-09-13
---
## Context

[Feature 27](../../design/features/27-invoices.md) sections 4 and 5.3. Ownership checked in the loading SQL (`404` for another user's document); `302` to a presigned `GET` (300 s, `attachment; filename="<displayNumber>.pdf"`, `application/pdf`), `Cache-Control: no-store`; rate-limit rule `/api/invoices/` 30 per minute per user. `OrderHistory` shows the link.

## Tests to write first (red)

- [ ] Contract `test_owner_downloads_pdf` (`302`, `X-Amz-Expires=300`, disposition), `test_other_user_gets_404`, `test_rendering_is_409_with_retry_after`, `test_purged_is_410`.
- [ ] Contract `test_staff_support_can_download`, `test_customer_cannot_use_admin_route`.
- [ ] Contract `GET /api/orders/:id/invoices` lists the invoice and its credit notes.
- [ ] Integration `test_presigned_location_is_not_logged`.
- [ ] Contract `test_invoices_rate_limit_is_429_after_30`.
- [ ] Frontend `OrderHistory.test.jsx`: "Invoice" or "Receipt" link when `pdfReady`, "Preparing invoice" otherwise, credit notes under the order, link hidden in mock mode.

## Implementation (green)

- [ ] `features/invoices/api.py`; `clients/s3.py` presign helper; rate-limit rule row; `src/api/adapters/api/orders.js` and `components/OrderHistory.jsx`.

## Acceptance criteria

- [ ] A shopper downloads the PDF of any of their orders from the orders page; nobody else can.

## Out of scope

Emailing the PDF (feature 25).
