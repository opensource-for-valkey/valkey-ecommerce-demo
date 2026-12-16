---
title: "[Storefront] API client, mock/API adapters and sign-in on /api/auth with cookie session and CSRF"
labels: [frontend, feature:storefront, tdd, security]
milestone: "M2 Catalog and cart"
depends_on: ["01-auth/03-login", "01-auth/04-logout-me-refresh"]
estimate: 2
start: 2027-03-11
due: 2027-03-12
---
## Context

[Feature 19](../../design/features/19-storefront-api.md). `frontend/src/helper/auth.js` signs people in inside the browser (PBKDF2 hashes in `localStorage`). In API mode the session is the backend's `__Host-session` cookie and the CSRF token stays in memory. `VITE_API_MODE=mock` keeps the static CloudFront demo working.

## Tests to write first (red)

- [ ] `api/client.test.js`: JSON error bodies become `ApiError {status, error, message, details}`; `POST`, `PUT`, `PATCH`, `DELETE` send `X-CSRF-Token`; `credentials: 'same-origin'`; `401` calls the sign-in redirect hook; `429` exposes `retryAfter`.
- [ ] `adapters/auth.contract.test.js`, run against the mock and the API adapter: `register`, `signIn`, `signOut`, `me`; same results and error codes (`email_taken`, `invalid_credentials`, `too_many_attempts`).
- [ ] `Account.test.jsx`: the form shows the server's message; the lockout message shows `Retry-After` seconds.
- [ ] `test_api_mode_stores_no_session_in_storage`: after sign-in in API mode, `localStorage` and `sessionStorage` contain no token, CSRF value or password hash.
- [ ] `RequireAuth.test.jsx`: unchanged behaviour (`/account?next=`), `safeNext` still refuses `//evil.example`.

## Implementation (green)

- [ ] `src/api/client.js`, `src/api/adapters/{mock,api}/auth.js`, `AdapterProvider` chosen by `import.meta.env.VITE_API_MODE`.
- [ ] `vite.config.js` dev proxy `/api` → `http://127.0.0.1:8000`.
- [ ] `helper/auth.js` becomes the mock adapter; components import only the adapter hook.

## Acceptance criteria

- [ ] With the backend running, register → sign out → sign in works through the dev proxy, and the cookie is `HttpOnly`.
- [ ] `npm test` and `npm run build` pass in both modes; the bundle has no `new Function`.

## Out of scope

Profile and addresses (19-storefront-api/04).
