---
title: "[Delivery] Delivery zones and warehouses in Valkey, geohash probe, GET /api/delivery/check-serviceability"
labels: [backend, feature:delivery, valkey, geo, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["00-platform/03-valkey-clients", "00-platform/02-postgres-migrations", "17-global-commerce/01-reference-data-and-config"]
estimate: 4
start: 2027-04-14
due: 2027-04-19
---
## Context

`docs/design/features/11-delivery.md` sections 3 and 5.1. `flask delivery sync-geo` rebuilds one `geo:warehouses:<CC>` set per country and `delivery_zones` (Path Hash keyed by geohash prefix, values `zone`, `slaMinutes`, `country`) from PostgreSQL into `...:new` keys and `RENAME`s them over the live keys (a country with no warehouse loses its key). `serviceability(country, lat, lng)` = country enabled, coordinates present, `geohash_probe.lua` (`GEOADD` + `GEOHASH` + `ZREM` on `geo:drops`), `PHPREFIXES delivery_zones <hash> COUNT 1 WITHVALUES` (longest prefix first), zone `country` equal to the address country, and a warehouse in `geo:warehouses:<CC>`; otherwise `serviceable: false` with a `reason`. Warehouses and zones are per country (ADR 0016 section 5); the Hyderabad rows are demo data, Berlin and Tokyo rows are test fixtures.

## Tests to write first (red)

- [ ] Unit: location validation (lat within ±85.05112878, lng within ±180); zone prefix validation (1 to 7 geohash characters).
- [ ] `test_geohash_probe_leaves_no_member` (`tepg0f6mhy0` for 17.4156, 78.4347; `EXISTS geo:drops` is 0 when no delivery is active).
- [ ] `test_serviceability_longest_prefix` (`tepg` and `tepg0` loaded: `HYD-BANJARA`, SLA 30).
- [ ] `test_serviceability_in_three_countries` (Hyderabad `tepg0` in `IN`, Berlin `u33d` in `DE`, Tokyo `xn76` in `JP`: zone, SLA and nearest warehouse as in `11-delivery.md` section 5.1).
- [ ] `test_unserviceable_point_is_rejected` (`{"serviceable": false, "reason": "no_zone"}`).
- [ ] `test_serviceability_country_level_by_postal_code` (IN 500034 true and imprecise, IN 5000 `invalid_postal_code`, FR with a warehouse and no zone `no_zone`, GB `country_not_supported`) and `test_sync_geo_writes_zone_countries`.
- [ ] `test_zone_of_other_country_is_not_serviceable` (`DE` address with Hyderabad coordinates: `zone_in_other_country`).
- [ ] `test_country_without_warehouse_is_not_serviceable` (zone for `FR`, no warehouse: `no_warehouse`), `test_address_without_location_is_not_serviceable` (`no_location`), `test_disabled_country_is_not_serviceable` (`country_not_supported`).
- [ ] `test_geo_sync_loads_warehouses` (one set per country) and `test_sync_removes_deleted_zone_and_empty_country`.
- [ ] Contract: `GET /api/delivery/check-serviceability?country=&lat=&lng=` with valid, missing country, missing and out-of-range parameters.

## Implementation (green)

- [ ] `features/delivery/scripts/geohash_probe.lua`, `features/delivery/geo.py` (`serviceability(country, postal_code=None, lat=None, lng=None)`: coordinates for checkout, which maps `false` to `422 address_not_serviceable`; country and postal code only for feature 14's `check_availability` tool, answering country-level with `precise: false`). `sync-geo` also writes the Set `delivery:zone_countries`.
- [ ] `flask delivery sync-geo`; demo seed data (labelled demo) for the three Hyderabad warehouses and two zones in country `IN`; the `zones` and `warehouses` seed files take a `country` column.
- [ ] Registry rows: `geo:warehouses:<CC>` replaces `geo:warehouses`; transient `geo:warehouses:<CC>:new` and `delivery_zones:new`.

## Acceptance criteria

- [ ] Readers never see an empty `delivery_zones` during a sync (test reads in a loop while syncing).

## Out of scope

- Admin UI for zones, polygon-to-geohash tooling.
- Cross-border and carrier shipping.
