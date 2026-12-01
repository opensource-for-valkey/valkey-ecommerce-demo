---
title: "[Auth] Delivery addresses: GET/POST/PATCH/DELETE /api/users/me/addresses with one default and at most 10 per user"
labels: [backend, feature:auth, tdd, database, security]
milestone: "M1 Platform and auth"
depends_on: ["01-auth/02-sessions-and-csrf", "00-platform/02-postgres-migrations"]
---
## Context

Feature doc `docs/design/features/01-auth.md` sections 3 (address SQL) and 4 (address endpoints). Checkout start (10-checkout/02) takes an `addressId` that must belong to the user, and delivery needs `addresses.lat`/`lng` (NOT NULL). Addresses live only in PostgreSQL `addresses`: no outbox event, no Valkey copy. One default per user is guaranteed by the partial unique index `addresses_one_default`; the service clears the old default in the same transaction before it sets a new one. `SELECT ... FROM users ... FOR UPDATE` serialises the address writes of one user, so the limit of 10 holds under concurrency.

## Tests to write first (red)

- [ ] Unit `test_address_validation`: `lat` 91, `lng` -181, `NaN`, `inf`, postal code `012345` (country `IN`), `label` over 40 characters and an unknown field each give `400 validation_error`; a valid body passes.
- [ ] Integration (PG) `test_address_crud`: the first `POST` returns `isDefault: true`; `GET` lists the default first; `PATCH` of `city` changes only `city`; `DELETE` → `204` and the row is gone; IDs are `addr:<uuid>`.
- [ ] Integration (PG) `test_new_default_clears_old_default`: `POST` with `isDefault: true` leaves exactly one default; same for `PATCH`.
- [ ] Integration (PG) `test_eleventh_address_is_409`: `409 address_limit_reached` with `details.max = 10`.
- [ ] Concurrency (PG) `test_parallel_creates_respect_limit_and_single_default`: 20 threads `POST` with `isDefault: true` for a user with 0 addresses → 10 created, 10 `409`, one default.
- [ ] Contract `test_other_users_address_is_404` for `PATCH` and `DELETE`; a malformed or non-`addr` ID → `400 invalid_id`.
- [ ] Contract: every endpoint without a session → `401 unauthenticated`; `POST`, `PATCH`, `DELETE` without `X-CSRF-Token` → `403 csrf_failed`.
- [ ] Integration `test_address_fields_never_appear_in_logs` (`street`, `lat`, `lng`).

## Implementation (green)

- [ ] `features/auth/addresses.py`: list, create, update, delete with the SQL from the feature doc; `features/auth/models.py`: `AddressIn`, `AddressPatch`, `AddressOut` (Pydantic, `extra="forbid"`).
- [ ] Endpoints in `features/auth/api.py` under `/api/users/me/addresses`, `@login_required`.
- [ ] Log events `auth.address.created|updated|deleted` with `userId` and `addressId` only.

## Acceptance criteria

- [ ] A new user can register, add an address and use its `addr:<uuid>` in `POST /api/checkout/start`.
- [ ] A user never has more than 10 addresses or more than one default, and can't read or change another user's address.

## Out of scope

Geocoding a typed address into `lat`/`lng` (the client sends them), serviceability checks (checkout start, feature 11), the storefront address form.
