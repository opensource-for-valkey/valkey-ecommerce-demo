---
title: "[Sellers] Seller applications: submit, view, withdraw, KYC stub, rate limit"
labels: [backend, feature:sellers, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["01-auth/02-sessions-and-csrf", "12-rate-limiting/01-rules-and-sync", "17-global-commerce/01-reference-data-and-config", "17-global-commerce/10-address-validation"]
estimate: 4
start: 2027-07-05
due: 2027-07-08
---
## Context

[Feature 28](../../design/features/28-sellers.md) sections 3, 4 and 5.1. A signed-in customer applies on `/become-seller`. `seller_applications` holds the business details, country and payout currency; `MockKyc` returns `passed` or `failed` synchronously. One open application per user (`seller_applications_one_open`).

## Tests to write first (red)

- [ ] Unit `test_mock_kyc_rules`: `FAIL...` fails; an invalid GSTIN for `IN` fails; a valid one passes; no tax ID passes; reference starts with `mock-`.
- [ ] Unit `test_application_body_validation`: slug `^[a-z0-9]+(-[a-z0-9]+)*$` up to 60, `https://` website, E.164 phone, postal code against `countries.postal_code_regex`, `acceptTerms` must be `true`.
- [ ] Integration (PG) `test_seller_applications_constraints`: second `submitted` row for a user fails `seller_applications_one_open`; `rejected` without reason fails; `approved` without `vendor_id` or with `kyc_status = 'failed'` fails; `touch_row` bumps `version`.
- [ ] Contract `test_customer_submits_application` → `201 {id: "sellerapp:<uuid>", status: "submitted", kycStatus}`.
- [ ] Contract `test_second_open_application_is_409` (`application_open`), `test_vendor_or_admin_cannot_apply` (`403`), `test_slug_taken_at_submit_is_409`, `test_terms_version_mismatch_is_409`, `400 unsupported_country`, `400 unsupported_currency`.
- [ ] Contract without session `401`; without CSRF `403 csrf_failed`.
- [ ] Integration `test_fourth_submission_in_a_day_is_429` with rule `('/api/seller-applications', 0, 3, 86400, 'sliding')` synced into `ratelimit:rules`.
- [ ] Contract `GET /api/seller-applications/me` lists only the caller's applications, newest first; `test_withdraw_then_reapply`; withdrawing another user's application → `404`.

## Implementation (green)

- [ ] Alembic migration: `vendors.payout_currency`, `vendors.low_stock_threshold`, `seller_applications` and indexes (`schema.sql` section "sellers").
- [ ] `features/sellers/kyc.py` (`KycProvider`, `MockKyc`, `KYC_PROVIDER` setting), `service.py` (`submit`, `list_mine`, `withdraw`), `api.py` blueprint, `models.py`.
- [ ] ID domain `sellerapp` in `ids.py`; settings `SELLER_TERMS_VERSION`, `KYC_PROVIDER`.
- [ ] Rate-limit rule row in the rules migration.

## Acceptance criteria

- [ ] A customer can submit, see and withdraw an application; a second open one is refused; KYC result is stored.

## Out of scope

Review and approval (issue 02), real KYC providers, document upload.
