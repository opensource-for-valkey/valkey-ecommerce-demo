---
title: "[Auth] Session store: HSETEX create, HGETEX sliding validation of all fields, CSRF check"
labels: [backend, feature:auth, tdd, valkey, security]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/03-valkey-clients"]
estimate: 5
start: 2026-12-28
due: 2027-01-05
---
## Context

Feature doc `01-auth.md` sections 3, 5 and 7. Token `secrets.token_urlsafe(32)`; key `session:<sha256(token)>` with fields `userId csrf createdAt ip`; index `user_sessions:<userId>` (hash, one field per token hash, field TTL). Validation must re-time **all four** fields: `HGETEX` only re-times the fields it lists (conventions section 7, bug 1).

## Tests to write first (red)

- [ ] Integration `test_create_session_writes_four_fields_with_24h_ttl`: `HTTL session:<hash> FIELDS 4 ...` → `[86400]*4`; `user_sessions:<userId>` has the token-hash field.
- [ ] Integration `test_session_key_never_contains_the_token`: `SCAN 0 MATCH *<token>*` finds nothing.
- [ ] Integration `test_validation_slides_every_session_field`: `HEXPIRE` all fields to 100 s, validate, all four back at 86400.
- [ ] Integration `test_session_expires_after_24h_without_requests`: `HPEXPIRE` fields to 500 ms, sleep 1 s → anonymous, key gone.
- [ ] Integration `test_unknown_session_returns_array_of_nils_and_creates_nothing`.
- [ ] Integration `test_session_older_than_30_days_is_ended`.
- [ ] Contract `test_unsafe_request_without_csrf_is_403`, wrong token 403, right token passes, `GET` needs none.
- [ ] Contract `test_cookie_attributes`: `__Host-session`, `Secure; HttpOnly; SameSite=Lax; Path=/`, no `Domain`.
- [ ] Integration `test_valkey_down_protected_route_503_public_route_anonymous`.
- [ ] Integration `test_session_of_deleted_user_is_rejected`: `JSON.SET user:<uuid> $.status '"deleted"'` → next request anonymous, `session:<hash>` and its index field deleted (the status check covers `disabled` and `deleted`: anything but `active`).
- [ ] Integration `test_session_of_disabled_read_model_is_rejected`: `JSON.SET user:<uuid> $.status '"disabled"'` → next request anonymous, `session:<hash>` and its index field deleted; a missing `user:<uuid>` keeps the session valid.

## Implementation (green)

- [ ] `features/auth/sessions.py`: `create_session`, `validate`, `logout`, `revoke_all_sessions` over the `clients/valkey.py` wrappers (`hsetex`, `hgetex`, `hexpire`); create and logout use `Batch(is_atomic=True)`; `validate` sends `HEXPIRE user_sessions:<userId>` and `JSON.GET user:<uuid> $.status` in one `Batch(is_atomic=False)`.
- [ ] `before_request` hook (after trace ID, before the rate limiter): sets `g.user_id`, `g.session`; enforces `X-CSRF-Token` with `hmac.compare_digest` on unsafe methods.
- [ ] `@login_required` decorator → `401 unauthenticated`.
- [ ] Setting `SESSION_COOKIE_SECURE` (false locally: cookie name `session`, no `Secure`).
- [ ] ACL: covered by the `app-api` role in 00-platform section 7 (the only role definition); this feature needs keys `session:*`, `user_sessions:*`, `login_attempts:*`, `user:*` (read) and no channels.

## Acceptance criteria

- [ ] One `HGETEX` plus one `HEXPIRE` on `user_sessions` per authenticated request (the `HEXPIRE` shares a pipeline with the status read); no other session round trips.
- [ ] Only the token hash is stored in Valkey.

## Out of scope

Login and logout endpoints (issues 03, 04).
