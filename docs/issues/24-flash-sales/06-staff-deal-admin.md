---
title: "[Deals] Staff deal admin: POST/PATCH/cancel /api/admin/deals and the deals screen in the staff console"
labels: [backend, frontend, feature:flash-sales, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["24-flash-sales/01-deal-schema-and-projection", "21-staff-console/01-staff-shell"]
estimate: 3
start: 2027-09-28
due: 2027-09-30
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) section 4 (admin rows) and section 7. Staff role `admin` writes; `support` reads. After the start only `endsAt` (later, within 14 days), `quantity` (up) and `title` change.

## Tests to write first (red)

- [ ] Contract `test_staff_creates_deal` (`201`, read from PostgreSQL), `409 deal_overlaps` with `details.dealId`, `422 deal_price_not_lower`, `404 product_not_found`.
- [ ] Contract `test_patch_after_start_only_extends` (`409 deal_started` for `percentOff`, `startsAt`, a lower `quantity`).
- [ ] Contract `test_cancel_keeps_pending_orders`; `409 deal_ended`.
- [ ] Contract `test_customer_and_support_cannot_write_deals` (`403`), `test_support_can_list`.
- [ ] Contract `GET /api/admin/deals` shows `claimed`, `sold` (confirmed lines) and revenue in `REPORTING_CURRENCY`.
- [ ] Frontend `DealsAdmin.test.jsx`: create form validates the window and price, list shows state and a remaining bar, cancel asks for confirmation.

## Implementation (green)

- [ ] `features/deals/admin_api.py`; staff console route `/staff/deals` (`DealsAdmin.jsx`, `DealForm.jsx`).

## Acceptance criteria

- [ ] A staff member can schedule a 2-hour deal and see it sell out in the console.

## Out of scope

Vendor-created deals (feature 28).
