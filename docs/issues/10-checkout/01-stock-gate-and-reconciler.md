---
title: "[Checkout] Stock admission gate in Valkey, seeding, inventory.adjusted consumer and stock reconciler"
labels: [backend, feature:checkout, valkey, postgres, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["00-platform/03-valkey-clients", "00-platform/04-catalog-seed-postgres", "00-platform/06-projector"]
estimate: 3
start: 2027-04-12
due: 2027-04-14
---
## Context

`docs/design/features/10-checkout.md` sections 3 (Valkey) and 5.6. `stock:<productId>` is a fast gate; PostgreSQL `inventory` is the guarantee. `INCREX stock:<p> BYINT -q LBOUND 0` replies `[value, applied]`, `applied = 0` means rejected; on a missing key it replies `[0, 0]` and creates nothing.

## Tests to write first (red)

- [ ] `test_take_and_give_back`: `take(p, 3)` on 10 leaves 7; `take(p, 8)` returns False and leaves 7; `give_back(p, 3)` gives 10.
- [ ] `test_missing_gate_is_seeded_from_postgres` (`SET ... NX` with `on_hand - reserved`, then one retry).
- [ ] `test_reconciler_fixes_drift_on_second_run_only` (unchanged `inventory.version` and Valkey value).
- [ ] `test_reconciler_skips_when_version_moved` and `test_reconciler_set_ifeq_loses_to_live_checkout`.
- [ ] `test_reconciler_writes_items_in_stock_gauge` (`HSETEX metrics:gauges EX 900 ...`).
- [ ] `test_inventory_adjusted_applied_once` (duplicate stream entry ignored via `dedupe:stock:<outboxId>`).

## Implementation (green)

- [ ] `features/checkout/stock.py`: `take`, `give_back`, `seed` over the typed `increx` wrapper.
- [ ] `shop.cron stock-reconcile` (every 5 min, `lock:job:stock-reconcile`), `stock_reconcile` hash with field TTL 15 min.
- [ ] Consumer group `stock` on `events:inventory`.
- [ ] Seed every gate at deploy (`flask stock seed`, `SET ... NX`).
- [ ] Metrics `stock_reconcile_fixes_total`, `stock_reconcile_drift_units`.

## Acceptance criteria

- [ ] With the gate deliberately wrong in either direction, two reconciler runs bring it back to `on_hand - reserved`.
- [ ] No code path sets a gate without `NX` or `IFEQ`.

## Out of scope

- Admin stock editing endpoints (they only need to emit `inventory.adjusted`).
