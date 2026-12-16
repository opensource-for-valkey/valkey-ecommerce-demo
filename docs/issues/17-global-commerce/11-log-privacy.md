---
title: "[Global] Log privacy: IP truncation and 30-day OpenSearch retention"
labels: [backend, feature:global, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["09-observability/01-trace-ids-and-json-logs", "12-rate-limiting/03-client-ip"]
estimate: 3
start: 2027-03-08
due: 2027-03-10
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.11, ADR 0016 section 8. IP addresses are personal data. They are truncated before a log event leaves the process, and log indexes are deleted after 30 days.

## Tests to write first (red)

- [ ] `test_truncate_ip`: `203.0.113.77` gives `203.0.113.0/24`; `2001:db8:abcd:12:3456:789a:bcde:f012` gives `2001:db8:abcd::/48`; `::ffff:203.0.113.9` gives `203.0.113.0/24`; `fe80::1%eth0` gives `fe80::/48`; `''`, `None`, `not an ip`, `999.1.1.1` and `1.2.3` give `''`.
- [ ] Hypothesis: for every IPv4 address the result is a /24 network that contains it; for every IPv6 address a /48 network that contains it (IPv4-mapped addresses give the IPv4 form).
- [ ] `test_event_and_forwarded_for`: fields `ip`, `clientIp`, `remote_addr`, `x_forwarded_for` (a comma list is truncated element by element) are truncated, also inside nested dicts; other fields are untouched.
- [ ] `test_logging_filter`: a record logged with `extra={"ip": "203.0.113.200"}` is formatted as `203.0.113.0/24`.
- [ ] `test_no_raw_ip_reaches_logs_app` (integration): a request with `X-Forwarded-For: 203.0.113.9` produces a `logs:app` entry with no `203.0.113.9` anywhere in its JSON.
- [ ] `test_ism_policy_attaches_to_new_log_index` (OpenSearch 3.10.1): after the policy is created, an index `logs-app-2026.12.03` reports `policy_id: logs-retention` and `enabled: true` in `_plugins/_ism/explain`.

## Implementation (green)

- [ ] `platform/logprivacy.py`: `truncate_ip`, `truncate_event`, `IpTruncationFilter`; attach the filter to the handler that feeds `logs:app` and make the JSON formatter call `truncate_event`.
- [ ] OpenSearch ISM policy `logs-retention` (delete at `min_index_age` 30d, `ism_template` for `logs-app-*`, priority 100) created by the OpenSearch setup job next to the index template (09/02). Note: feature 09's text says 14 days; use 30 and update that text.
- [ ] Check that `ip` in `session:<tokenHash>` and `login_attempts` keys follow feature 01 and 12 (raw only in Valkey, short-lived).

## Acceptance criteria

- [ ] No log line, metric label or trace attribute contains a full client IP.
- [ ] Log indexes older than 30 days are deleted by OpenSearch.

## Out of scope

Geo-IP enrichment, anonymising user IDs in logs (they are pseudonymous), log retention for security investigations beyond 30 days (an operator decision), WAF logs in AWS.
