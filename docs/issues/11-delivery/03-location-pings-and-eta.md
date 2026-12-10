---
title: "[Delivery] POST /api/delivery/:trackingId/location: authorized pings, agent presence, stream, ETA, GET /api/delivery/eta"
labels: [backend, feature:delivery, valkey, geo, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["11-delivery/02-delivery-creation-and-assignment"]
estimate: 3
start: 2027-05-10
due: 2027-05-12
---
## Context

`11-delivery.md` sections 3 (ETA), 4 and 5.3. Authorize in PostgreSQL (assigned, active agent; active delivery), compute distance in kilometres with haversine on Valkey's radius (6372.797560856 km, equal to `GEODIST`) and `eta = ceil(d_km / speed_kmh * 3600) + handling`; the response and the stream carry `distanceKm` and a UTC ISO 8601 ETA (clients convert units and time zones), then one non-atomic GLIDE batch: `GEOADD geo:agents`, `HSETEX agents:online EX 30`, `XADD delivery_track:<t> MAXLEN ~ 10000`, `JSON.SET $.currentLocation`, `JSON.SET $.estimatedArrival`; then `PUBLISH delivery:location:<t>` with the entry ID.

## Tests to write first (red)

- [ ] Unit: `distance_km` (`HYD-WH-01` to `HYD-WH-02` 6.8456 km, Berlin warehouse to drop 0.5938 km), `eta_seconds(3.07185) == 853`, ETA strings end with `Z`, distance by status (assigned adds warehouse leg and a second handling time).
- [ ] Integration: `test_distance_matches_geodist` (100 random pairs around Hyderabad and around Berlin, under 1 mm).
- [ ] `test_ping_updates_geo_stream_read_model_and_publishes`.
- [ ] `test_ping_by_other_agent_is_404`, `test_ping_by_customer_is_404`, `test_ping_for_delivered_delivery_is_409`, `test_ping_out_of_bounds_is_400`.
- [ ] `test_agent_goes_offline_after_30_s`.
- [ ] `test_eta_updates_as_agent_moves`.
- [ ] `test_ping_before_read_model_exists_is_accepted` (JSON errors ignored, stream written).
- [ ] Contract: `GET /api/delivery/eta?from=17.43,78.41&to=17.4156,78.4347` gives 3.07 km, 15 minutes.

## Implementation (green)

- [ ] `features/delivery/eta.py`, `ping.py`; settings `DELIVERY_AVG_SPEED_KMH=20`, `DELIVERY_HANDLING_SECONDS=300`.
- [ ] Pings use the `/api` rate-limit rule of feature 12's seed (no rule of their own); `429 rate_limit_exceeded` is part of the contract test.
- [ ] Metrics `delivery_pings_total{result}`, `delivery_ping_duration_seconds`.

## Acceptance criteria

- [ ] p95 ping latency under 30 ms in the integration test.

## Out of scope

- Road routing.
