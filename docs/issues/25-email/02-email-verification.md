---
title: "[Email] Email verification: worker-minted single-use tokens hashed in Valkey, POST /api/auth/verify-email and resend"
labels: [backend, feature:email, tdd, valkey, security]
milestone: "M6 Complete shop"
depends_on: ["25-email/01-email-delivery", "01-auth/01-registration", "01-auth/04-logout-me-refresh", "01-auth/05-user-read-model", "12-rate-limiting/02-fixed-window-middleware"]
estimate: 3
start: 2027-08-09
due: 2027-08-11
---
## Context

[Feature 25](../../design/features/25-email.md) sections 3 and 5 (email verification). Registration inserts a `verify_email` row in its own transaction. When the worker sends, it mints a token (`email_token:verify:<sha256>`, 24 h) and swaps the pointer `email_token_user:verify:<userId>`. Redeeming with `GETDEL` sets `users.email_verified_at` and writes outbox `user.updated`, and the projector adds `emailVerified` to `user:<uuid>`.

## Tests to write first (red)

- [ ] Integration:
  - `test_registration_queues_one_verify_email`;
  - `test_register_succeeds_when_provider_is_down`;
  - `test_verify_token_has_24h_ttl_and_hashed_key` (the raw token is not in any key name or value).
- [ ] Contract `POST /api/auth/verify-email`:
  - valid token → `200 {"verified": true}` and `GET /api/auth/me` returns `emailVerified: true`;
  - the same token again → `400 invalid_token`;
  - an expired, unknown or malformed token → `400 invalid_token` with the same body.
- [ ] Integration:
  - `test_verify_token_bound_to_address`: a changed `emailHash` → `400 invalid_token`;
  - `test_second_verify_email_invalidates_first_link`;
  - `test_two_parallel_redeems_one_wins`.
- [ ] Contract `POST /api/auth/verify-email/resend`: `401` without a session, `403 csrf_failed` without the header, `409 already_verified`, `202` three times, then `429 too_many_requests` with `Retry-After` (`INCREX email_resend:<userId> EX 3600 ENX UBOUND 3`).
- [ ] Projection `test_user_read_model_has_email_verified_and_no_email`.
- [ ] Rate limit: the `/api/auth/verify-email/` rule (20 per 15 min per IP) applies to the unauthenticated redeem.

## Implementation (green)

- [ ] `features/email/tokens.py`: `mint(state, purpose, user_id, email_hash, ttl)` (three single commands, section 3), `redeem(state, purpose, token)`.
- [ ] 01-auth registration: call `email.enqueue(conn, user_id, "verify_email")` inside the registration transaction.
- [ ] Endpoints in `features/auth/api.py`; `emailVerified` in the `me` and login responses and in the user projection.
- [ ] `rate_limit_rules` seed row `/api/auth/verify-email/`.

## Acceptance criteria

- [ ] Register → the Mailpit message link `…/account/verify#token=…` verifies the account once; the second click shows "link already used".

## Out of scope

Blocking checkout for unverified accounts (open question 1); changing the email address.
