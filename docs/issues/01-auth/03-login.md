---
title: "[Auth] Login: reserve an attempt with INCREX before bcrypt, enumeration-safe 401, guest cart merge hook"
labels: [backend, feature:auth, tdd, valkey, security]
milestone: "M1 Platform and auth"
depends_on: ["01-auth/01-registration", "01-auth/02-sessions-and-csrf"]
estimate: 4
start: 2027-01-25
due: 2027-01-28
---
## Context

Feature doc `01-auth.md` section 5 (login sequence). `INCREX login_attempts:<sha256(lower(email))> EX 900 ENX UBOUND 5` runs **before** the password check, so parallel guesses can't exceed 5 bcrypt checks per 15 minutes; `DEL` on success. Unknown emails run bcrypt against a dummy hash. The per-IP limit is the `/api/auth/login` rule of feature 12 (30 per 15 minutes per IP, because many shoppers share one NAT or CGNAT address); the per-email counter stays here at 5 per 15 minutes.

## Tests to write first (red)

- [ ] Integration `test_login_with_wrong_password_is_401` and `test_unknown_email_and_disabled_user_get_the_same_401_body`.
- [ ] Integration `test_deleted_user_cannot_log_in`: a user with `status = 'deleted'` gets the same `401 invalid_credentials` body as a wrong password and consumes one attempt.
- [ ] Integration `test_unknown_email_takes_as_long_as_wrong_password` (medians of 5 runs within 20%).
- [ ] Integration `test_login_is_rejected_after_five_attempts_within_15_minutes`: sixth call → `429 too_many_attempts`, `Retry-After` between 1 and 900, `details.retryAfter`; the right password is rejected too while locked.
- [ ] Concurrency `test_parallel_wrong_passwords_get_exactly_five_bcrypt_checks` (50 threads, spy on `checkpw`).
- [ ] Integration `test_successful_login_deletes_attempt_counter`.
- [ ] Integration `test_login_rotates_session`: an existing session cookie is deleted and a new token is set.
- [ ] Integration (PG) `test_login_updates_last_login_and_writes_outbox`.
- [ ] Integration `test_login_merges_guest_cart_and_clears_guest_cookie`; `test_login_succeeds_when_merge_fails`.
- [ ] Integration `test_login_fails_closed_when_valkey_state_is_down` → `503 dependency_unavailable`.

## Implementation (green)

- [ ] `features/auth/service.py`: `login(email, password, ip, guest_id)`.
- [ ] `features/auth/api.py`: `POST /api/auth/login`; response `user`, `csrfToken`, `expiresAt`, `cartMerge`.
- [ ] Call `cart.service.merge_guest(user_id, guest_id)` (03-cart-coupons/04) and clear `__Host-guest`.
- [ ] Log `auth.login.failed` with `emailHash` and the truncated IP only (17/11).

## Acceptance criteria

- [ ] Max 5 login attempts per email per 15 minutes, exact under concurrency.
- [ ] Same body and similar timing for unknown email, wrong password, disabled or deleted account.

## Out of scope

Per-IP limiting itself (feature 12), CAPTCHA.
