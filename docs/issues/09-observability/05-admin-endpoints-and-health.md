---
title: "[Observability] Admin endpoints: logs, traces, errors, health with dependencies, stream backlog and hot keys"
labels: [backend, feature:observability, opensearch, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["09-observability/03-error-aggregation", "09-observability/04-recent-traces-store", "08-analytics/03-business-collector-and-hot-keys"]
estimate: 2
start: 2027-06-24
due: 2027-06-25
---
## Context

`09-observability.md` section 4. `GET /api/observability/logs` (OpenSearch `term` filters, fallback `XREVRANGE logs:app`), `/traces/:traceId` (`JSON.GET trace:<id>`), `/errors` (ranking + details), `/health` (parallel checks with 500 ms timeouts, `XINFO GROUPS` lag and pending, outbox age, `HOTKEYS GET` through the metrics client). Admin only.

## Tests to write first (red)

- [ ] Contract: each endpoint's response shape; `403` for a customer, `401` anonymous.
- [ ] `test_logs_filters_and_limit` and `test_logs_fallback_to_buffer` (`source: "buffer"` with OpenSearch stopped).
- [ ] `test_trace_not_found_after_ttl` and `test_invalid_trace_id_is_400`.
- [ ] `test_health_reports_dependencies` (OpenSearch stopped: `degraded`; PostgreSQL stopped: `down`).
- [ ] `test_health_backlog_is_lag_plus_pending`.
- [ ] `test_health_hot_keys_via_metrics_user`.

## Implementation (green)

- [ ] `features/observability/api.py`, `health.py`.

## Acceptance criteria

- [ ] `/health` answers within 1 s even when every dependency times out.

## Out of scope

- An admin UI page (frontend issue).
