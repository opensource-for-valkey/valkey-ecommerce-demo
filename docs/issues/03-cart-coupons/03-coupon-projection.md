---
title: "[Cart] Coupon read model coupon:<CODE> with categories expanded to descendants"
labels: [backend, feature:cart-coupons, tdd, valkey, database]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/06-projector"]
---
## Context

Feature doc `03-cart-coupons.md` section 3 (PostgreSQL). Coupons are rows in `coupons`; the projector handles `events:coupon` and re-projects affected coupons on `events:category`. This feature owns `coupon_uses:<CODE>`: after writing the read model, the projector seeds it with `SET coupon_uses:<CODE> <used_count + pending orders with the coupon> NX`, so checkout's `INCREX` never starts from 0 while PostgreSQL already counts uses.

## Tests to write first (red)

- [ ] Integration (PG) `test_coupon_projection_expands_categories`: a coupon on Electronics lists Electronics, Smartphones and Android in `eligibleCategoryIds`.
- [ ] Integration `test_category_move_reprojects_referencing_coupons` (the ancestor query in the doc).
- [ ] Integration `test_coupon_read_model_version_guard` (stale event ignored).
- [ ] Integration `test_coupon_with_no_categories_has_empty_eligible_list`.
- [ ] Integration (PG + Valkey) `test_coupon_projection_seeds_uses_once`: `used_count` 342 plus one `pending` order (cancelled and confirmed orders not counted) → `coupon_uses:VALKEY10` = 343; after an `INCREX` to 344 another coupon event leaves 344.
- [ ] Integration `test_rebuild_reseeds_missing_counter` (`DEL coupon_uses:<CODE>`, `flask projections rebuild coupon`).

## Implementation (green)

- [ ] `features/cart/projection.py`: the recursive `jsonb_build_object` query; key `coupon:<CODE>`.
- [ ] Projector registration for aggregates `coupon` and `category`.
- [ ] `features/cart/coupons.py: seed_uses(coupon_id)` with the seed query from the feature doc and `SET ... NX`.
- [ ] Seed script for demo coupons (`VALKEY10`, `FLAT200`) through PostgreSQL + outbox.

## Acceptance criteria

- [ ] `JSON.GET coupon:VALKEY10` matches the document in the feature doc.

## Out of scope

Coupon admin API; incrementing and releasing `coupon_uses:<CODE>` (feature 10).
