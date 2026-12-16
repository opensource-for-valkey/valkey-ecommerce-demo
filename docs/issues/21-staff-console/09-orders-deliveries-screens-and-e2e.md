---
title: "[Staff] Orders, deliveries and audit screens: order search, audited address view, cancel, agent map and reassignment; Playwright end-to-end"
labels: [frontend, feature:staff-console, feature:checkout, feature:delivery, e2e, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/01-staff-shell", "21-staff-console/05-order-and-delivery-actions", "21-staff-console/08-coupon-and-ads-screens", "19-storefront-api/06-trending-and-e2e"]
estimate: 4
start: 2027-09-14
due: 2027-09-17
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 4.3 and 9 (items 15 and 17). `/staff/orders` searches `GET /api/staff/orders`; the detail page fetches the address only when "Show address" is clicked (`include=address`, audited). Pending orders can be cancelled with a note. `/staff/deliveries` lists stuck and active deliveries with the agent list and an OpenStreetMap view (same tiles and component approach as `OrderTracking.jsx`), and reassigns through `POST /api/staff/deliveries/:trackingId/assign`. `/staff/audit` lists the audit log for admins. The Playwright test runs the whole console against the Compose stack with OpenLDAP.

## Tests to write first (red)

- [ ] `OrderSearch.test.jsx`: filters to query params; `"source": "postgres"` shows a slow-search notice; no PII columns.
- [ ] `OrderDetail.test.jsx`: no address request on open; "Show address" makes one request and shows it; `403` hides the button for roles without `orders.read_pii`; cancel only for `pending`, needs a note, shows `409 order_not_pending`.
- [ ] `Deliveries.test.jsx`: stuck deliveries first with time in `created`; reassign dialog lists online, free agents first, offline agents disabled (admins see "Force"); `409 agent_busy` and `delivery_not_assignable` shown.
- [ ] `AgentMap.test.jsx`: markers only for online agents; refresh every 10 s while visible.
- [ ] `AuditLog.test.jsx`: filters; trace link shown for rows younger than 1 h.
- [ ] Playwright `staff.spec.ts`: `ana` signs in, creates coupon `STAFF15`; a shopper applies it and starts checkout; `sam` finds the pending order, opens the address (audit row visible to `ana`), cancels it; `sam` can't open `/staff/coupons/new`; `ana` deactivates `STAFF15` and the shopper's next apply is refused.

## Implementation (green)

- [ ] `src/staff/screens/orders/*`, `src/staff/screens/deliveries/*`, `src/staff/screens/audit/*`.
- [ ] `e2e/staff.spec.ts` in the Playwright job of 19/06; seed directory users from 18/01 (`ana`, `mia`, `sam`).

## Acceptance criteria

- [ ] The Playwright test passes in CI.

## Out of scope

Refunds of confirmed orders (the returns feature adds them to the order detail page).
