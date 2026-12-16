---
title: "[Observability] Span exporter to trace:<traceId> (Lua JSON.ARRAPPEND, 200-span cap, 1 h TTL) and trace propagation through outbox and jobs"
labels: [backend, feature:observability, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["09-observability/01-trace-ids-and-json-logs", "00-platform/05-outbox-relay", "00-platform/06-projector"]
estimate: 3
start: 2027-06-15
due: 2027-06-17
---
## Context

`09-observability.md` sections 3 and 5.4. `ValkeyTraceExporter` behind a `BatchSpanProcessor` groups finished spans by trace and calls `append_spans.lua` (creates the document with TTL 3600 on first use, appends up to 200 spans, sets `truncated`, counts `spanCount`, merges the root summary). Outbox rows (`outbox.traceparent` column) and job entries carry the request's `traceparent` as a separate stream field (ADR 0006 point 7), and consumers continue the trace. `trace:<traceId>` documents are only written for server-generated trace IDs: public requests never continue a client trace (issue 01).

## Tests to write first (red)

- [ ] `test_trace_document_shape` (HACKATHON fields `traceId`, `spans`, `totalDuration`, `status`).
- [ ] `test_trace_document_capped` (250 spans: 200 stored, `truncated`, `spanCount` 250, TTL at most 3600).
- [ ] `test_concurrent_appends_keep_all_spans` (two threads, 2 x 50 spans, 100 stored).
- [ ] `test_trace_has_spans_from_api_and_projector`.
- [ ] `test_exporter_failure_does_not_affect_requests` (Valkey stopped).
- [ ] `test_span_names_have_no_ids` (Valkey spans named by command only).

## Implementation (green)

- [ ] `features/observability/scripts/append_spans.lua`, `shop/observability/exporter.py`.
- [ ] Relay copies `traceparent` to a stream field; projector, jobs and realtime start spans with it.
- [ ] `opentelemetry-instrumentation-sqlalchemy` 0.66b2 for PostgreSQL spans; Valkey spans from the client wrapper.

## Acceptance criteria

- [ ] A checkout request's trace shows api, relay and projector spans in one document.

## Out of scope

- Exporting to Jaeger/Tempo.
