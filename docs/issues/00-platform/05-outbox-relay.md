---
title: "[Platform] Transactional outbox relay: PostgreSQL outbox to Valkey Streams"
labels: [backend, feature:platform, valkey, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/03-valkey-clients"]
estimate: 3
start: 2026-12-28
due: 2026-12-30
---
## Context

ADR 0006. The relay publishes `shop.outbox` rows to `events:<aggregate>` streams and marks them published. One active relay through the leader lock `lock:job:relay`.

## Tests to write first (red)

- [ ] `test_relay_publishes_in_id_order`: three outbox rows become three entries in `events:product` with fields `outboxId type aggregateId version traceparent payload` (`traceparent` omitted when the row has none), in `id` order.
- [ ] `test_relay_marks_rows_published` and leaves rows of a rolled-back transaction untouched (they never exist).
- [ ] `test_relay_wakes_on_notify`: an insert is published within 200 ms (LISTEN), and within 1.5 s with LISTEN disabled (poll).
- [ ] `test_relay_crash_after_xadd_republishes`: simulate a failure between `XADD` and `COMMIT`; the row is published again (duplicate entry, same `outboxId`).
- [ ] `test_relay_leader_lock`: with two relays, only the lock holder publishes; after the holder stops, the other takes over within 10 s; lock release uses `DELEX ... IFEQ`.
- [ ] `test_outbox_prune` deletes rows published more than 7 days ago only.
- [ ] `test_groups_exist_before_first_publish`: `flask streams init` creates every group of 00-platform section 3 with ID `0` and `MKSTREAM`; an entry published before any consumer starts reaches every group; a second run is a no-op (`BUSYGROUP` ignored).

## Implementation (green)

- [ ] `workers/relay.py`: `LISTEN outbox`, batch `SELECT ... FOR UPDATE SKIP LOCKED LIMIT 500`, `XADD ... MAXLEN ~ 1000000`, `UPDATE ... SET published_at`.
- [ ] `flask streams init` (run by the pre-deploy Job as `ops`; processes never create groups).
- [ ] `platform/leader.py`: `SET NX PX`, renew with `SET ... IFEQ ... PX`, release with `DELEX ... IFEQ`.
- [ ] Metrics `outbox_unpublished_rows`, `outbox_oldest_unpublished_seconds`.

## Acceptance criteria

- [ ] p99 commit-to-`XADD` under 200 ms in the integration test.

## Out of scope

Projections and consumers (issue 06 and the feature issues).
