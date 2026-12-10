---
title: "[Delivery] GET /api/delivery/:trackingId/track: SSE with Pub/Sub signal and stream replay"
labels: [backend, feature:delivery, valkey, realtime, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["11-delivery/03-location-pings-and-eta", "11-delivery/04-status-changes-and-read-model", "00-platform/08-notifications-sse"]
estimate: 3
start: 2027-05-14
due: 2027-05-18
---
## Context

`11-delivery.md` section 5.4. The realtime process checks access on `delivery:<trackingId>` `access`, subscribes to `delivery:location:<trackingId>` on its GLIDE Pub/Sub client, then sends a `snapshot` or replays `XRANGE delivery_track:<t> (<Last-Event-ID> + COUNT 100`. Events carry `id: <streamEntryId>`; a comment every 15 s; `event: end` after `delivered` or `failed`. Routing: Traefik sends the path regex `^/api/delivery/[^/]+/track$` to the realtime Service and CloudFront has a behaviour `/api/delivery/*/track` with the `/api/stream/*` settings (00-platform section 3, ci-cd.md); only the realtime process registers the route (`SHOP_ROUTES=realtime`).

## Tests to write first (red)

- [ ] `test_sse_receives_ping_within_500_ms`.
- [ ] `test_sse_replays_after_reconnect` (pings sent while disconnected arrive in order, none twice after client-side ID filtering).
- [ ] `test_sse_snapshot_on_first_connect`.
- [ ] `test_sse_denies_other_user` (`404`) and requires a session.
- [ ] `test_sse_ends_after_delivered`.
- [ ] `test_unsubscribe_when_last_follower_leaves`.
- [ ] `test_api_process_does_not_serve_track` (`SHOP_ROUTES=api`: generic unmatched-route `404`).
- [ ] Smoke (deploy, `scripts/smoke.sh`): `test_delivery_track_routes_to_realtime` (smoke user, unknown tracking ID through the public URL: `404 delivery_not_found`, which only the realtime route returns).

## Implementation (green)

- [ ] Realtime blueprint route; per-tracking-ID follower count in the dispatcher.
- [ ] Gauge `sse_delivery_connections`.

## Acceptance criteria

- [ ] One realtime pod (64 threads) holds 50 tracking streams and 10 notification streams and still answers `/healthz/live`.

## Out of scope

- Frontend map component (frontend issue).
