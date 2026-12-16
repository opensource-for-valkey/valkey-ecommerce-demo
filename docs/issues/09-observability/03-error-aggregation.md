---
title: "[Observability] alerting consumer group: hourly error buckets errors:h:<bucket>, ZUNION over 24 h"
labels: [backend, feature:observability, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["09-observability/02-log-stream-and-opensearch-forwarder"]
estimate: 2
start: 2027-06-22
due: 2027-06-23
---
## Context

`09-observability.md` section 5.3. Fixes HACKATHON's `EXPIRE errors:24h` (conventions section 7, item 2). The `alerting` group reads `logs:app`; for `error`/`critical` lines: `ZINCRBY errors:h:<hourBucket from ts> 1 <service>:<errorType>` and `EXPIRE ... 90000 NX`; every entry is acknowledged with `XACKDEL ... ACKED`. Prometheus counter `log_errors_total{service,type}`.

## Tests to write first (red)

- [ ] Unit: member sanitising and hour bucket from `ts`.
- [ ] `test_errors_ranked_by_frequency_over_24h` (`ZUNION` of 24 buckets; a bucket 24 h back is ignored).
- [ ] `test_error_bucket_ttl_set_once` (`EXPIRE ... NX`).
- [ ] `test_non_error_lines_acked_without_counting`.
- [ ] `test_error_details_from_opensearch` (affected users via `cardinality`, newest stack via `top_hits`) and `test_errors_without_opensearch`.

## Implementation (green)

- [ ] `workers/log_alerting.py`, `features/observability/errors.py` (ranking + detail join).
- [ ] Alert `ErrorSpike`.

## Acceptance criteria

- [ ] `TTL` of every `errors:h:*` key is at most 90000 at all times.

## Out of scope

- Paging integrations.
