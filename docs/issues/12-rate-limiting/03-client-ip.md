---
title: "[RateLimit] Client IP: trust CloudFront-Viewer-Address only with the origin secret, group IPv6 by /64"
labels: [backend, feature:rate-limiting, tdd, security]
milestone: "M1 Platform and auth"
depends_on: ["12-rate-limiting/02-fixed-window-middleware"]
estimate: 2
start: 2027-01-27
due: 2027-01-28
---
## Context

Feature doc `12-rate-limiting.md` section 7 and ADR 0011. CloudFront adds `CloudFront-Viewer-Address` (`ip:port`, origin request policy) and a secret custom origin header `X-Origin-Verify`. Never use `X-Forwarded-For`. Many shoppers share one IP address (mobile CGNAT, offices), so anonymous IP limits are generous and the login IP rule is 30 per 15 minutes; log events and metrics carry the IP truncated to `/24` or `/48`.

## Tests to write first (red)

- [ ] Unit `client_ip`: no header → socket address; header without secret → socket address; wrong secret → socket address; right secret → `198.51.100.9` from `198.51.100.9:443`.
- [ ] Unit: `[2001:db8:1:2:3::9]:443` and `2001:db8:1:2:3::9:443` → `2001:db8:1:2::`.
- [ ] Contract `test_spoofed_viewer_header_is_ignored` (key subject stays the socket address).
- [ ] Integration `test_shared_ip_signed_in_users_have_own_limits`: two signed-in users behind the same IP each get their own `rl:user:<uuid>:...` counter; 30 anonymous `POST /api/auth/login` from that IP pass the limiter and the 31st is `429`.
- [ ] Unit `test_log_event_ip_is_truncated`: `ratelimit.limited` logs `198.51.100.0/24` for `198.51.100.9` and `2001:db8:1::/48` for `2001:db8:1:2:3::9`.

## Implementation (green)

- [ ] `client_ip()` in `platform/ratelimit.py`; setting `ORIGIN_VERIFY_SECRET` (Kubernetes Secret, `.env` locally, placeholder in `.env.example`), compared with `hmac.compare_digest`.
- [ ] Infrastructure note for the CloudFront origin request policy (header list) in `docs/design/ci-cd.md`.

## Acceptance criteria

- [ ] A direct request to the origin can't choose its rate-limit subject.

## Out of scope

WAF rules.
