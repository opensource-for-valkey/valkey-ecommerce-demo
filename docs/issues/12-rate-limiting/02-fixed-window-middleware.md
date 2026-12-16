---
title: "[RateLimit] before_request limiter: PHPREFIXES rule lookup, INCREX fixed window, X-RateLimit headers, 429"
labels: [backend, feature:rate-limiting, tdd, valkey]
milestone: "M1 Platform and auth"
depends_on: ["12-rate-limiting/01-rules-and-sync", "01-auth/02-sessions-and-csrf"]
estimate: 3
start: 2027-01-18
due: 2027-01-20
---
## Context

Feature doc `12-rate-limiting.md` sections 3 to 5 (middleware listing). Steady state one round trip (`INCREX ... EX <w> ENX UBOUND <limit>`); rules cached per path for 10 s. Fail open except `/api/auth/login/` and `/api/checkout/` (503).

## Tests to write first (red)

- [ ] Unit `normalise`: `//` collapsed, one trailing `/`.
- [ ] Integration `test_fixed_window_blocks_at_limit`: replies `[1,1]` … `[10,1]`, `[10,0]`; `TTL` 60; `UBOUND 0` creates no key.
- [ ] Integration `test_cartography_does_not_match_cart_rule`, `test_longest_prefix_rule_applies`, `test_unmatched_path_has_no_limit`.
- [ ] Contract `test_headers_reflect_remaining_quota` and `test_429_body_and_retry_after` (body `{"error":"rate_limit_exceeded","message":"Too many requests. Try again in N seconds.","details":{...}}`, `Retry-After`).
- [ ] Contract `test_anonymous_checkout_is_401_not_429`, `test_authenticated_limit_is_higher`, `test_limits_are_independent_per_user_and_rule`.
- [ ] Integration `test_fail_open_for_reads_fail_closed_for_login_and_checkout` (`docker pause`).
- [ ] Performance `test_limiter_overhead_under_2ms` (p99 of 2000 checks; measured 0.129 ms in design).
- [ ] Concurrency: 50 threads, limit 10 → 10 accepted.

## Implementation (green)

- [ ] `platform/ratelimit.py` as in the doc, using `clients/valkey.py` wrappers `phprefixes`, `increx`.
- [ ] Register after the session hook; `after_request` adds headers.
- [ ] Metrics and the `ratelimit.check` span.

## Acceptance criteria

- [ ] Every `/api/*` response with a matching rule carries the three `X-RateLimit-*` headers.

## Out of scope

Client IP from CloudFront (issue 03), other algorithms (issue 04).
