---
title: "[Sellers] Staff review: approve creates the vendor and links the user, reject, suspend"
labels: [backend, feature:sellers, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["28-sellers/01-seller-applications", "18-ldap/03-staff-sign-in", "00-platform/06-projector", "00-platform/10-notification-consumer"]
estimate: 4
start: 2027-07-14
due: 2027-07-19
---
## Context

[Feature 28](../../design/features/28-sellers.md) section 5.2. Staff with role `admin` approve or reject in one PostgreSQL transaction: lock the application and user, insert `vendors`, set `users.role = 'vendor'` and `vendor_id`, mark the application `approved`, and write outbox `vendor.created`, `user.updated`, `user.seller_approved`. The `notify` group turns `user.seller_approved` / `user.seller_rejected` into a durable notification and a stream entry.

## Tests to write first (red)

- [ ] Integration (PG) `test_approval_creates_vendor_links_user_and_writes_outbox`: vendor row with `verified = true` and `payout_currency`; `users.role = 'vendor'`; three outbox rows in one transaction.
- [ ] Integration `test_approval_is_all_or_nothing`: slug taken at approval → `409 slug_taken`, no vendor, user still `customer`, no outbox row.
- [ ] Integration `test_approval_requires_kyc_passed` → `422 kyc_not_passed`.
- [ ] Concurrency `test_two_staff_approving_at_once_one_wins`: two threads, one `200`, one `409 not_submitted`, one vendor.
- [ ] Contract `test_stale_expected_version_is_409`, `test_reject_requires_reason`, `test_user_disabled_meanwhile_is_409_user_not_eligible`.
- [ ] Contract `test_staff_support_role_cannot_review` (`403`), customer session → `401` on `/api/admin/*`.
- [ ] Integration `test_staff_lists_submitted_applications` with keyset cursor.
- [ ] Integration `test_applicant_notified_on_approval_and_rejection`: `notifications` rows of kind `seller.approved` / `seller.rejected`, `XADD notifications:<userId>` entry, `PUBLISH notify:<userId>`; a redelivered event is skipped by `dedupe:notify:<outboxId>`.
- [ ] Integration `test_vendor_read_model_has_status_and_country_and_no_pii`: after projection `JSON.GET vendor:<uuid> '$["id","name","status"]'`; no `email`, `phone`, `payoutCurrency`.
- [ ] Contract `test_suspend_and_reactivate_vendor` (`409 no_change` on a repeat).

## Implementation (green)

- [ ] `features/sellers/review.py` (`approve`, `reject`, `suspend`, `reactivate`) with the SQL of section 5.2.
- [ ] Admin endpoints under `/api/admin/seller-applications` and `/api/admin/vendors/:id/*` (staff session, CSRF).
- [ ] Projector: vendor read model gains `status`, `country`; `notify` group handles `user.seller_approved` and `user.seller_rejected`.

## Acceptance criteria

- [ ] An approved applicant is a vendor with a projected vendor page; a rejected one sees the reason; races and partial failures leave no half-created vendor.

## Out of scope

The staff screen (issue 06), vendor profile editing, several users per vendor.
