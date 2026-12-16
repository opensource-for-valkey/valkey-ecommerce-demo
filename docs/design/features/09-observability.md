# 09. Observability with OpenSearch

> HACKATHON.md: Challenge 9. Depends on: 00-platform (Valkey clients, consumer groups, jobs process), 01-auth, 21-staff-console (`require_staff`), 08-analytics (metrics user, Prometheus).

## 1. Goal and scope

Every request gets a trace ID that comes back in `X-Trace-Id` and appears on every log line and span it causes, in every process. Logs are JSON, free of secrets and personal data (IP addresses are cut to a network prefix before they leave the process, ADR 0016 section 8), buffered in a Valkey stream and forwarded to OpenSearch without loss during OpenSearch outages. Errors are counted and ranked by frequency over the last 24 hours, with stack traces and the number of affected users. An admin can look up recent logs, a recent trace, the top errors and the health of every dependency.

In scope: trace ID handling (W3C `traceparent`), OpenTelemetry SDK spans, the recent-trace store `trace:<traceId>`, the JSON log formatter with redaction, the `logs:app` stream and its two consumer groups (`log-forwarder`, `alerting`), OpenSearch index template and queries, error aggregation `errors:h:<bucket>`, the four admin endpoints.

Out of scope: a full tracing backend (Jaeger, Tempo); traces older than 1 hour are not kept. Log retention beyond OpenSearch's 30-day policy. Alert routing (Alertmanager receivers).

### Changes from HACKATHON.md

| HACKATHON.md | This design | Why |
|--------------|-------------|-----|
| `ZINCRBY errors:24h 1 ...` then `EXPIRE errors:24h 86400` | `ZINCRBY errors:h:<hourBucket> 1 <service>:<errorType>`, `EXPIRE errors:h:<hourBucket> 90000 NX`, read with `ZUNION` over the 24 latest buckets | Refreshing the TTL on every error keeps the set forever and it never forgets old errors (conventions section 7, item 2) |
| `XADD logs:app * ...` then a separate `XTRIM logs:app MAXLEN ~ 100000` | `XADD logs:app MAXLEN ~ 100000 * ...` | One command; the stream never grows past the cap between trims |
| `XACK` in one example, `XACKDEL ... ACKED` in another | `XACKDEL logs:app <group> ACKED IDS n ...`, only after OpenSearch accepted the entry | With two groups, `XACK` never deletes, so the stream is always 100,000 entries and trimming drops lines the forwarder has not sent. With `ACKED`, an entry is deleted once both groups are done, so the stream holds only the backlog |
| `traceId "trc_abc123"` | 32 lowercase hex characters, the W3C trace-id | Interoperates with `traceparent`, OpenTelemetry and OpenSearch Observability |
| `JSON.SET trace:{traceId} $ '{... all spans ...}'` | Spans appended by a Lua script with `JSON.ARRAPPEND`, at most 200 spans, `truncated` flag, TTL 1 h set when the document is created | Spans end in different threads and processes at different times; replacing the whole document from each would lose the others' spans |
| `XREADGROUP ... BLOCK 5000` | On a dedicated GLIDE client with `request_timeout` 7000 ms | A blocking read on the shared client stalls every other command of the process (conventions section 9) |
| `HOTKEYS GET` in the health endpoint | Through the `metrics` ACL user (`+hotkeys\|get`) | The command is `@admin`; the api user gets `NOPERM` |
| "Trace ID per request, propagated through all internal calls" (no rule for a `traceparent` sent by the browser) | Requests that arrive through CloudFront (they carry `X-Origin-Verify`) always start a new trace; the client's `traceparent` is kept only as the span attribute `client.traceparent`. Only internal calls (no `X-Origin-Verify`, from inside the cluster) continue an incoming trace | A client-chosen trace ID could be reused on every request (it must never act as a uniqueness key, conventions section 9) and would let a caller add spans to another request's `trace:<traceId>` document |
| (not shown) | Backlog alert on `lag + pending` | `XINFO GROUPS` reports `lag 0` for entries that were delivered but not acknowledged (verified: `pending 2, lag 0`) |

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Structured JSON logs with correlation IDs, timestamps, severity, context | `JsonFormatter` (section 3): `ts` (UTC, ms), `level`, `service`, `event`, `message`, `traceId`, `spanId`, context fields | `test_log_line_is_json_with_trace_id` |
| Trace ID per request, propagated through all internal calls | Public requests (through CloudFront) start a new trace; internal calls continue a valid `traceparent` through the OpenTelemetry Flask instrumentation; outbox rows and jobs carry `traceparent` as a separate stream field so consumers continue the trace | `test_trace_id_generated`, `test_internal_traceparent_is_kept`, `test_public_traceparent_starts_new_trace`, `test_trace_continues_in_projector` |
| Error tracking: stack traces, frequency, affected users | Frequency: `errors:h:<bucket>` + `ZUNION`; stack trace and affected users: OpenSearch `multi_terms` + `cardinality` + `top_hits` | `test_errors_ranked_by_frequency_over_24h`, `test_error_details_from_opensearch` |
| Log buffering in Valkey Streams before OpenSearch | `logs:app`, consumer group `log-forwarder` | `test_logs_reach_opensearch` |
| All requests have a unique trace ID in `X-Trace-Id` | `after_request` hook on every blueprint, including errors | `test_every_response_has_x_trace_id` (also 404 and 500) |
| Logs buffered and forwarded to OpenSearch | Section 5.2 | `test_logs_reach_opensearch` |
| No logs lost during brief OpenSearch outages | Entries stay pending until OpenSearch accepts them; resent with the stream entry ID as `_id` (no duplicates); buffer of about 16 min at 100 lines/s; alert at half full | `test_outage_then_recovery_loses_nothing`, `test_resend_does_not_duplicate` |
| Errors aggregated and ranked by frequency | `GET /api/observability/errors` | `test_errors_ranked_by_frequency_over_24h` |
| Trace data shows the full request lifecycle across services | `trace:<traceId>` collects spans from api, realtime, relay, projector and jobs (`service` per span) | `test_trace_has_spans_from_api_and_projector` |
| `GET /api/observability/logs?level=&service=&limit=` | Section 4, admin | contract test |
| `GET /api/observability/traces/:traceId` | Section 4, admin | contract test |
| `GET /api/observability/errors` | Section 4, admin | contract test |
| `GET /api/observability/health` | Section 4, admin; dependencies, stream backlog, hot keys | contract test |
| Two consumer groups on one stream, delete only after both | `log-forwarder` and `alerting`, `XACKDEL ... ACKED` | `test_entry_deleted_after_both_groups` |

