---
title: "[Auth] Registration with bcrypt cost 12, password policy, global profile fields and user outbox event"
labels: [backend, feature:auth, tdd, database, security]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/05-outbox-relay", "17-global-commerce/01-reference-data-and-config", "17-global-commerce/03-viewer-context", "17-global-commerce/10-address-validation"]
estimate: 5
start: 2027-01-18
due: 2027-01-22
---
## Context

Feature doc: `docs/design/features/01-auth.md` sections 3 and 4. ADR 0015. Users live in PostgreSQL; registration writes `users` and an `outbox` row `user.created` in one transaction. Password rules: conventions section 8 (12 to 128 characters, at most 72 UTF-8 bytes, bcrypt 5.0 raises `ValueError` above 72 bytes). Global accounts (ADR 0016): `users` has `country`, `currency`, `locale`, `timezone`; names are free Unicode and `last_name` may be empty; `phone` is optional E.164. Unset profile fields take the viewer context of the request (17/03), so prices do not change at sign-up.

## Tests to write first (red)

- [ ] Unit `test_password_policy`: 11 chars → `password_too_short`; 129 chars → `password_too_long`; 37 × `é` (74 bytes) → `password_too_long`; 36 × `é` (72 bytes) passes.
- [ ] Unit `test_register_request_model`: email needs one `@` and 3 to 254 chars; `firstName` 1 to 100 chars, `lastName` 0 to 100; unknown fields rejected (including the old India-only fields); `currency` must be an enabled currency, `locale` a BCP 47 tag (`de-DE` passes, `de_DE` fails), `timezone` a `zoneinfo` name.
- [ ] Unit `test_register_accepts_unicode_names_and_empty_last_name`: `愛子` with `""`, `An` / `Nguyễn`, `Zoë` / `O'Brien`; a name with a control character is rejected; names are stored NFC.
- [ ] Unit `test_register_phone_is_stored_as_e164`: `030 1234567` with `country=DE` → `+49301234567`; `+81 3-1234-5678` → `+81312345678`; `020 7946 0958` with `country=GB` → `+442079460958`; `12345` with `country=FR` → `400`; a national number with no country → `400`.
- [ ] Integration (PG) `test_register_defaults_come_from_viewer_context`: a request with `CloudFront-Viewer-Country: DE` (valid `X-Origin-Verify`) and `Accept-Language: de` stores `country=DE`, `locale=de`, `currency=EUR`; body values override each; a request with no signals stores `country` NULL and `locale` `en`.
- [ ] Integration (PG) `test_register_rejects_disabled_currency`: `currency=AED` (disabled in the seed) → `400 validation_error`.
- [ ] Contract `test_register_sets_no_consent_cookie`: the response has no `__Host-consent` cookie and writes no `consent_events` row.
- [ ] Integration (PG) `test_register_inserts_user_and_outbox_in_one_transaction`: one `users` row, one `outbox` row (`aggregate='user'`, `event_type='user.created'`, same `version`).
- [ ] Integration (PG) `test_register_stores_bcrypt_cost_12_hash`: `password_hash` starts with `$2b$12$` and `bcrypt.checkpw` accepts the password.
- [ ] Integration (PG) `test_duplicate_email_any_case_is_409`: `Aiko@Example.jp` then `aiko@example.jp` → `409 email_taken`; no second outbox row. Repeat with `Nguyễn.An@Example.vn` and `NGUYỄN.an@example.vn`.
- [ ] Contract `POST /api/auth/register`: `201` body has `user` (no `passwordHash`), `csrfToken`, `expiresAt`; error bodies use `{"error","message","details"}`.
- [ ] Integration `test_password_never_appears_in_logs` for register.

## Implementation (green)

- [ ] `features/auth/models.py`: `RegisterRequest`, `UserOut` (Pydantic, `extra="forbid"`); phone parsing with `phonenumbers` 9.0.44 through `platform/address_validation.py` (17/10); defaults from `platform/viewer.py` (17/03).
- [ ] `features/auth/passwords.py`: `hash_password` (cost 12), `check_password` with `DUMMY_HASH`.
- [ ] `features/auth/repo.py`: the `WITH u AS (INSERT ...) INSERT INTO outbox ...` statement (columns `country`, `currency`, `locale`, `timezone` included); map `23505` on `users_email_key` to `EmailTaken`.
- [ ] `features/auth/api.py`: `POST /api/auth/register`; signs the user in through the session store (issue 02) and calls the guest-cart merge hook (03-cart-coupons/04).
- [ ] Never log `/api/auth/*` bodies; `password` is redacted by feature 09's rule (name in `REDACT_FIELDS` or ending in `password`), covered by `test_password_never_appears_in_logs`.

## Acceptance criteria

- [ ] No plaintext password in PostgreSQL, Valkey or logs.
- [ ] Register → relay → projector produces `user:<uuid>` (issue 05).

## Out of scope

Email verification, password reset, address endpoints (issue 06), the preferences endpoints (17-global-commerce/03), account deletion (17-global-commerce/08).
