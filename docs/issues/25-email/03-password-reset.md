---
title: "[Email] Password reset: forgot without enumeration, 30-minute single-use token, reset ends every session"
labels: [backend, feature:email, tdd, valkey, security]
milestone: "M6 Complete shop"
depends_on: ["25-email/01-email-delivery", "25-email/02-email-verification", "01-auth/03-login", "01-auth/02-sessions-and-csrf", "12-rate-limiting/04-sliding-and-token-bucket"]
estimate: 4
start: 2027-08-26
due: 2027-08-31
---
## Context

[Feature 25](../../design/features/25-email.md) sections 4, 5 (password reset), 6 and 7.

- `POST /api/auth/password/forgot` always answers `202` after at least `FORGOT_MIN_RESPONSE_MS`.
- It reserves `INCREX pwreset_req:<emailHash> EX 3600 ENX UBOUND 3` and queues a `password_reset` email only for an active account under the limit.
- `POST /api/auth/password/reset`:
  1. validates the new password;
  2. `GETDEL email_token:reset:<sha256>`;
  3. updates `password_hash` with outbox `user.password_changed` and queues `password_changed`;
  4. after the commit, revokes every session and clears `login_attempts:<emailHash>`.

## Tests to write first (red)

- [ ] Contract `test_forgot_same_response_for_unknown_and_known_email`: the same status, body and headers for an unknown address, an active one, a disabled one and one over the limit.
- [ ] Contract `test_forgot_timing_is_flat`: the medians of 50 calls per case are within 20 ms.
- [ ] Integration:
  - `test_fourth_forgot_in_an_hour_sends_nothing`;
  - `test_forgot_for_unknown_email_writes_no_row`;
  - `test_reset_token_expires_after_30_minutes`;
  - `test_second_reset_email_invalidates_first_link`.
- [ ] Contract `POST /api/auth/password/reset`:
  - weak password → `400 password_too_short`, and the token still works afterwards;
  - `400 password_too_long`;
  - an unknown or used token → `400 invalid_token`;
  - success → `204`, the old password fails at login, and the new one works.
- [ ] Integration:
  - `test_reset_logs_out_every_session` (three sessions → `HLEN user_sessions:<userId>` is 0 and every old cookie gets `401`);
  - `test_reset_clears_login_attempts`;
  - `test_two_parallel_resets_with_one_token_one_wins`;
  - `test_reset_queues_password_changed_without_link`.
- [ ] Failure: `valkey-state` paused → `forgot` and `reset` return `503` (fail closed); PostgreSQL down after `GETDEL` → `503` and the password is unchanged.
- [ ] Privacy `test_token_not_in_log_records` for both endpoints.

## Implementation (green)

- [ ] `features/auth/password_reset.py`: `request_reset`, `reset_password`, and response padding with a monotonic clock.
- [ ] Endpoints. `rate_limit_rules` row `('/api/auth/password/', 10, 10, 900, 'sliding')`; add `/api/auth/password/` to `FAIL_CLOSED`.
- [ ] Settings `FORGOT_MIN_RESPONSE_MS` (default 300) and `PASSWORD_RESET_TTL_SECONDS` (default 1800).

## Acceptance criteria

- [ ] Forgot → Mailpit link → new password → every other browser is signed out; a second use of the link fails.

## Out of scope

Password change while signed in (needs the current password; a later issue), staff passwords (LDAP, feature 18).
