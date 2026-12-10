---
title: "[Delivery] delivery-archive CronJob: copy location pings to PostgreSQL and expire the stream"
labels: [backend, feature:delivery, postgres, valkey, cron, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["11-delivery/04-status-changes-and-read-model"]
estimate: 2
start: 2027-05-20
due: 2027-05-21
---
## Context

`11-delivery.md` section 5.6. Every 5 minutes: deliveries `delivered` or `failed` in the last day whose `delivery_track:<trackingId>` has no TTL; page through `XRANGE` (1000 entries), insert `kind location` entries into `delivery_locations` with `ON CONFLICT (delivery_id, recorded_at) DO NOTHING` (`recorded_at` from the entry ID time), then `EXPIRE ... 604800 NX` and `ZREM geo:drops drop:<trackingId>`.

## Tests to write first (red)

- [ ] `test_archive_is_idempotent_and_complete` (run twice: every ping once; TTL 604800).
- [ ] `test_archive_after_crash_before_expire` (second run copies again, no duplicates).
- [ ] `test_archive_skips_status_entries` and `test_archive_handles_more_than_one_page` (2500 pings).
- [ ] `test_archive_skips_active_deliveries`.

## Implementation (green)

- [ ] `shop.cron delivery-archive` (`concurrencyPolicy: Forbid`, `lock:job:delivery-archive`), `--since` option for manual catch-up.
- [ ] Metric `delivery_archive_rows_total`; alert when a stream reaches 9000 entries.

## Acceptance criteria

- [ ] After the CronJob, `delivery_locations` holds every location ping of each finished delivery.

## Out of scope

- Long-term retention policy for `delivery_locations`.
