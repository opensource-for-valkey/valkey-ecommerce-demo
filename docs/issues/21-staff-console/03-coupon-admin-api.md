---
title: "[Staff] Coupon admin API: list, create, update with If-Match, frozen terms once used, outbox to coupon:<CODE>"
labels: [backend, feature:staff-console, feature:cart-coupons, postgres, valkey, api, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/02-staff-authz-and-audit", "03-cart-coupons/03-coupon-projection", "03-cart-coupons/05-apply-coupon"]
estimate: 3
start: 2027-08-02
due: 2027-08-04
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 3, 4.1 and 6. Feature 03 has no coupon administration ("coupons are seeded or inserted by operators in PostgreSQL"), which bypasses the outbox. This issue adds `GET`, `POST /api/staff/coupons` and `PATCH /api/staff/coupons/:code`; the existing coupon projector (03/03) keeps `coupon:<CODE>` and seeds `coupon_uses:<CODE>` with `SET ... NX`. `type`, `value`, `currency`, `minOrder`, `maxDiscount` and `applicableCategoryIds` (the terms) are frozen once `used_count > 0` or a pending order holds the coupon; that rule is in the `UPDATE`'s `WHERE`.

## Tests to write first (red)

- [ ] Unit `test_coupon_frozen_fields`: changing `type`, `value`, `currency`, `minOrder`, `maxDiscount` or `applicableCategoryIds` is a change of terms; `active`, `validFrom`, `validUntil` and `usageLimit` are not.
- [ ] Contract `test_create_coupon_validation`: code upper-cased and `^[A-Z0-9]{3,32}$`; `percentage` value 1 to 100; `validUntil > validFrom`; money pairs in the coupon currency (`400 currency_mismatch`); disabled currency `400 unsupported_currency`; non-leaf category `400 invalid_category`; duplicate code `409 coupon_code_taken`.
- [ ] Integration `test_created_coupon_applies_within_1_s`: `POST` then `POST /api/cart/coupon` as a shopper succeeds within 1 s (outbox → projector).
- [ ] Integration `test_deactivated_coupon_is_rejected_at_apply` (`422 coupon_inactive`); `test_extended_valid_until_applies_again`.
- [ ] Integration (PG) `test_used_coupon_terms_are_frozen` (`used_count = 1`: `value` change → `409 coupon_in_use` with `details.fields`), `test_pending_order_freezes_coupon_terms`, `test_unused_coupon_terms_change`.
- [ ] Integration (PG) `test_usage_limit_below_used_count_is_409` (`409 usage_limit_below_used`), `test_raising_usage_limit_does_not_touch_counter` (`coupon_uses:<CODE>` unchanged).
- [ ] Contract `test_coupon_patch_requires_if_match` (`428 if_match_required`), `test_coupon_patch_stale_version_is_409`.
- [ ] Contract `test_coupon_list_filters_and_uses_now` (`usesNow` from `GET coupon_uses:<CODE>`, `usedCount` from PostgreSQL; Valkey down → `usesNow: null`).
- [ ] Integration `test_coupon_write_is_audited` (`coupon.create`, `coupon.update` with `changes`).

## Implementation (green)

- [ ] `features/staff/coupons.py`: Pydantic models, repo SQL of feature 21 section 3, outbox `coupon.created` / `coupon.updated` (aggregate `coupon`, existing).
- [ ] Endpoints on the staff blueprint with `require_staff("coupons.read" | "coupons.write")`.

## Acceptance criteria

- [ ] No coupon change in PostgreSQL happens without an outbox row and an audit row.
- [ ] A shopper never sees a coupon's discount change after it has been used.

## Out of scope

Deleting coupons (switch `active` off), bulk coupon generation, coupons per customer segment.
