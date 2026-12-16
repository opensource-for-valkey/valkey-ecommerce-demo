---
title: "[LDAP] Staff sign-in for the admin API: ldap3 search and bind, group to role, staff sessions, INCREX lockout"
labels: [backend, feature:ldap, ldap, security, api, tdd]
milestone: "M1 Platform and auth"
depends_on: ["18-ldap/01-openldap-service", "01-auth/02-sessions-and-csrf", "12-rate-limiting/02-fixed-window-middleware"]
estimate: 4
start: 2027-01-29
due: 2027-02-03
---
## Context

[Feature 18](../../design/features/18-ldap.md) sections 4 and 7. Staff (admins, support) sign in with their directory account. The backend searches as `cn=shop-api` for the user's DN and groups, then binds as that DN with the password. Staff sessions live in `staff_session:<sha256(token)>` (hash with field TTL 8 h), cookie `__Host-staff`, CSRF as in 01-auth. `/api/admin/*` (feature 09) accepts a staff session with role `admin`; `support` gets the read-only subset.

## Tests to write first (red)

- [ ] Unit `test_staff_role_from_groups`: `shop-admins` → `admin`, `shop-support` → `support`, both → `admin`, neither → `403 not_staff`.
- [ ] Unit `test_uid_is_escaped_in_filter`: `*)(uid=*` and `\00` are escaped with `escape_filter_chars`; the bind uses the DN from the search result.
- [ ] Integration `test_staff_login_maps_groups_to_roles` (`ana` admin, `sam` support).
- [ ] Integration `test_staff_login_wrong_password_401` and `test_unknown_uid_same_error` (`401 invalid_credentials`, same body and similar timing).
- [ ] Integration `test_staff_login_locks_after_five_failures`: `INCREX staff_login_attempts:<sha256(uid)> EX 900 ENX UBOUND 5` reserved before the bind; the sixth try returns `429` without contacting LDAP.
- [ ] Integration `test_staff_login_directory_down_503` (`503 directory_unavailable`, no session).
- [ ] Integration `test_staff_session_has_8h_field_ttl` and `test_staff_logout_deletes_session`.
- [ ] Integration `test_admin_endpoints_require_staff_session`: customer session `403`, support `403` on write routes and `200` on traces, admin `200`; with `LDAP_ENABLED=false` the `users.role='admin'` check applies.
- [ ] Integration `test_staff_password_never_logged`.
- [ ] Contract: `POST /api/staff/login`, `POST /api/staff/logout`, `GET /api/staff/me`.

## Implementation (green)

- [ ] `features/staff/directory.py` (`ldap3` 2.9.x, `ldaps://`, CA from the Secret, 2 s timeouts, connection per request).
- [ ] `features/staff/api.py`, `features/staff/sessions.py`; decorator `require_staff(role)` used by feature 09's admin blueprint.
- [ ] Rate-limit rule for `/api/staff/login/` in `rate_limit_rules` (12-rate-limiting/01).
- [ ] Key registry: `staff_session:<tokenHash>`, `staff_login_attempts:<uidHash>`.

## Acceptance criteria

- [ ] No staff password in PostgreSQL, Valkey or logs.
- [ ] Removing a person from `shop-admins` denies admin routes at their next sign-in (sessions are re-checked against groups every 15 minutes).

## Out of scope

MFA and an OIDC provider (feature 18, open question).
