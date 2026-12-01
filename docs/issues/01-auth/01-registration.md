---
title: "[Auth] Registration with bcrypt cost 12, password policy and user outbox event"
labels: [backend, feature:auth, tdd, database, security]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/05-outbox-relay"]
---
## Context

Feature doc: `docs/design/features/01-auth.md` sections 3 and 4. ADR 0015. Users live in PostgreSQL; registration writes `users` and an `outbox` row `user.created` in one transaction. Password rules: conventions section 8 (12 to 128 characters, at most 72 UTF-8 bytes, bcrypt 5.0 raises `ValueError` above 72 bytes).

## Tests to write first (red)

- [ ] Unit `test_password_policy`: 11 chars → `password_too_short`; 129 chars → `password_too_long`; 37 × `é` (74 bytes) → `password_too_long`; 36 × `é` (72 bytes) passes.
- [ ] Unit `test_register_request_model`: email needs one `@` and 3 to 254 chars; names 1 to 100 chars; unknown fields rejected.
- [ ] Integration (PG) `test_register_inserts_user_and_outbox_in_one_transaction`: one `users` row, one `outbox` row (`aggregate='user'`, `event_type='user.created'`, same `version`).
- [ ] Integration (PG) `test_register_stores_bcrypt_cost_12_hash`: `password_hash` starts with `$2b$12$` and `bcrypt.checkpw` accepts the password.
- [ ] Integration (PG) `test_duplicate_email_any_case_is_409`: `Priya@Example.com` then `priya@example.com` → `409 email_taken`; no second outbox row.
- [ ] Contract `POST /api/auth/register`: `201` body has `user` (no `passwordHash`), `csrfToken`, `expiresAt`; error bodies use `{"error","message","details"}`.
- [ ] Integration `test_password_never_appears_in_logs` for register.

## Implementation (green)

- [ ] `features/auth/models.py`: `RegisterRequest`, `UserOut` (Pydantic, `extra="forbid"`).
- [ ] `features/auth/passwords.py`: `hash_password` (cost 12), `check_password` with `DUMMY_HASH`.
- [ ] `features/auth/repo.py`: the `WITH u AS (INSERT ...) INSERT INTO outbox ...` statement; map `23505` on `users_email_key` to `EmailTaken`.
- [ ] `features/auth/api.py`: `POST /api/auth/register`; signs the user in through the session store (issue 02) and calls the guest-cart merge hook (03-cart-coupons/04).
- [ ] Never log `/api/auth/*` bodies; `password` is redacted by feature 09's rule (name in `REDACT_FIELDS` or ending in `password`), covered by `test_password_never_appears_in_logs`.

## Acceptance criteria

- [ ] No plaintext password in PostgreSQL, Valkey or logs.
- [ ] Register → relay → projector produces `user:<uuid>` (issue 05).

## Out of scope

Email verification, password reset, address endpoints (issue 06).