## 3. Data model

### PostgreSQL

None owned. Logs and traces are not business facts. The `outbox.traceparent` column (`schema.sql`) holds the W3C trace context of the request that wrote the row; the relay copies it into its own stream field `traceparent`, never into `payload` (ADR 0006 point 7).

### OpenSearch

OpenSearch 3.10.1, single node, security plugin on (TLS, internal users). Index per UTC day `logs-app-YYYY.MM.DD`, created from this template (verified with opensearch-py 3.2.0):

```python
TEMPLATE = {
    "index_patterns": ["logs-app-*"],
    "template": {
        "settings": {"number_of_shards": 1, "number_of_replicas": 0},
        "mappings": {
            "dynamic": False,
            "properties": {
                "ts": {"type": "date"}, "level": {"type": "keyword"}, "service": {"type": "keyword"},
                "event": {"type": "keyword"}, "message": {"type": "text"}, "traceId": {"type": "keyword"},
                "spanId": {"type": "keyword"}, "userId": {"type": "keyword"}, "route": {"type": "keyword"},
                "clientIp": {"type": "ip"},          # already truncated: IPv4 /24, IPv6 /48 (section 7)
                "status": {"type": "short"}, "durationMs": {"type": "float"},
                "error": {"properties": {"type": {"type": "keyword"}, "stack": {"type": "text", "index": False}}},
            },
        },
    },
}
```

`dynamic: false` keeps unknown fields in `_source` without mapping them, so a new log field can't cause a mapping conflict. A value of the wrong type for a mapped field is still refused (verified: `"status": "not-a-number"` was rejected with a 4xx item status, and the forwarder acknowledged it as a poison entry, section 5.2). **Retention is 30 days** (ADR 0016 section 8). An Index State Management policy deletes a daily index 30 days after its creation, so the oldest line is at most 31 days old. The policy attaches itself to every new `logs-app-*` index through `ism_template`. Verified on OpenSearch 3.10.1 (security plugin off): the policy below was accepted, a new index `logs-app-2026.12.02` showed `policy_id: logs-app-30d`, `enabled: true` in `_plugins/_ism/explain`. **Not verified:** the actual deletion after 30 days (it can't be waited for in a test); the nightly test (`test_ism_policy_attached_and_30_days`) checks the policy document and the attachment, and an operator can list `GET _cat/indices/logs-app-*?h=index,creation.date.string` to confirm none is older than 31 days.

```json
{"policy": {"description": "Delete application logs after 30 days", "default_state": "hot",
  "states": [{"name": "hot", "actions": [], "transitions": [{"state_name": "delete", "conditions": {"min_index_age": "30d"}}]},
             {"name": "delete", "actions": [{"delete": {}}], "transitions": []}],
  "ism_template": [{"index_patterns": ["logs-app-*"], "priority": 100}]}}
```

`clientIp` has the `ip` type. Verified: `203.0.113.0` and `2001:db8:abcd::` index; a value in CIDR form (`203.0.113.0/24`) is refused with 400, so the formatter writes the network address without a prefix length; a `term` query `{"clientIp": "203.0.113.0/24"}` finds every line of that /24.

OpenSearch users (security plugin): `log-forwarder` (write to `logs-app-*`, manage the template) and `shop-reader` (read `logs-app-*`) for the admin endpoints. Passwords come from Kubernetes Secrets (`.env` locally).

### Valkey

All keys on `valkey-state`. Verified with GLIDE 2.6.0 and `valkey-cli` against Valkey 9.2.0.

| Key | Command | Reply (verified) |
|-----|---------|------------------|
| `logs:app` | `XGROUP CREATE logs:app log-forwarder 0 MKSTREAM`, `XGROUP CREATE logs:app alerting 0 MKSTREAM`, run by `flask streams init` (as `ops`) in the pre-deploy Job before any process starts; `BUSYGROUP` is ignored. The forwarder and alerting processes never create groups | `OK`; a second run gives `BUSYGROUP Consumer Group name already exists` |
| | `XADD logs:app MAXLEN ~ 100000 * level error service api traceId 4bf92f3577b34da6a3ce929d0e0e4736 doc '<json line>'` | entry ID |
| | `XREADGROUP GROUP log-forwarder fw-1 COUNT 500 BLOCK 5000 STREAMS logs:app >` (dedicated client) | entries |
| | `XREADGROUP GROUP log-forwarder fw-1 COUNT 500 STREAMS logs:app 0` | this consumer's pending entries; an entry trimmed by `MAXLEN` comes back with no fields |
| | `XACKDEL logs:app log-forwarder ACKED IDS 2 <id1> <id2>` while `alerting` still holds them | `[2, 2]`: acknowledged, kept |
| | `XACKDEL logs:app alerting ACKED IDS 1 <id1>` | `[1]`: deleted (`XLEN` 2 to 1); repeated: `[-1]` |
| | `XACKDEL` of a pending ID whose entry was trimmed | `[1]` |
| | `XINFO GROUPS logs:app` | per group `pending`, `lag`, `entries-read`; `lag` excludes pending entries |
| | `XAUTOCLAIM logs:app log-forwarder fw-2 60000 0-0 COUNT 500` | entries idle 60 s from a dead consumer |
| `errors:h:<bucket>` | `ZINCRBY errors:h:1747904400 1 cart:InvalidCoupon`, `EXPIRE errors:h:1747904400 90000 NX` | `1`, `1` (`TTL` 90000) |
| | `ZUNION 24 errors:h:<h> errors:h:<h-3600> ... WITHSCORES` | union with summed scores, ascending by score; a 25th-hour bucket is not included (verified: a score of 100 in the bucket 24 h back was absent) |
| `trace:<traceId>` | Lua `append_spans.lua` (below) | span count kept |
| | `JSON.GET trace:<id>` | the document |

