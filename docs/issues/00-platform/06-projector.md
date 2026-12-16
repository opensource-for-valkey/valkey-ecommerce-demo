---
title: "[Platform] Projector: version-guarded Valkey JSON read models and rebuild command"
labels: [backend, feature:platform, valkey, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/05-outbox-relay"]
estimate: 3
start: 2027-01-06
due: 2027-01-08
---
## Context

ADR 0006. Consumer group `projector` on `events:*`; loads the current row from PostgreSQL and writes the read model with `project_json.lua` (`00-platform.md` section 4).

## Tests to write first (red)

- [ ] `test_project_json_applies_newer_version` (returns 1) and `test_project_json_ignores_older_or_equal_version` (returns 0, document unchanged).
- [ ] `test_product_update_reaches_valkey_read_model`: `UPDATE products SET price_amount = ...`; after relay + projector, `JSON.GET product:<uuid> $.price.amount` has the new price and `$.version` the row version.
- [ ] `test_read_model_matches_contract`: the product document validates against the HACKATHON product contract (Pydantic model), including `searchTags`, `popularity`, `createdAtTs`, plus the search fields `ancestorIds`, `categoryPath` and `filterAttrs {color, material}` (ADR 0007); the dataset `source` field is not projected. The stored document has no `inventory`; the API overlays available stock from `stock:<productId>` (`test_product_response_overlays_stock`).
- [ ] `test_projector_claims_abandoned_entries` with `XAUTOCLAIM` after 60 s idle (use a 1 s idle time in the test).
- [ ] `test_poison_event_goes_to_dead_letter` after 5 deliveries.
- [ ] `test_rebuild_is_safe_during_traffic`: run `flask projections rebuild product` while updates happen; final documents equal PostgreSQL.
- [ ] `test_user_read_model_has_no_password_hash_or_addresses`.

## Implementation (green)

- [ ] `workers/projector.py` with a handler registry per aggregate; `XACKDEL ... ACKED`.
- [ ] Mappers row -> contract JSON for product, category (+ `category_tree` Path Hash), vendor, user, order summary, coupon, ad, delivery.
- [ ] `flask projections rebuild <aggregate>`.

## Acceptance criteria

- [ ] Commit-to-read-model p99 under 1 s in the integration test.

## Out of scope

Search index creation (06-full-text-search/01) and embeddings (07-vector-search/01).
