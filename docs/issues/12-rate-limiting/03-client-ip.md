---
title: "[RateLimit] Client IP: trust CloudFront-Viewer-Address only with the origin secret, group IPv6 by /64"
labels: [backend, feature:rate-limiting, tdd, security]
milestone: "M1 Platform and auth"
depends_on: ["12-rate-limiting/02-fixed-window-middleware"]
---
## Context

Feature doc `12-rate-limiting.md` section 7 and ADR 0011. CloudFront adds `CloudFront-Viewer-Address` (`ip:port`, origin request policy) and a secret custom origin header `X-Origin-Verify`. Never use `X-Forwarded-For`.

## Tests to write first (red)

- [ ] Unit `client_ip`: no header → socket address; header without secret → socket address; wrong secret → socket address; right secret → `198.51.100.9` from `198.51.100.9:443`.
- [ ] Unit: `[2001:db8:1:2:3::9]:443` and `2001:db8:1:2:3::9:443` → `2001:db8:1:2::`.
- [ ] Contract `test_spoofed_viewer_header_is_ignored` (key subject stays the socket address).

## Implementation (green)

- [ ] `client_ip()` in `platform/ratelimit.py`; setting `ORIGIN_VERIFY_SECRET` (Kubernetes Secret, `.env` locally, placeholder in `.env.example`), compared with `hmac.compare_digest`.
- [ ] Infrastructure note for the CloudFront origin request policy (header list) in `docs/design/ci-cd.md`.

## Acceptance criteria

- [ ] A direct request to the origin can't choose its rate-limit subject.

## Out of scope

WAF rules.