Memory: 100,000 entries with a 355-byte JSON line plus the four indexed fields used 45.8 MB (`MEMORY USAGE logs:app SAMPLES 0`), about 460 bytes per entry.

**Buffer duration.** With `XACKDEL ... ACKED`, the stream holds only entries some group has not finished, so `MAXLEN ~ 100000` bounds the backlog. Expected log rate in v1: two api pods with one access line and about one application line per request, plus workers, about 40 lines/s at 20 requests/s and 100 lines/s at peak. The buffer then covers 100,000 / 100 = 1000 s (about 16 min) of OpenSearch downtime at peak and about 41 min at 40 lines/s. `LogForwarderBacklog` fires when `lag + pending` passes 50,000 (half full), which leaves about 8 minutes at peak. Lines trimmed after that are still in the pods' stdout (Kubernetes container logs) for manual recovery, and the forwarder counts them in `logs_lost_total`. Raising `MAXLEN` costs about 46 MB per 100,000 entries.

Error member format: `<service>:<errorType>`, both matching `^[A-Za-z0-9_.-]{1,64}$` (anything else becomes `unknown`), so member names are bounded and contain no user data.

Recent-trace document, appended by `features/observability/scripts/append_spans.lua` (verified through GLIDE `Script` + `invoke_script`: two calls with 3 spans each and a cap of 5 gave `spanCount` 6, 5 spans stored, `truncated` true, the root summary merged in, TTL 3600):

```lua
-- KEYS[1] = trace:<traceId>; ARGV[1] = traceId, ARGV[2] = max spans, ARGV[3] = TTL seconds,
-- ARGV[4] = JSON array of spans, ARGV[5] = root summary JSON or '' (set when the root span ends)
if server.call('EXISTS', KEYS[1]) == 0 then
  server.call('JSON.SET', KEYS[1], '$', '{"spans":[],"spanCount":0,"truncated":false}')
  server.call('JSON.SET', KEYS[1], '$.traceId', cjson.encode(ARGV[1]))
  server.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
end
local spans = cjson.decode(ARGV[4])
local len = tonumber(server.call('JSON.ARRLEN', KEYS[1], '$.spans')[1])
local max = tonumber(ARGV[2])
for i = 1, #spans do
  if len >= max then
    server.call('JSON.SET', KEYS[1], '$.truncated', 'true')
    break
  end
  server.call('JSON.ARRAPPEND', KEYS[1], '$.spans', cjson.encode(spans[i]))
  len = len + 1
end
server.call('JSON.NUMINCRBY', KEYS[1], '$.spanCount', #spans)
if ARGV[5] ~= '' then
  server.call('JSON.MERGE', KEYS[1], '$', ARGV[5])
end
return len
```

Two details found while testing: `JSON.ARRLEN` with a `$` path returns an array, so the script takes element 1; and `cjson.encode` turns an empty Lua table into `{}`, not `[]`, so the initial document is a literal string. The TTL is set once, when the first span arrives, so a trace expires 1 h after it started, however many spans follow.

Document shape (HACKATHON's fields kept: `traceId`, `spans`, `totalDuration`, `status`):

```json
{
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "rootSpan": "POST /api/cart/coupon",
  "totalDuration": 45.2,
  "status": "error",
  "spanCount": 3,
  "truncated": false,
  "spans": [
    {"spanId": "f5cf7a01b3e1bffb", "parentSpanId": null, "service": "api", "name": "POST /api/cart/coupon", "durationMs": 45.2, "status": "error"},
    {"spanId": "0a1b2c3d4e5f6071", "parentSpanId": "f5cf7a01b3e1bffb", "service": "api", "name": "validateCoupon", "durationMs": 12.0, "status": "error"},
    {"spanId": "1b2c3d4e5f607182", "parentSpanId": "0a1b2c3d4e5f6071", "service": "api", "name": "valkey JSON.GET", "durationMs": 2.0, "status": "ok"}
  ]
}
```

Span names never contain key names or IDs (`valkey JSON.GET`, not `JSON.GET coupon:VALKEY10` as in HACKATHON), so traces don't copy user data.

#### Shared rules this feature relies on (decided)

- ADR 0006 point 7: an outbox row's trace context is the `outbox.traceparent` column, published as a separate stream field `traceparent`; job entries (`jobs:<queue>`) carry the same field. Payload contracts (feature 10's `order.confirmed`) stay exact. Consumers start their span with that parent.
- Conventions section 9: public requests start a new trace (section 5.1); a trace ID is never used as a uniqueness key.
- Conventions section 1: `opentelemetry-instrumentation-sqlalchemy` 0.66b2 (exists on PyPI, verified with `pip download`).
- Conventions section 8: `REDACT_FIELDS` and the suffix rule are the ones in section 7 (list) and section 5.1 (code).

## 4. API

