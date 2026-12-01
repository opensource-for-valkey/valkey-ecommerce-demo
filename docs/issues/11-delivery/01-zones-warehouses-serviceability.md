---
title: "[Delivery] Delivery zones and warehouses in Valkey, geohash probe, GET /api/delivery/check-serviceability"
labels: [backend, feature:delivery, valkey, geo, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["00-platform/03-valkey-clients", "00-platform/02-postgres-migrations"]
---
## Context

`docs/design/features/11-delivery.md` sections 3 and 5.1. `flask delivery sync-geo` rebuilds `geo:warehouses` and `delivery_zones` (Path Hash keyed by geohash prefix) from PostgreSQL into `...:new` keys and `RENAME`s them over the live keys. Serviceability = `geohash_probe.lua` (`GEOADD` + `GEOHASH` + `ZREM` on `geo:drops`) then `PHPREFIXES delivery_zones <hash> COUNT 1 WITHVALUES` (longest prefix first).

## Tests to write first (red)

- [ ] Unit: location validation (lat within ±85.05112878, lng within ±180); zone prefix validation (1 to 7 geohash characters).
- [ ] `test_geohash_probe_leaves_no_member` (`tepg0f6mhy0` for 17.4156, 78.4347; `EXISTS geo:drops` is 0 when no delivery is active).
- [ ] `test_serviceability_longest_prefix` (`tepg` and `tepg0` loaded: `HYD-BANJARA`, SLA 30).
- [ ] `test_unserviceable_point_is_rejected` (`{"serviceable": false}`).
- [ ] `test_geo_sync_loads_warehouses` and `test_sync_removes_deleted_zone`.
- [ ] Contract: `GET /api/delivery/check-serviceability` with valid, missing and out-of-range parameters.

## Implementation (green)

- [ ] `features/delivery/scripts/geohash_probe.lua`, `features/delivery/geo.py` (`serviceability(lat, lng)` reused by checkout).
- [ ] `flask delivery sync-geo`; seed data for the three Hyderabad warehouses and two zones.
- [ ] Registry rows for the transient `geo:warehouses:new` and `delivery_zones:new`.

## Acceptance criteria

- [ ] Readers never see an empty `delivery_zones` during a sync (test reads in a loop while syncing).

## Out of scope

- Admin UI for zones.
