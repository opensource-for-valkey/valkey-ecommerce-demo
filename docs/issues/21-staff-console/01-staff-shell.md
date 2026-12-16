---
title: "[Staff] React /staff shell: directory sign-in, route guard, role-aware nav, staff adapter and route registry"
labels: [frontend, feature:staff-console, security, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/02-staff-authz-and-audit", "18-ldap/03-staff-sign-in", "19-storefront-api/01-api-client-and-auth"]
estimate: 3
start: 2027-07-29
due: 2027-08-02
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 4.3, 5 and 7. Staff sign in with their directory account through `POST /api/staff/login` (18/03) and get the `__Host-staff` cookie and a CSRF token. The shell is a lazy chunk under `/staff/*` in the existing Vite app, so shopper pages never load it. Other features (reviews moderation, returns, seller approval, contact inbox) add their screens through the route registry this issue builds; they depend on this issue.

## Tests to write first (red)

- [ ] `src/staff/api/staffClient.test.js`: unsafe methods send `X-CSRF-Token` from memory; nothing is written to `localStorage` or `sessionStorage`; `401` calls the sign-in redirect with `next` limited to same-site `/staff/` paths (`safeNext`); `403` maps to `ForbiddenError`; `429` exposes `retryAfter`; `409 version_conflict` exposes `details.current`.
- [ ] `StaffLogin.test.jsx`: wrong password shows one generic message for `401 invalid_credentials`; `429 too_many_attempts` shows the seconds from `Retry-After`; `503 directory_unavailable` shows "Directory unavailable"; success routes to `next` or to the role's landing page (`/staff` for admin and merchandiser, `/staff/orders` for support).
- [ ] `RequirePermission.test.jsx`: no staff session → `/staff/login?next=...`; missing permission → "Not available for your role" (no data request sent); permission present → renders.
- [ ] `StaffShell.test.jsx`: nav items per role from `GET /api/staff/me` `permissions` (admin, merchandiser, support fixtures); sign-out calls `POST /api/staff/logout` and clears in-memory state.
- [ ] `staffRoutes.test.js`: `staffRoutes.register({path, label, permission, element})` adds a nav item and a guarded route; duplicate `path` throws; an item is hidden without its permission.
- [ ] `StaffMockMode.test.jsx`: with `VITE_API_MODE=mock`, `/staff` shows "The staff console needs the backend" and makes no request.
- [ ] Build check `test_shop_bundle_has_no_staff_code` (`scripts/check-bundle.mjs` in CI): the entry chunk of `npm run build` includes no module under `src/staff/`.

## Implementation (green)

- [ ] `src/staff/StaffApp.jsx` loaded with `React.lazy` from `App.jsx` at `/staff/*`; `StaffAuthProvider` (uid, role, permissions, CSRF in memory, refreshed by `GET /api/staff/me` on load).
- [ ] `src/staff/api/staffClient.js` built on `src/api/client.js` (19/01) with the staff CSRF token; `src/staff/routes.js` registry and `RequirePermission`.
- [ ] Layout: sidebar nav, header with uid, role and sign-out, session-expiry banner 5 minutes before `expiresAt`. Valkey brand styles from the storefront.
- [ ] CloudFront: `/staff/*` serves `index.html` (SPA fallback already used by the storefront); `Cache-Control: no-store` on `/api/staff/*` (backend).

## Acceptance criteria

- [ ] `ana` (admin), a merchandiser and `sam` (support) from the seed directory each see only their nav items; typing a hidden URL shows "Not available for your role".
- [ ] Shopper pages load no staff code.

## Out of scope

The screens themselves (issues 06 to 09 and other features), MFA (18, open question).
