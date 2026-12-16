---
title: "[Staff] require_staff permission matrix on every admin route, merchandiser role, append-only staff_audit_log, GET /api/staff/audit"
labels: [backend, feature:staff-console, security, postgres, api, tdd]
milestone: "M6 Complete shop"
depends_on: ["18-ldap/03-staff-sign-in", "00-platform/02-postgres-migrations", "12-rate-limiting/03-client-ip", "12-rate-limiting/01-rules-and-sync"]
estimate: 4
start: 2027-07-06
due: 2027-07-09
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 1 ("Changes to earlier designs"), 3, 4.2 and 7. Today 08, 09, 02, 05 and 17/12 each say "admin" in their own way (customer session with `users.role = 'admin'`, or the staff session of 18). This issue puts every admin route behind one decorator, `require_staff(permission)`, that reads only the `__Host-staff` session, adds the `merchandiser` role (`cn=shop-merchandisers`), and records every staff write in `shop.staff_audit_log` in the same transaction.

## Tests to write first (red)

- [ ] Unit `test_permission_matrix_is_total`: every permission named by a route exists; every role lists only known permissions; an unknown role has none.
- [ ] Unit `test_role_from_groups_includes_merchandiser`: `shop-merchandisers` → `merchandiser`; `shop-admins` wins over the others.
- [ ] Unit `test_audit_changes_allow_list` (hypothesis): `changes` for `order` and `delivery` targets never contains `shippingAddress`, `recipient`, `phone`, `email`, `line1`, `lat`, `lng`.
- [ ] Integration (PG) `test_audit_log_refuses_update_and_delete`, `test_audit_log_refuses_truncate`, `test_purge_deletes_only_old_rows` (`SET LOCAL shop.audit_purge = 'on'`: a 400-day-old row goes, a 10-day-old row raises `insufficient_privilege`).
- [ ] Integration `test_audit_row_in_same_transaction`: an audited write whose audit insert fails leaves no change and no outbox row, and answers `503`.
- [ ] Integration `test_staff_routes_ignore_customer_session` (customer session with `role = 'admin'` → `401 staff_authentication_required`), `test_ldap_fallback_refused_in_production` (`LDAP_ENABLED=false`, `APP_ENV=production` → the app refuses to start).
- [ ] Integration `test_staff_routes_refused_outside_allowed_cidrs` (`STAFF_ALLOWED_CIDRS=10.0.0.0/8`, client IP from 12/03 outside → `404`, inside → normal).
- [ ] Contract `test_permission_matrix`: each route of section 4.2 and `GET /api/staff/me`, `GET /api/staff/audit` × admin, merchandiser, support, customer, anonymous.
- [ ] Contract `test_staff_me_lists_permissions`, `test_staff_audit_filters_and_cursor`, `test_staff_responses_are_no_store`.
- [ ] Static `test_every_staff_route_has_a_permission`: every rule under `/api/staff/`, `/api/analytics/`, `/api/observability/`, `/api/admin/` is wrapped by `require_staff`.
- [ ] Integration `test_product_write_by_staff_is_audited` and `test_translation_approve_is_audited` (existing routes, staff session, audit row with `changes`).

## Implementation (green)

- [ ] `platform/staff_authz.py`: `PERMISSIONS` matrix, `require_staff(permission)`, `current_staff()`; the `LDAP_ENABLED=false` fallback and its production guard.
- [ ] `platform/audit.py`: `record(conn, action, target_type, target_id, changes)` with the allow lists; request ID, trace ID and IP prefix from the request context.
- [ ] Alembic revision: `staff_audit_log`, its trigger function and two triggers (feature 21 section 3); `orders.cancel_reason` gains `'staff'`; grants: `api` role `INSERT, SELECT`, `audit_purge` role `DELETE`.
- [ ] Replace the admin checks in 08, 09, 02, 05, 04 (`/api/leaderboards/vendors`), 11 (status `failed`) and 17/12 with `require_staff`; `GET /api/orders/:id` and `GET /api/delivery/:trackingId` drop their "or admin" branch.
- [ ] 18: `cn=shop-merchandisers` in `seed.ldif` with user `mia`; `GET /api/staff/me` returns `permissions`.
- [ ] `rate_limit_rules` rows for `/api/staff/` and the address view; `GET /api/staff/audit`; CronJob `staff-audit-purge` with `STAFF_AUDIT_RETENTION_DAYS`.

## Acceptance criteria

- [ ] No admin route accepts a customer session in production.
- [ ] Every staff write in the test suite leaves exactly one audit row.

## Out of scope

The new list and action endpoints (issues 03 to 05), the screens.
