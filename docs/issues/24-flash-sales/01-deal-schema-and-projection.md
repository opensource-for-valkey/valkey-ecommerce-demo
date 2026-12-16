---
title: "[Deals] Deal tables with one-deal-per-product exclusion, admin write service, deal:<uuid> projection and gate seeding"
labels: [backend, feature:flash-sales, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/06-projector", "02-catalog/01-product-read-model"]
estimate: 4
start: 2027-07-06
due: 2027-07-09
---
## Context

[Feature 24](../../design/features/24-flash-sales.md) sections 3 and 5.3. New tables `deals`, `deal_prices`, `deal_user_claims`, the `btree_gist` extension, two columns on `order_items`, and the `deal` outbox aggregate. The projector writes `deal:<uuid>`, `deals:by_end`, `deals:product:<productId>` and seeds `deal_left:<uuid>` with `SET ... NX EX`.

## Tests to write first (red)

- [ ] Migration `test_alembic_upgrade_head_creates_deal_tables` on an empty `postgres:18` (extension included).
- [ ] Integration (PG) `test_overlapping_deal_is_rejected` (`deals_product_id_tstzrange_excl`), `test_back_to_back_deals_are_allowed`, `test_cancelled_deal_does_not_block_a_new_one`.
- [ ] Integration (PG) `test_claim_beyond_quantity_returns_no_row`, `test_per_user_upsert_caps_quantity`, `test_deal_line_above_list_price_is_rejected`.
- [ ] Unit `deals/service.py` validation: window over 14 days, `percent_off` and `prices` both missing, explicit price in a disabled currency → `400 validation_error`.
- [ ] Integration (service) `test_create_deal_writes_outbox_in_same_transaction`.
- [ ] Integration (projector) `test_deal_projection_writes_json_and_sets`: `JSON.GET deal:<d>` has `startsAtTs`/`endsAtTs`; `ZSCORE deals:by_end`, `ZSCORE deals:product:<p>`.
- [ ] Integration (projector) `test_seed_does_not_overwrite_live_gate`: `deal_left:<d>` at 7 stays 7 after a `deal.updated`; a quantity increase adds the difference with `deal_release.lua`.
- [ ] Integration (projector) `test_cancel_removes_from_sets` and a stale version is ignored.

## Implementation (green)

- [ ] Alembic revision; `features/deals/{models,repo,service,keys}.py`; `platform/scripts/deal_release.lua`.
- [ ] Projector handler for `events:deal`; `outbox.aggregate` CHECK gains `deal`; relay stream `events:deal`.

## Acceptance criteria

- [ ] A deal written in PostgreSQL appears in Valkey with its gate seeded; overlapping deals can't exist.

## Out of scope

Read API (02), checkout gates (04), staff routes and screen (06).