All four endpoints: session with `users.role = 'admin'`, otherwise `401` / `403 forbidden`. Every response, from every route and every error handler, carries `X-Trace-Id`.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/observability/logs` | admin | `level=debug\|info\|warning\|error\|critical`, `service=<[a-z0-9-]{1,40}>`, `traceId=<32 hex>`, `from`, `to` (ISO 8601, default last hour, at most 24 h), `limit=1..200` (default 50) | `200 {"source": "opensearch" \| "buffer", "items": [log documents, newest first]}` | `400 invalid_parameter` |
| GET | `/api/observability/traces/:traceId` | admin | `traceId` 32 lowercase hex | `200` trace document | `400 invalid_trace_id`, `404 trace_not_found` (expired after 1 h or never stored) |
| GET | `/api/observability/errors` | admin | `limit=1..100` (default 20) | `200 {"window": "24h", "items": [{"service": "cart", "type": "InvalidCoupon", "count": 4, "affectedUsers": 2, "lastSeen": "...", "lastTraceId": "...", "stack": "..."}], "details": "opensearch" \| "unavailable"}` | |
| GET | `/api/observability/health` | admin | | `200 {"status": "ok" \| "degraded" \| "down", "checks": {...}, "streams": {...}, "hotKeys": [...]}` (below) | |

`logs` reads OpenSearch. When OpenSearch is down it reads `XREVRANGE logs:app + - COUNT 1000` and filters in Python; that returns only lines not yet forwarded (the others were deleted by `XACKDEL`), which during an outage are exactly the recent ones. `source` says which was used.

`errors` counts come from Valkey; `affectedUsers`, `lastSeen`, `lastTraceId` and `stack` come from one OpenSearch aggregation and are `null` when OpenSearch is down (`details: "unavailable"`). `stack` is truncated to 8 KB at logging time.

Health response:

```json
{
  "status": "degraded",
  "checkedAt": "2025-05-22T09:15:00Z",
  "checks": {
    "valkeyState": {"status": "ok", "latencyMs": 0.4},
    "valkeyCache": {"status": "ok", "latencyMs": 0.3},
    "postgres": {"status": "ok", "latencyMs": 1.2},
    "opensearch": {"status": "down", "error": "connection refused"},
    "falkordb": {"status": "ok", "latencyMs": 0.5},
    "objectStore": {"status": "ok", "latencyMs": 8.1}
  },
  "streams": {
    "logs:app": {"log-forwarder": {"lag": 0, "pending": 812}, "alerting": {"lag": 0, "pending": 0}},
    "events:order": {"projector": {"lag": 0, "pending": 0}, "analytics": {"lag": 3, "pending": 1}}
  },
  "outbox": {"unpublished": 0, "oldestUnpublishedSeconds": 0},
  "hotKeys": [{"key": "product:0192d4e6-...", "qps": 297}]
}
```

Checks run in parallel with a 500 ms timeout each. `down` if `valkeyState` or `postgres` is down, `degraded` if anything else is. The public `/healthz/live`, `/healthz/read`, `/healthz/write` probes (00-platform) stay unauthenticated and return only `ok`/`fail`; this endpoint is the detailed, admin-only view.

## 5. Flows

### 5.1 Trace ID and logs in a request

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant CF as CloudFront
  participant A as api (Flask + OTel)
  participant Q as log queue (in process)
  participant S as span exporter (background)
  participant V as valkey-state
  B->>CF: POST /api/cart/coupon (traceparent optional)
  CF->>A: request with X-Origin-Verify
  A->>A: X-Origin-Verify present, so drop traceparent, keep it as client.traceparent, start a new trace
  A->>A: handler logs JSON lines with traceId and spanId
  A->>Q: line copied to the queue (never blocks)
  A-->>B: response with X-Trace-Id 32 hex
  Q->>V: every 100 ms or 500 lines, batch of XADD logs:app MAXLEN ~ 100000
  S->>V: spans grouped by trace, EVALSHA append_spans KEYS trace:traceId
```

Trust rule for incoming trace context:

- A request that carries `X-Origin-Verify` came through CloudFront and is public. It always starts a new trace. Its `traceparent`, `tracestate` and `baggage` headers are removed before OpenTelemetry reads them. A `traceparent` in valid W3C format is recorded only as the span attribute `client.traceparent`; anything else is dropped. A header with a wrong secret is treated the same way: it is never trusted.
- A request without `X-Origin-Verify` can only come from inside the cluster (the security group admits only the CloudFront VPC origin, ADR 0011). It continues a valid incoming `traceparent`; an invalid or all-zero one starts a new trace.
- So every `trace:<traceId>` document belongs to a trace ID the server generated: either for a public request, or for a background step that continues one through the outbox, a job or an internal call.

Verified with Flask 3.1.3, `opentelemetry-sdk` 1.45.2 and `opentelemetry-instrumentation-flask` 0.66b2, using the code below:
- A request without `traceparent` got a fresh 32-hex `X-Trace-Id`.
- An internal request with `traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01` got `X-Trace-Id: 4bf92f3577b34da6a3ce929d0e0e4736`.
- The same header with `X-Origin-Verify` got a new trace ID on each of two requests. The root span had no parent and the attribute `client.traceparent` held the client value.
- `garbage` with `X-Origin-Verify` was not recorded. An all-zero trace ID on an internal request was ignored and a new trace started.

```python
import re

from flask import Flask, request
from opentelemetry import trace
from opentelemetry.instrumentation.flask import FlaskInstrumentor

TRACEPARENT_RE = re.compile(r"^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
TRACE_HEADERS = ("HTTP_TRACEPARENT", "HTTP_TRACESTATE", "HTTP_BAGGAGE")


def public_requests_start_new_traces(wsgi_app):
    """Requests that came through CloudFront (they carry X-Origin-Verify) never continue a client trace."""
    def middleware(environ, start_response):
        if "HTTP_X_ORIGIN_VERIFY" in environ:              # valid or not: never trusted
            client = environ.get("HTTP_TRACEPARENT", "")
            for h in TRACE_HEADERS:
                environ.pop(h, None)
            if TRACEPARENT_RE.match(client):
                environ["shop.client_traceparent"] = client
        return wsgi_app(environ, start_response)
    return middleware


def install_tracing(app: Flask) -> None:
    FlaskInstrumentor().instrument_app(app)
    app.wsgi_app = public_requests_start_new_traces(app.wsgi_app)   # wraps outside OTel, so it runs first

    @app.before_request
    def record_client_traceparent():
        if client := request.environ.get("shop.client_traceparent"):
            trace.get_current_span().set_attribute("client.traceparent", client)

    @app.after_request
    def trace_header(resp):
        ctx = trace.get_current_span().get_span_context()
        resp.headers["X-Trace-Id"] = format(ctx.trace_id, "032x")
        return resp
```

