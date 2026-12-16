---
title: "[Observability] W3C trace IDs with OpenTelemetry, X-Trace-Id on every response, JSON logs with redaction"
labels: [backend, feature:observability, security, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton"]
estimate: 4
start: 2027-01-25
due: 2027-01-28
---
## Context

`docs/design/features/09-observability.md` sections 5.1 and 7. `opentelemetry-sdk` 1.45.2 and `opentelemetry-instrumentation-flask` 0.66b2. Requests that arrive through CloudFront (they carry `X-Origin-Verify`) always start a new trace: a WSGI middleware removes `traceparent`, `tracestate` and `baggage` before OpenTelemetry reads them and records a well-formed client value only as the span attribute `client.traceparent`. Internal calls (no `X-Origin-Verify`) continue a valid `traceparent`. An `after_request` hook sets `X-Trace-Id` (32 hex). `JsonFormatter` writes UTC timestamps, `traceId`/`spanId` and context, and `redact()` masks every key that, normalised (no `_` or `-`, lower case), is in `REDACT_FIELDS` or ends with `token`, `secret`, `password` or `apikey`; it also masks emails, international phone numbers and long digit runs. The set includes the postal address and recipient fields (`recipientName`, `line1`, `line2`, `city`, `region`, `postalCode`, `phone`) and raw client-address headers. `clientIp` is the one address field that stays, truncated by `truncate_ip` inside the formatter (IPv4 /24, IPv6 /48; addresses in free text are cut the same way), ADR 0016 section 8.

## Tests to write first (red)

- [ ] Unit: `redact` (nested, key variants, strings with emails and card numbers); hypothesis: no input email survives.
- [ ] Unit: `test_redact_covers_header_and_setting_spellings` (`Set-Cookie`, `csrfToken`, `X-CSRF-Token`, `X-Origin-Verify`, `newPassword`, `LLM_API_KEY` are redacted; `userId`, `route` are kept).
- [ ] Unit: `test_truncate_ip` (`203.0.113.77` gives `203.0.113.0`, `2001:db8:abcd:1234::9` gives `2001:db8:abcd::`, `::ffff:198.51.100.9` gives `198.51.100.0`, garbage gives an empty string), `test_clientip_truncated_in_formatter_output`, `test_ip_in_message_is_truncated`, `test_version_numbers_and_times_are_not_mangled`.
- [ ] Unit: `test_address_and_phone_fields_redacted` (`recipientName`, `line1`, `line2`, `city`, `region`, `postal_code`, `phone`, `X-Forwarded-For`; `+49 30 123456` inside a message becomes `[phone]`).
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

- [ ] A grep test over captured logs of the whole integration suite finds no password, token, email address, phone number, full IP address or card-like number.

## Out of scope

- The Valkey stream handler (issue 02), span storage (issue 04).
