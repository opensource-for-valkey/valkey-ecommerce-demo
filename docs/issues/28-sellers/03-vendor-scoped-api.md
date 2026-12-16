---
title: "[Sellers] Vendor API: own products, order lines, sales and rank, with the authorization suite"
labels: [backend, feature:sellers, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["28-sellers/02-approval-and-vendor-creation", "02-catalog/04-product-writes", "10-checkout/05-order-history-and-read-model", "04-trending/04-sales-leaderboards"]
estimate: 4
start: 2027-07-27
due: 2027-07-30
---
## Context

[Feature 28](../../design/features/28-sellers.md) sections 4, 6 and 7. `/api/vendor/*` takes no vendor ID: the actor `(role, vendor_id, vendor status)` is read from PostgreSQL per request, and every query filters on `vendor_id = :actor_vendor_id`. Product create and edit reuse `POST /api/products` and `PATCH /api/products/:id`; the shared actor resolver adds `403 vendor_suspended`.

## Tests to write first (red)

- [ ] Integration `test_approved_user_reaches_dashboard_without_relogin`: same session, `/api/vendor/me` is `200` right after approval.
- [ ] Integration `test_vendor_lists_only_own_products_including_drafts` (keyset `[updated_at, id]`, `available = on_hand - reserved`).
- [ ] Integration `test_vendor_order_lines_are_scoped`: vendor A sees only A's lines of a mixed order.
- [ ] Contract `test_vendor_order_lines_have_no_pii`: response keys match an allowlist; no address, name, email, phone, `userId`.
- [ ] Contract `test_vendor_routes_take_no_vendor_id`: `?vendorId=<B>` is ignored.
- [ ] Contract `test_customer_gets_403_on_vendor_routes`; `400 invalid_range` above 92 days.
- [ ] Integration `test_suspended_vendor_writes_are_403`: `POST /api/products` and `PATCH /api/vendor/settings` → `403 vendor_suspended`; reads still `200`.
- [ ] Integration `test_vendor_sales_match_order_items`: INR, JPY and EUR orders give exact `byCurrency`; `rank` equals `ZREVRANK lb:vendor_sales:<YYYYMM> <vendorId> WITHSCORE` + 1; `reporting` is that score.
- [ ] Contract `PATCH /api/vendor/settings` accepts `lowStockThreshold` 0 to 10000 and rejects others.

## Implementation (green)

- [ ] `features/vendor/actor.py` (shared by `features/catalog` writes), `api.py`, `repo.py` with the scoped SQL.
- [ ] `GET /api/vendor/me`, `PATCH /api/vendor/settings`, `GET /api/vendor/products`, `/order-lines`, `/sales`.

## Acceptance criteria

- [ ] A vendor can do everything the dashboard needs, and nothing on another vendor's data (every route has a cross-vendor test).

## Out of scope

Payouts, shopper contact details, CSV export.