The formatter and redaction. Verified: a context with `email` and a body with `password` came out as `"email":"[redacted]"` and `"password":"[redacted]"`. A message containing a card number and an email became `card [redacted] for [email]`. The unit test below passes.

```python
import ipaddress
import json
import logging
import re
import time

from opentelemetry import trace

# Stored in normalised form: lower case, no "_" or "-". Keys are normalised the same way before the lookup.
REDACT_FIELDS = frozenset({
    "password", "token", "csrf", "csrftoken", "xcsrftoken", "authorization", "cookie", "setcookie",
    "email", "phone", "phonenumber", "msisdn", "card", "cardnumber", "cvv", "upi", "vpa", "otp", "secret",
    "address", "shippingaddress", "billingaddress",                       # postal address fields (ADR 0016 section 6)
    "recipient", "recipientname", "firstname", "lastname", "fullname",
    "line1", "line2", "city", "region", "postalcode", "zip", "zipcode",
    "paymenttoken", "lat", "lng", "xoriginverify", "xmocksignature", "apikey",
    "downloadurl", "subscribeurl", "signature", "location", "remoteaddr", "xforwardedfor", "xrealip", "forwarded", "cloudfrontviewerip",   # raw client addresses
})
REDACT_SUFFIXES = ("token", "secret", "password", "apikey")   # sessionToken, newPassword, LLM_API_KEY, ...
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
DIGITS_RE = re.compile(r"\b\d{12,19}\b")        # card numbers and similar long digit runs
PHONE_RE = re.compile(r"(?<![\w+])\+[1-9][\d \-()]{6,18}\d")        # international phone numbers in free text
IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
IPV6_RE = re.compile(r"(?<![0-9A-Za-z:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![0-9A-Za-z:])")


def truncate_ip(raw) -> str:
    """IPv4 to its /24 network address, IPv6 to its /48, IPv4-mapped IPv6 as IPv4. Not an address: empty string."""
    try:
        ip = ipaddress.ip_address(str(raw).strip().split("%")[0])
    except ValueError:
        return ""
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return str(ipaddress.ip_network((ip, 24 if ip.version == 4 else 48), strict=False).network_address)


def _ip_in_text(m):
    t = truncate_ip(m.group(0))
    return f"{t}/{48 if ':' in t else 24}" if t else m.group(0)


def sensitive(key: str) -> bool:
    n = key.replace("_", "").replace("-", "").lower()
    return n in REDACT_FIELDS or n.endswith(REDACT_SUFFIXES)


def redact(value):
    if isinstance(value, dict):
        return {k: ("[redacted]" if sensitive(k) else truncate_ip(v) if k == "clientIp" else redact(v))
                for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    if isinstance(value, str):
        value = PHONE_RE.sub("[phone]", EMAIL_RE.sub("[email]", value))
        value = IPV6_RE.sub(_ip_in_text, IPV4_RE.sub(_ip_in_text, value))      # an address in free text keeps its network only
        return DIGITS_RE.sub("[redacted]", value)
    return value


class JsonFormatter(logging.Formatter):
    converter = time.gmtime                       # timestamps in UTC, whatever the pod's time zone

    def __init__(self, service: str):
        super().__init__()
        self.service = service

    def format(self, record):
        span = trace.get_current_span().get_span_context()
        doc = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S") + ".%03dZ" % record.msecs,
            "level": record.levelname.lower(),
            "service": self.service,
            "event": getattr(record, "event", record.name),
            "message": record.getMessage(),
        }
        if span.is_valid:
            doc["traceId"] = format(span.trace_id, "032x")
            doc["spanId"] = format(span.span_id, "016x")
        doc.update(getattr(record, "ctx", {}))
        if record.exc_info:
            doc["error"] = {"type": record.exc_info[0].__name__, "stack": self.formatException(record.exc_info)[:8192]}
        return json.dumps(redact(doc), separators=(",", ":"), default=str)
```

The redaction unit test (`tests/unit/test_redact.py`, verified to pass):

```python
def test_redact_covers_header_and_setting_spellings():
    keys = ["Set-Cookie", "csrfToken", "X-CSRF-Token", "X-Origin-Verify", "newPassword", "LLM_API_KEY"]
    out = redact({k: "v" for k in keys} | {"userId": "user:1", "route": "/api/x"})
    assert all(out[k] == "[redacted]" for k in keys)
    assert out["userId"] == "user:1" and out["route"] == "/api/x"
```

Redaction is a safety net. Code logs IDs (`userId`, `orderId`), not people: no names, no emails, no postal addresses, no phone numbers, no coordinates. `userId` (`user:<uuid>`) is kept because affected-user counts need it.

**IP addresses.** The access-log line carries `clientIp`, the client address the app already resolves for rate limiting (feature 12). `redact` is the last step of `JsonFormatter.format`, so every path (stdout, `logs:app`, OpenSearch) sees only the truncated value: IPv4 keeps its /24 (`203.0.113.77` becomes `203.0.113.0`), IPv6 its /48 (`2001:db8:abcd:1234::9` becomes `2001:db8:abcd::`), IPv4-mapped IPv6 is treated as IPv4, and anything that is not an address becomes an empty string. Addresses inside free text (`message`, error text) are rewritten the same way with the prefix length (`203.0.113.0/24`). Verified with Python `ipaddress` on 3.12: the five forms above, `::ffff:198.51.100.9` to `198.51.100.0`, `fe80::1%eth0` to `fe80::`, and `version 1.2.3` and `10:20:30` left alone. A log call that needs the full address does not exist: security-relevant lines (failed logins, rate-limit hits) log the truncated network and the `userId` or email hash, and the rate limiter's own keys (`rl:ip:...`, feature 12) expire within 15 minutes.

The stream handler (verified: 1200 lines logged in a loop reached `XLEN` 1200 with 0 dropped):

