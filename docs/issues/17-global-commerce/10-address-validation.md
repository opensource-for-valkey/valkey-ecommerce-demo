---
title: "[Global] Address validation: postal code per country and E.164 phone numbers"
labels: [backend, feature:global, tdd]
milestone: "M1 Platform and auth"
depends_on: ["17-global-commerce/01-reference-data-and-config"]
estimate: 2
start: 2027-01-11
due: 2027-01-12
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.10, ADR 0016 section 6. `platform/address_validation.py` checks what depends on the country; Pydantic (feature 01) checks types and lengths first. Used by registration, address CRUD and checkout start.

## Tests to write first (red)

- [ ] `test_valid` (11 cases): DE `10115` with `030 1234567` gives `+49301234567`; DE with `+81 3-1234-5678` gives `+81312345678`; GB `sw1a1aa` gives `SW1A 1AA` and `+442079460958`; IN `500001` with `098765 43210` gives `+919876543210`; JP `1000001` gives `100-0001` and `03-1234-5678` gives `+81312345678`; US `94105-1234` with `(202) 456-1111`; CA `k1a0b1` gives `K1A 0B1`; a country with no regex accepts free text up to 20 characters and an empty string.
- [ ] `test_invalid` (15 cases): DE `1011`, `SW1A 1AA`, empty, `10115\x00`, `10115\n10115`; IN `050001`; JP `10001`; GB `12345`; FR phone `12345`, `abc` and a 30-digit number; IN `5000` with phone `12345` returns both errors; AU (disabled) and ZZ give `country_not_supported`; a 21-character free text is refused.
- [ ] `test_regexes_in_reference_data_compile`: every `postal_code_regex` in `reference-data.sql` compiles and accepts at least one example per country.
- [ ] Contract (with 01-auth/06): `POST /api/users/me/addresses` returns `400 validation_error` with `details.fields` per failing field, and stores the normalised postal code and E.164 phone.

## Implementation (green)

- [ ] `platform/address_validation.py`: `AddressInvalid`, `Checked`, `_postal_form` (upper case, single spaces, GB, CA and JP separators), `check_address(country, postal_code, phone, ref:countries)` using `re.fullmatch` and `phonenumbers` 9.0.44.
- [ ] Add `phonenumbers` 9.0.44 to the version table (conventions section 1) and `pyproject.toml`.
- [ ] Callers (01-auth/01, 01-auth/06, 10-checkout/02) pass the merged address when `country` changes.

## Acceptance criteria

- [ ] All failing fields come back together.
- [ ] Stored phone numbers match the schema's E.164 `CHECK`.
- [ ] No regex from the database can be triggered with more than 20 input characters.

## Out of scope

Address autocomplete or verification services, geocoding (`lat` and `lng` are optional and set by the client or feature 11), serviceability and tax (17/04, 11/01).
