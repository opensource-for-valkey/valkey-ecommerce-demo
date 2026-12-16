---
title: "[Sellers] Become-seller form, vendor dashboard screens and the staff review screen"
labels: [frontend, feature:sellers, tdd]
milestone: "M6 Complete shop"
depends_on: ["28-sellers/01-seller-applications", "28-sellers/02-approval-and-vendor-creation", "28-sellers/03-vendor-scoped-api", "28-sellers/04-low-stock-alerts", "19-storefront-api/01-api-client-and-auth", "21-staff-console/01-staff-shell"]
estimate: 5
start: 2027-09-09
due: 2027-09-15
---
## Context

[Feature 28](../../design/features/28-sellers.md). `/become-seller` shows marketing sections only. This issue adds the application form below `WhyBecomeSeller`, `/vendor/dashboard` (overview, products, order lines, sales, low stock, settings) guarded by role `vendor`, and the seller review screen inside the staff console shell. Product create and edit forms call `POST /api/products` and `PATCH /api/products/:id` with `If-Match`.

## Tests to write first (red)

- [ ] `SellerApplicationForm.test.jsx`: required fields, server `details` mapped to field errors, `409 application_open` shows the current application, signed-out users are sent to `/account?next=/become-seller`.
- [ ] `VendorDashboard.test.jsx`: non-vendors are redirected; low-stock badge from `/api/vendor/low-stock`; a `vendor.low_stock` SSE notification updates the badge.
- [ ] `VendorProductForm.test.jsx`: create draft, publish, `409 version_conflict` reloads the product; prices entered in the catalog currency.
- [ ] `VendorOrderLines.test.jsx`: date range limited to 92 days; no shopper fields rendered.
- [ ] `StaffSellerReview.test.jsx`: approve sends `expectedVersion`; reject requires a reason; `409 version_conflict` reloads the row.
- [ ] Mock adapter contract tests so the static demo can walk the flow offline.
- [ ] Playwright: apply → staff approves → same browser opens the dashboard → create and publish a product → it appears on the vendor page.

## Implementation (green)

- [ ] `components/SellerApplicationForm.jsx`, `pages/vendor/*`, `src/api/adapters/{mock,api}/sellers.js` and `vendorDashboard.js`, routes in `App.jsx`.
- [ ] Staff console module `staff/sellers/*` registered in the staff shell.
- [ ] Strings in `en` and `es`.

## Acceptance criteria

- [ ] The whole seller journey works in the browser in API mode and in mock mode.

## Out of scope

Payout setup screens, vendor profile editing.