```python
import json
import logging
import queue
import threading
import time

from glide_sync import Batch


class ValkeyStreamHandler(logging.Handler):
    """Copies formatted JSON log lines to logs:app from a background thread. Never blocks the caller."""

    def __init__(self, client, stream="logs:app", maxlen=100000, capacity=10000, flush_every=0.1):
        super().__init__()
        self._c, self._stream, self._maxlen = client, stream, str(maxlen)
        self._q: queue.Queue[str] = queue.Queue(maxsize=capacity)
        self._flush_every = flush_every
        self.dropped = 0                      # exported as logs_dropped_total
        threading.Thread(target=self._run, name="log-shipper", daemon=True).start()

    def emit(self, record):
        try:
            self._q.put_nowait(self.format(record))
        except queue.Full:
            self.dropped += 1                 # stdout still has the line

    def _run(self):
        while True:
            lines = [self._q.get()]
            deadline = time.monotonic() + self._flush_every
            while len(lines) < 500 and (left := deadline - time.monotonic()) > 0:
                try:
                    lines.append(self._q.get(timeout=left))
                except queue.Empty:
                    break
            b = Batch(is_atomic=False)
            for line in lines:
                doc = json.loads(line)
                b.custom_command(["XADD", self._stream, "MAXLEN", "~", self._maxlen, "*",
                                  "level", doc["level"], "service", doc["service"],
                                  "traceId", doc.get("traceId", ""), "doc", line])
            try:
                self._c.exec(b, raise_on_error=False)
            except Exception:
                self.dropped += len(lines)
```

Every process logs to stdout (always) and through this handler, except the log forwarder, which logs to stdout only so it never forwards its own lines in a loop. The handler thread is started lazily after the Gunicorn fork, like the GLIDE client.

### 5.2 Forwarding to OpenSearch

```mermaid
sequenceDiagram
  autonumber
  participant F as log-forwarder (jobs process type)
  participant V as valkey-state (dedicated client)
  participant O as OpenSearch 3.10.1
  F->>V: XREADGROUP GROUP log-forwarder fw-1 COUNT 500 STREAMS logs:app 0 (own pending first)
  F->>V: XAUTOCLAIM logs:app log-forwarder fw-1 60000 0-0 COUNT 500 (dead consumers)
  loop
    F->>V: XREADGROUP GROUP log-forwarder fw-1 COUNT 500 BLOCK 5000 STREAMS logs:app >
    F->>O: bulk index, _index logs-app-day, _id = stream entry id
    alt connection error, 429 or 5xx
      F->>F: keep entries pending, back off 1 s doubling to 30 s, re-read with ID 0
    else per item 2xx, or 4xx other than 429 (poison)
      F->>V: XACKDEL logs:app log-forwarder ACKED IDS n ids
    end
  end
```

```mermaid
stateDiagram-v2
  [*] --> Buffered: XADD logs:app
  Buffered --> Pending: XREADGROUP (each group)
  Pending --> Pending: OpenSearch down or 429/5xx, retried
  Pending --> AckedOnce: one group XACKDEL ACKED (reply 2, kept)
  AckedOnce --> Deleted: other group XACKDEL ACKED (reply 1)
  Buffered --> Lost: MAXLEN trim while backlog exceeds 100000
  Pending --> Lost: MAXLEN trim, entry comes back without fields
  Deleted --> [*]
  Lost --> [*]
```

The core of the loop (verified against OpenSearch 3.10.1 and Valkey 9.2.0: during a simulated outage, 5 entries stayed pending; after recovery all 5 were acknowledged, 4 indexed and 1 rejected as a poison document; resending the same batch left the count at 4; an error query by `level` and `service` found the error line):

```python
import json

from opensearchpy.exceptions import ConnectionError as OSConnectionError

STREAM, GROUP = "logs:app", "log-forwarder"


def forward(valkey, os, entries):
    """Returns (acked, retry, lost). Acknowledges only entries OpenSearch accepted, or that can never succeed."""
    ack, lost, body, order = [], 0, [], []
    for eid, fields in entries:
        if not fields:                       # trimmed by MAXLEN before we read it: the log line is gone
            ack.append(eid)
            lost += 1
            continue
        doc = json.loads(fields["doc"])
        index = "logs-app-" + doc["ts"][:10].replace("-", ".")
        body.append({"index": {"_index": index, "_id": eid}})   # entry ID as _id: a resend overwrites, never duplicates
        body.append(doc)
        order.append(eid)
    retry = []
    if body:
        try:
            resp = os.bulk(body=body)
        except OSConnectionError:
            return 0, order, lost            # OpenSearch down: nothing acknowledged, entries stay pending
        for eid, item in zip(order, resp["items"]):
            status = item["index"]["status"]
            if status < 300:
                ack.append(eid)
            elif status == 429 or status >= 500:
                retry.append(eid)
            else:                            # 4xx other than 429: the document itself is bad; retrying can't help
                ack.append(eid)
    if ack:
        valkey.custom_command(["XACKDEL", STREAM, GROUP, "ACKED", "IDS", str(len(ack)), *ack])
    return len(ack), retry, lost
```

Poison documents are counted in `log_forward_rejected_total` and written to the forwarder's stdout with the OpenSearch error, so nothing disappears silently. Lost (trimmed) entries increment `logs_lost_total`, which pages.

### 5.3 Error aggregation (`alerting` group)

The `alerting` consumer (also in the jobs process type, its own dedicated client) reads every entry, acknowledges non-error lines at once, and for `level` `error` or `critical`:

```mermaid
sequenceDiagram
  autonumber
  participant AL as alerting consumer
  participant V as valkey-state
  participant PR as Prometheus
  AL->>V: XREADGROUP GROUP alerting al-1 COUNT 500 BLOCK 5000 STREAMS logs:app >
  AL->>AL: member = service:error.type (or service:event when there is no exception)
  AL->>V: batch, ZINCRBY errors:h:hourBucket 1 member, EXPIRE errors:h:hourBucket 90000 NX
  AL->>V: XACKDEL logs:app alerting ACKED IDS n ids
  PR->>AL: scrape log_errors_total by service and type
```

The hour bucket is taken from the log line's `ts`, not the time of processing. A crash between `ZINCRBY` and `XACKDEL` counts an error twice when the entry is redelivered; error ranking tolerates that, so no dedupe key is spent per error line.

