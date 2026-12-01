---
title: "[Observability] W3C trace IDs with OpenTelemetry, X-Trace-Id on every response, JSON logs with redaction"
labels: [backend, feature:observability, security, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton"]
---
## Context

`docs/design/features/09-observability.md` sections 5.1 and 7. `opentelemetry-sdk` 1.45.2 and `opentelemetry-instrumentation-flask` 0.66b2. Requests that arrive through CloudFront (they carry `X-Origin-Verify`) always start a new trace: a WSGI middleware removes `traceparent`, `tracestate` and `baggage` before OpenTelemetry reads them and records a well-formed client value only as the span attribute `client.traceparent`. Internal calls (no `X-Origin-Verify`) continue a valid `traceparent`. An `after_request` hook sets `X-Trace-Id` (32 hex). `JsonFormatter` writes UTC timestamps, `traceId`/`spanId` and context, and `redact()` masks every key that, normalised (no `_` or `-`, lower case), is in `REDACT_FIELDS` or ends with `token`, `secret`, `password` or `apikey`; it also masks emails and long digit runs.

## Tests to write first (red)

- [ ] Unit: `redact` (nested, key variants, strings with emails and card numbers); hypothesis: no input email survives.
- [ ] Unit: `test_redact_covers_header_and_setting_spellings` (`Set-Cookie`, `csrfToken`, `X-CSRF-Token`, `X-Origin-Verify`, `newPassword`, `LLM_API_KEY` are redacted; `userId`, `route` are kept).
- [ ] Unit: `JsonFormatter` (UTC with milliseconds via `converter = time.gmtime`, exception type and stack truncated to 8 KB).
- [ ] Contract: `test_every_response_has_x_trace_id` (200, 404, 500, CSRF failure).
- [ ] `test_internal_traceparent_is_kept` (`00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`, no `X-Origin-Verify`).
- [ ] `test_public_traceparent_starts_new_trace` (same header plus `X-Origin-Verify`: a new trace ID on every request, root span without parent, attribute `client.traceparent`; `garbage` is not recorded).
- [ ] `test_invalid_traceparent_is_replaced` (all zeros, `garbage`).
- [ ] `test_log_line_is_json_with_trace_id`.

## Implementation (green)

- [ ] `shop/observability/tracing.py` (TracerProvider, `ParentBased(ALWAYS_ON)`, Flask instrumentation, header hook), `logging.py` (formatter, redaction, stdout handler).
- [ ] `REDACT_FIELDS` and the suffix rule as in `09-observability.md` sections 5.1 and 7 (conventions section 8 points there).

## Acceptance criteria

- [ ] A grep test over captured logs of the whole integration suite finds no password, token, email address or card-like number.

## Out of scope

- The Valkey stream handler (issue 02), span storage (issue 04).
