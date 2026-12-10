---
title: "[Platform] Notifications: per-user stream, Pub/Sub fan-out and SSE endpoint with replay"
labels: [backend, feature:platform, valkey, realtime, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/03-valkey-clients", "00-platform/07-job-queue"]
estimate: 2
start: 2027-03-03
due: 2027-03-04
---
## Context

`00-platform.md` section 5 (Notifications). Stream `notifications:<userId>` (`MAXLEN ~ 200`) holds the data; channel `notify:<userId>` only signals. The `realtime` process serves `GET /api/stream/notifications` as server-sent events.

## Tests to write first (red)

- [ ] `test_notify_appends_and_publishes`: `notify(user, kind, payload)` adds a stream entry, sets the 90-day `EXPIRE`, and publishes its ID on `notify:<userId>`.
- [ ] `test_sse_receives_live_notification` within 500 ms.
- [ ] `test_sse_replays_after_reconnect`: a notification sent while disconnected is delivered on reconnect with `Last-Event-ID`.
- [ ] `test_unread_count_and_mark_read` (`notifications_read:<userId>`).
- [ ] `test_sse_requires_session` (401 without a session cookie) and never subscribes to another user's channel.
- [ ] `test_sse_heartbeat` comment line every 15 s so CloudFront and proxies keep the connection open.

## Implementation (green)

- [ ] `platform/notify.py`, realtime blueprint, GLIDE Pub/Sub client with a dispatcher to per-connection queues.
- [ ] `GET /api/notifications`, `POST /api/notifications/read`.

## Acceptance criteria

- [ ] A realtime pod with 64 threads holds 60 open streams and still answers `/healthz/live`.

## Out of scope

Deciding which events become notifications (00-platform/10).