`GET /api/observability/errors`:

1. `ZUNION 24 errors:h:<h> ... errors:h:<h-23*3600> WITHSCORES` (current hour and the 23 before it), sort by score descending in Python, keep `limit`.
2. One OpenSearch search over `level: error` in the same 24 h with a `multi_terms` aggregation on `service` and `error.type`, sub-aggregations `cardinality` on `userId` and `top_hits` (size 1, newest) for `ts`, `traceId`, `message`, `error.stack`. Verified: 3 `cart/InvalidCoupon` lines from 2 users and 1 `checkout/OutOfStock` gave `doc_count` 3 / `users` 2 and 1 / 1, each with its newest stack trace.
3. Join on `service:type`. The Valkey counts are the ranking; OpenSearch adds detail.

```python
ERROR_DETAILS_QUERY = {
    "size": 0,
    "query": {"bool": {"filter": [{"term": {"level": "error"}},
                                  {"range": {"ts": {"gte": "<from>", "lt": "<to>"}}}]}},
    "aggs": {"by_error": {
        "multi_terms": {"terms": [{"field": "service"}, {"field": "error.type"}], "size": 100},
        "aggs": {"users": {"cardinality": {"field": "userId"}},
                 "latest": {"top_hits": {"size": 1, "sort": [{"ts": "desc"}],
                                         "_source": ["ts", "traceId", "message", "error.stack"]}}}}},
}
```

(`<from>` and `<to>` are filled with ISO timestamps by the service; the dict is passed as `body`, never built from user strings.)

### 5.4 Trace across services

```mermaid
sequenceDiagram
  autonumber
  participant A as api
  participant PG as PostgreSQL
  participant R as relay
  participant P as projector
  participant V as valkey-state
  A->>PG: INSERT outbox with traceparent of the request span
  A->>V: append_spans trace:T (api spans)
  R->>V: XADD events:order ... traceparent 00-T-spanId-01
  P->>P: start span with the traceparent as parent, service projector
  P->>V: append_spans trace:T (projector spans)
  Note over A,V: GET /api/observability/traces/T shows api and projector spans in one document
```

The `BatchSpanProcessor` (schedule delay 1 s, max batch 512) runs the exporter in a background thread; one `invoke_script` per trace per batch. If Valkey is slow, the exporter's queue (2048 spans) fills and the SDK drops spans, which never slows requests; `otel_spans_dropped_total` counts them. Sampling: always on in v1 (`ParentBased(ALWAYS_ON)`), because traces are only kept 1 h and capped at 200 spans.

## 6. Consistency, concurrency and failure modes

| Failure | Effect | Handling |
|---------|--------|----------|
| OpenSearch down for minutes | Lines pile up as pending in `log-forwarder` | Nothing acknowledged; resent on recovery; `_id` = entry ID so no duplicates (verified) |
| OpenSearch down longer than the buffer | Oldest backlog trimmed | `LogForwarderBacklog` at half full, `LogsLost` pages; lines remain in container stdout |
| Forwarder crashes after bulk, before `XACKDEL` | Entries redelivered | Same `_id`, overwrite, count unchanged (verified) |
| Forwarder pod dies with pending entries | | Re-read own pending with ID `0` on restart; other consumers `XAUTOCLAIM` after 60 s |
| A document OpenSearch refuses (mapping) | Would block the stream forever if retried | Acknowledged as poison, counted, printed to stdout |
| `valkey-state` down | Log lines can't be buffered | Queue fills (10,000 lines), then `logs_dropped_total`; stdout keeps every line |
| Alerting group lags | Error ranking behind, entries kept until it catches up | Same backlog alert covers both groups |
| Many spans in one trace (loops, retries) | Document grows | Cap 200, `truncated: true`, `spanCount` keeps the real number |
| Two processes append to one trace at the same time | | Lua script is atomic per key |
| `traceparent` sent by a browser | Could reuse one trace ID on every request or add spans to another request's trace | Public requests (with `X-Origin-Verify`) always start a new trace; the client value is only the span attribute `client.traceparent` (section 5.1). Trace IDs are never uniqueness keys: rate-limit log members and request IDs are `uuid.uuid4().hex` |

## 7. Security

- The four endpoints are admin only. Logs can still hold operational detail (routes, error messages), so `shop-reader` in OpenSearch is read-only and the admin API never exposes OpenSearch directly. OpenSearch and its dashboards have no public route (ADR 0011: ClusterIP only; access through SSM port forwarding).
- Redaction: `REDACT_FIELDS` = `password`, `token`, `csrf`, `csrftoken`, `xcsrftoken`, `authorization`, `cookie`, `setcookie`, `email`, `phone`, `phonenumber`, `msisdn`, `card`, `cardnumber`, `cvv`, `upi`, `vpa`, `otp`, `secret`, `address`, `shippingaddress`, `billingaddress`, `recipient`, `recipientname`, `firstname`, `lastname`, `fullname`, `line1`, `line2`, `city`, `region`, `postalcode`, `zip`, `zipcode`, `paymenttoken`, `lat`, `lng`, `xoriginverify`, `xmocksignature`, `apikey`, `remoteaddr`, `xforwardedfor`, `xrealip`, `forwarded`, `cloudfrontviewerip`, stored normalised. A key is normalised by removing `_` and `-` and lower-casing it; it is redacted when it is in the set or ends with `token`, `secret`, `password` or `apikey`. So `Set-Cookie`, `csrfToken`, `X-CSRF-Token`, `X-Origin-Verify`, `newPassword` and `LLM_API_KEY` are all redacted (unit test in section 5.1). Applied recursively; email addresses, international phone numbers and 12 to 19 digit runs inside strings are masked, and IP addresses are cut to their network (below). Request and response bodies are never logged whole. Headers are never logged; the header names are in the set as a safety net.
- Input validation: `traceId` `^[0-9a-f]{32}$`, `service` `^[a-z0-9-]{1,40}$`, `level` from a fixed list, time range at most 24 h, `limit` bounded. OpenSearch queries are built as dicts with `term` filters, never from query strings, so there is no query-syntax injection.
- Personal data in logs (ADR 0016 section 8): IPs truncated before they leave the process, OpenSearch indices deleted after 30 days, no names, phone numbers or postal addresses (redaction above). Recipient name and phone live only in `orders.shipping_address` and the delivery record (feature 11), never in a log line. Export and deletion (17/08) need not search logs, because they hold no personal data beyond the pseudonymous `userId`.
- `HOTKEYS GET` for the health view runs on the `metrics` client, not the api user.
- `traceparent` is parsed only by the OpenTelemetry propagator (strict format; invalid or all-zero IDs are ignored, verified), and only on internal requests. Public requests always start a new trace (section 5.1).

