---
title: "[Storefront] Live delivery tracking with EventSource on /api/delivery/:trackingId/track and a polling fallback"
labels: [frontend, feature:storefront, tdd, realtime, geo]
milestone: "M4 Checkout and delivery"
depends_on: ["19-storefront-api/04-checkout-orders-profile", "11-delivery/05-sse-tracking", "11-delivery/04-status-changes-and-read-model"]
estimate: 2
start: 2027-05-19
due: 2027-05-20
---
## Context

[Feature 19](../../design/features/19-storefront-api.md), [feature 11](../../design/features/11-delivery.md) section 4. `OrderTracking.jsx` moves a car along a fixed route with a timer. In API mode the page loads `GET /api/delivery/:trackingId`, then listens to the SSE stream: `snapshot`, `location` and `status` events with `id: <streamEntryId>`.

## Tests to write first (red)

- [ ] `adapters/delivery.contract.test.js`: the mock adapter emits the same event types and shapes as the SSE stream.
- [ ] `OrderTracking.test.jsx` with a fake `EventSource`: a `location` event moves the marker; a `status` event updates the timeline; reconnect sends `Last-Event-ID`; after three failures it polls every 15 s.
- [ ] `test_map_projection`: `lat`/`lng` map into the SVG view box and stay inside it for the delivery zone's bounds.
- [ ] `test_eventsource_closed_on_unmount`.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/delivery.js`; the map projects coordinates instead of a fixed path; the Valkey panel shows the last `GEOADD` from the event.

## Acceptance criteria

- [ ] With the courier simulator from 11-delivery posting locations, the marker moves within 1 s of each ping.

## Out of scope

A tile map (the SVG stays; no third-party map scripts under the CSP).
