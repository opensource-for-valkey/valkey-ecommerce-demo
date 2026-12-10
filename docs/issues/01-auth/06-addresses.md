---
title: "[Auth] Global delivery addresses: GET/POST/PATCH/DELETE /api/users/me/addresses with validation per country, one default and at most 10 per user"
labels: [backend, feature:auth, tdd, database, security]
milestone: "M1 Platform and auth"
depends_on: ["01-auth/02-sessions-and-csrf", "00-platform/02-postgres-migrations", "17-global-commerce/01-reference-data-and-config", "17-global-commerce/10-address-validation"]
estimate: 5
start: 2027-01-13
due: 2027-01-19
---
## Context

Feature doc `docs/design/features/01-auth.md` sections 3 (address SQL) and 4 (address endpoints). Checkout start (10-checkout/02) takes an `addressId` that must belong to the user, and last-mile delivery needs `addresses.lat`/`lng`, which are optional (both or neither, `addresses_check`). Fields: `recipient_name`, `line1`, `line2`, `city`, `region` (`''` allowed), `postal_code` (`''` allowed), `country` (enabled, FK), optional E.164 `phone`. Validation of postal code and phone is `platform/address_validation.py` (17-global-commerce/10); this issue calls it and owns the CRUD. Addresses live only in PostgreSQL `addresses`: no outbox event, no Valkey copy. One default per user is guaranteed by the partial unique index `addresses_one_default`; the service clears the old default in the same transaction before it sets a new one. `SELECT ... FROM users ... FOR UPDATE` serialises the address writes of one user, so the limit of 10 holds under concurrency.

## Tests to write first (red)

- [ ] Unit `test_address_validation`: `lat` 91, `lng` -181, `NaN`, `inf`, `lat` without `lng`, `10001` for `JP`, `SW1A 1AA` for `DE`, `label` over 40 characters, the old fields `street` and `state`, and an unknown field each give `400 validation_error`; a valid body passes.
- [ ] Integration (PG) `test_address_crud_with_global_fields`: a `JP` address (`recipientName` `愛子`, `region` `13`, `postalCode` `100-0001`), a `GB` address (`SW1A 1AA`, no region), a `DE` address with `phone` `030 1234567` stored as `+49301234567`; an address with no `lat`/`lng` is stored.
- [ ] Integration (PG) `test_address_postal_code_checked_per_country`: `100-0001` and `1000001` pass for `JP`, `10001` fails; a country with no `postal_code_regex` (`AE` in the test fixture) accepts any string up to 20 characters.
- [ ] Integration (PG) `test_address_in_disabled_country_is_422`: `US` (disabled in the seed) → `422 country_not_supported`.
- [ ] Integration (PG) `test_patch_country_revalidates_postal_code`: `DE` `10115` patched to `country=GB` → `400`; `test_patch_phone_null_clears_phone`; `test_patch_lat_lng_null_clears_both`.
- [ ] Integration (PG) `test_address_crud`: the first `POST` returns `isDefault: true`; `GET` lists the default first; `PATCH` of `city` changes only `city`; `DELETE` → `204` and the row is gone; IDs are `addr:<uuid>`.
- [ ] Integration (PG) `test_new_default_clears_old_default`: `POST` with `isDefault: true` leaves exactly one default; same for `PATCH`.
- [ ] Integration (PG) `test_eleventh_address_is_409`: `409 address_limit_reached` with `details.max = 10`.
- [ ] Concurrency (PG) `test_parallel_creates_respect_limit_and_single_default`: 20 threads `POST` with `isDefault: true` for a user with 0 addresses → 10 created, 10 `409`, one default.
- [ ] Contract `test_other_users_address_is_404` for `PATCH` and `DELETE`; a malformed or non-`addr` ID → `400 invalid_id`.
- [ ] Contract: every endpoint without a session → `401 unauthenticated`; `POST`, `PATCH`, `DELETE` without `X-CSRF-Token` → `403 csrf_failed`.
- [ ] Integration `test_address_fields_never_appear_in_logs` (`recipientName`, `line1`, `phone`, `lat`, `lng`).

## Implementation (green)

- [ ] `features/auth/addresses.py`: list, create, update (merge, then validate the merged address), delete with the SQL from the feature doc (`phone`, `lat`, `lng` cleared through `CASE WHEN :set_...`, not `coalesce`); `features/auth/models.py`: `AddressIn`, `AddressPatch`, `AddressOut` (Pydantic, `extra="forbid"`).
- [ ] Endpoints in `features/auth/api.py` under `/api/users/me/addresses`, `@login_required`.
- [ ] Log events `auth.address.created|updated|deleted` with `userId` and `addressId` only.

## Acceptance criteria

- [ ] A new user can register, add an address and use its `addr:<uuid>` in `POST /api/checkout/start`.
- [ ] A user never has more than 10 addresses or more than one default, and can't read or change another user's address.

## Out of scope

Geocoding a typed address into `lat`/`lng` (the client sends them), serviceability and tax checks (checkout start, feature 11, 17-global-commerce/04), the address validation module itself (17-global-commerce/10), the storefront address form (17-global-commerce/09).