## 8. Observability

Metrics (Prometheus, per process): `logs_dropped_total{service}`, `logs_lost_total`, `log_forward_batches_total{result}`, `log_forward_rejected_total`, `log_forward_duration_seconds`, `log_errors_total{service,type}`, `otel_spans_dropped_total`, plus `stream_group_lag` / `stream_group_pending` for `logs:app` from feature 08's collector.

Alert rules (in `ops/prometheus/rules/shop.yml`, validated with `promtool check rules` together with feature 08's rules):

```yaml
  - name: shop-logs
    rules:
      - alert: LogForwarderBacklog
        expr: stream_group_lag{stream="logs:app",group="log-forwarder"} + stream_group_pending{stream="logs:app",group="log-forwarder"} > 50000
        for: 2m
        labels: {severity: page}
        annotations: {summary: "logs:app backlog is above half of MAXLEN 100000; logs will be trimmed unread"}
      - alert: LogsLost
        expr: increase(logs_lost_total[10m]) > 0
        labels: {severity: page}
      - alert: ErrorSpike
        expr: sum by (service) (increase(log_errors_total[5m])) > 50
        labels: {severity: ticket}
```

## 9. Test plan (TDD)

1. Unit: `redact` (nested dicts and lists, key spelling variants, emails and card numbers in strings, non-sensitive keys untouched); `test_redact_covers_header_and_setting_spellings` (`Set-Cookie`, `csrfToken`, `X-CSRF-Token`, `X-Origin-Verify`, `newPassword`, `LLM_API_KEY`); hypothesis: no output contains an `@`-address from the input.
1a. Unit: `test_truncate_ip` (IPv4 to /24, IPv6 to /48, IPv4-mapped, zone id, garbage to empty string; hypothesis: the result never has a host part), `test_clientip_truncated_in_formatter_output` (the JSON line, the `logs:app` entry and stdout hold `203.0.113.0` for `203.0.113.77`), `test_ip_in_message_is_truncated`, `test_address_and_phone_fields_redacted` (`recipientName`, `line1`, `line2`, `city`, `region`, `postal_code`, `phone`, `X-Forwarded-For`, a `+49 30 123456` number in text), `test_version_numbers_and_times_are_not_mangled`.
2. Unit: `JsonFormatter` (UTC `ts` with milliseconds, `traceId`/`spanId` inside a span, `error.type`/`error.stack` with an exception, stack truncated to 8 KB).
3. Unit: error member sanitising (`cart:InvalidCoupon` kept, `a b:c/d` becomes `unknown`); hour buckets from `ts`.
4. Contract: `test_every_response_has_x_trace_id` (200, 404, 500, CSRF failure), `test_trace_id_generated` (32 hex), `test_internal_traceparent_is_kept` (no `X-Origin-Verify`), `test_public_traceparent_starts_new_trace` (with `X-Origin-Verify`: new trace ID on every request, no parent, `client.traceparent` attribute set), `test_invalid_traceparent_is_replaced`.
5. Integration (Valkey): `test_stream_handler_ships_lines` (1200 lines, `XLEN` 1200) and `test_stream_handler_never_blocks` (Valkey stopped: logging 10,000 lines returns quickly, `dropped` counts).
6. Integration: `test_entry_deleted_after_both_groups` (`XACKDEL` replies `2` then `1`).
7. Integration (OpenSearch, nightly with `opensearchproject/opensearch:3.10.1`; mocked in the per-PR suite): `test_ism_policy_attached_and_30_days`, `test_clientip_is_mapped_as_ip_and_cidr_term_query_works`, `test_logs_reach_opensearch`, `test_outage_then_recovery_loses_nothing`, `test_resend_does_not_duplicate`, `test_poison_document_is_acked_and_counted`, `test_trimmed_entry_counts_as_lost`.
8. Integration: `test_errors_ranked_by_frequency_over_24h` (a 25th-hour bucket is ignored; ranking descending).
9. Integration: `test_error_details_from_opensearch` (affected users, newest stack) and `test_errors_without_opensearch` (`details: "unavailable"`, counts still present).
10. Integration: `test_trace_document_capped` (250 spans: 200 stored, `truncated`, `spanCount` 250, TTL ≤ 3600).
11. Integration: `test_trace_has_spans_from_api_and_projector` (outbox `traceparent` continued by the projector).
12. Contract: the four endpoints, admin only (`403` for a customer), parameter validation, `404 trace_not_found`.
13. Integration: `test_health_reports_dependencies` (stop OpenSearch: `degraded`; stop PostgreSQL: `down`; hot keys present via the metrics client).

## 10. Issue breakdown

- [`09-observability/01-trace-ids-and-json-logs`](../../issues/09-observability/01-trace-ids-and-json-logs.md)
- [`09-observability/02-log-stream-and-opensearch-forwarder`](../../issues/09-observability/02-log-stream-and-opensearch-forwarder.md)
- [`09-observability/03-error-aggregation`](../../issues/09-observability/03-error-aggregation.md)
- [`09-observability/04-recent-traces-store`](../../issues/09-observability/04-recent-traces-store.md)
- [`09-observability/05-admin-endpoints-and-health`](../../issues/09-observability/05-admin-endpoints-and-health.md)

## 11. Open questions

None. (Whether outbox `traceparent` travels as a stream field or inside `payload` is decided: a separate stream field, ADR 0006 point 7.)
