# 12. Rate limiting

> HACKATHON.md: Challenge 12. Depends on: 00-platform, 01-auth (sets `g.user_id` before the limiter runs). Used by: every `/api/*` route. ADR [0016](../adr/0016-global-commerce.md) (privacy of IP-keyed counters, shared addresses).

## 1. Goal and scope

Every `/api/*` request passes one check that limits how often a subject (a signed-in user, or an IP address for anonymous callers) can call an endpoint family in a time window. Limits differ per endpoint and are higher for signed-in users. Callers learn their quota from response headers, and a blocked caller gets a `429` that says when to retry. The check costs one Valkey round trip in the steady state.

Decisions:

- A Flask `before_request` hook, after the session hook of feature 01, so the subject is known.
- Rules are rows in PostgreSQL `rate_limit_rules`, synced into the Path Hash `ratelimit:rules` and looked up with `PHPREFIXES ... COUNT 1 WITHVALUES` (longest prefix wins).
- Default algorithm: fixed window with one `INCREX ... EX <window> ENX UBOUND <limit>`. Per rule, a sliding-window log or a token bucket (Lua) can be chosen instead (column `algorithm`, section 3).
- Subject: `user:<uuid>` when signed in, else `ip:<addr>`. The client IP comes from `CloudFront-Viewer-Address` only when the request carries the secret origin header (ADR 0011); otherwise from the socket. IPv6 addresses are grouped by `/64`.
- Many shoppers share one IP address (carrier-grade NAT on mobile networks, offices, universities, shared Wi-Fi), in every country. A per-IP limit is therefore a protection against floods, not against one person: anonymous limits are generous, signed-in users are limited per user, and the login rule is 30 per 15 minutes per IP. Password guessing is stopped by the per-email counter of feature 01 (5 per 15 minutes), not by the IP rule.
- Privacy: keys named after a raw IP address live at most 15 minutes (900 s). The sync job refuses a rule with `window_seconds` above 900, and every algorithm sets a key TTL of at most the rule window (section 3). Logs and metrics carry the IP truncated to `/24` (IPv4) or `/48` (IPv6).
- Fail open for every route except `/api/auth/login` and `/api/checkout/*`, which fail closed with `503` when `valkey-state` is unavailable (00-platform).

Out of scope: per-tenant quotas, billing, WAF rules in CloudFront (complementary, configured in the infrastructure repo), an admin UI for rules.

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Per-user limits: authenticated users get higher limits | Rule fields `anonymous` and `authenticated`; subject `user:<uuid>` vs `ip:<addr>` | `test_authenticated_limit_is_higher` |
| Per-endpoint limits (search 30/min, checkout 5/min) | `rate_limit_rules` rows, longest-prefix match with `PHPREFIXES` | `test_longest_prefix_rule_applies` |
| Sliding window without burst edges | Per-rule `algorithm = 'sliding'`: `sliding_log.lua` (sorted set log); used for `/api/auth/login` and `/api/checkout/start` | `test_sliding_window_has_no_boundary_burst` |
| Fixed window in one atomic command (`INCREX ... EX ENX UBOUND`) | Default algorithm | `test_fixed_window_blocks_at_limit` |
| Token bucket (Lua) | `token_bucket.lua`, corrected (section 3) | `test_token_bucket_keeps_fractional_refill` |
| IP-based limiting for anonymous users | `client_ip()`; trusted CloudFront header only with the origin secret | `test_spoofed_viewer_header_is_ignored` |
| Per-endpoint limits by longest path prefix (Path Hash) | `ratelimit:rules`, paths normalised to a trailing `/` so prefixes match whole segments | `test_cartography_does_not_match_cart_rule` |
| Headers `X-RateLimit-Limit`, `-Remaining`, `-Reset` | `after_request` adds them to every limited response, including `429` | `test_headers_reflect_remaining_quota` |
| 429 with retry-after information | `Retry-After` header and `details.retryAfter`; HACKATHON message text | `test_429_body_and_retry_after` |
| Rate limits are enforced per user and per endpoint | Key `rl:<subject>:<rulePath>:<windowStart>` | `test_limits_are_independent_per_user_and_rule` |
| Anonymous users have stricter limits | Seeded rules: anonymous < authenticated everywhere except login (30 = 30; the HACKATHON value of 5 per IP is replaced because shoppers share addresses, ADR 0016) | `test_seed_rules` |
| Rate-limit keys that hold a raw IP expire within 15 minutes (privacy, ADR 0016) | Rule windows are at most 900 s (the sync job refuses longer ones); the token bucket TTL is capped at the rule window | `test_ip_keyed_counters_expire_within_15_minutes`, `test_sync_refuses_window_over_900_seconds` |
| Response headers accurately reflect remaining quota | `remaining = limit - count` from the same atomic reply | `test_headers_reflect_remaining_quota` |
| 429 responses include actionable retry information | `Retry-After` seconds and `X-RateLimit-Reset` Unix seconds | `test_429_body_and_retry_after` |
| No more than 2 ms latency | Measured `check()` p50 0.091 ms, p99 0.129 ms (rule cached, one `INCREX`); a rule-cache miss adds one `PHPREFIXES` (p99 0.084 ms) | `test_limiter_overhead_under_2ms` (p99 over 2000 calls) |
| Checkout anonymous limit 0 | `limit == 0` for an anonymous caller → `401 authentication_required` before any counter | `test_anonymous_checkout_is_401_not_429` |

## 3. Data model

### PostgreSQL

From [`schema.sql`](../schema.sql):

```sql
CREATE TABLE rate_limit_rules (
  path_prefix     text PRIMARY KEY CHECK (path_prefix LIKE '/api%'),
  anonymous       integer NOT NULL CHECK (anonymous >= 0),
  authenticated   integer NOT NULL CHECK (authenticated >= 0),
  window_seconds  integer NOT NULL CHECK (window_seconds BETWEEN 1 AND 86400),
  algorithm       text NOT NULL DEFAULT 'fixed' CHECK (algorithm IN ('fixed', 'sliding', 'token_bucket')),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         bigint NOT NULL DEFAULT 1
);
```

Seed (migration). The HACKATHON configuration plus a rule for the catch-all `/api` and for the agent endpoint (14), whose calls cost LLM tokens:

| `path_prefix` | `anonymous` | `authenticated` | `window_seconds` | `algorithm` |
|---------------|------------:|----------------:|-----------------:|-------------|
| `/api` | 30 | 100 | 60 | fixed |
| `/api/search` | 20 | 60 | 60 | fixed |
| `/api/products` | 30 | 100 | 60 | fixed |
| `/api/cart` | 10 | 30 | 60 | fixed |
| `/api/checkout/start` | 0 | 5 | 60 | sliding |
| `/api/auth/login` | 30 | 30 | 900 | sliding |
| `/api/agent` | 3 | 20 | 60 | token_bucket |
| `/api/events` | 120 | 300 | 60 | fixed |
| `/api/ads` | 60 | 120 | 60 | fixed |

HACKATHON's `/api/cart/*` is stored as `/api/cart`, as the challenge text says. HACKATHON's login rule is 5 per 15 minutes per IP; this design uses 30, and the per-email limit of 5 in 15 minutes stays in feature 01. 30 sliding-log requests from one IP were accepted and the 31st was rejected (`ZCARD` 30, `PTTL` 900000, verified).

```sql
INSERT INTO rate_limit_rules (path_prefix, anonymous, authenticated, window_seconds, algorithm) VALUES
 ('/api', 30, 100, 60, 'fixed'), ('/api/search', 20, 60, 60, 'fixed'), ('/api/products', 30, 100, 60, 'fixed'),
 ('/api/cart', 10, 30, 60, 'fixed'), ('/api/checkout/start', 0, 5, 60, 'sliding'), ('/api/auth/login', 30, 30, 900, 'sliding'),
 ('/api/agent', 3, 20, 60, 'token_bucket'), ('/api/events', 120, 300, 60, 'fixed'), ('/api/ads', 60, 120, 60, 'fixed')
ON CONFLICT (path_prefix) DO UPDATE SET anonymous = EXCLUDED.anonymous, authenticated = EXCLUDED.authenticated,
  window_seconds = EXCLUDED.window_seconds, algorithm = EXCLUDED.algorithm;
-- 9 rows, 3 with an algorithm other than 'fixed'. Run again after changing /api/auth/login to
-- (anonymous 1, 'fixed'): the row is back to (30, 30, 900, 'sliding'); touch_row() sets updated_at and bumps version.
-- INSERT ... ('/health', ...) fails: violates check constraint "rate_limit_rules_path_prefix_check"
-- INSERT ... algorithm 'leaky' fails: violates check constraint "rate_limit_rules_algorithm_check"

-- Rules added by features 22 to 29 (M6 Complete shop), seeded the same way:
-- ('/api/reviews', 0, 60, 60, 'fixed'), ('/api/wishlist', 30, 60, 60, 'fixed'),
-- ('/api/auth/password', 10, 10, 900, 'sliding') (also in FAIL_CLOSED), ('/api/auth/verify-email', 20, 20, 900, 'sliding'),
-- ('/api/email/feedback', 600, 600, 60, 'fixed'), ('/api/returns', 0, 20, 60, 'fixed'),
-- ('/api/seller-applications', 0, 3, 86400, 'sliding'), ('/api/newsletter', 5, 10, 3600, 'sliding'), ('/api/contact', 3, 5, 3600, 'sliding')

-- sync query: the Valkey path always ends with one '/'
SELECT rtrim(path_prefix, '/') || '/' AS path, anonymous, authenticated, window_seconds, algorithm
FROM rate_limit_rules ORDER BY path_prefix;
```

(The statements above ran on `postgres:18` with `schema.sql` loaded; the sync query returns the nine paths with a trailing `/`.)

### Syncing rules to Valkey

`rate_limit_rules` has a text primary key and is not an outbox aggregate (`outbox.aggregate_id` is a `uuid`), so the projector does not handle it. A small job does:

- `python -m shop.cron ratelimit-sync` runs every minute (Kubernetes CronJob) and once at deploy.
- It reads the sync query, then for every row sends `PHSET ratelimit:rules <path> FIELDS 4 anonymous <a> authenticated <u> window <w> algorithm <alg>`.
- It lists the stored paths with `PHPATHSCAN ratelimit:rules 0 COUNT 100` (repeating with the returned cursor until `0`) and sends `PHDEL ratelimit:rules <path>` for each path no longer in PostgreSQL.
- It refuses to run when the query returns no rows (logs `ratelimit.sync.empty` and exits non-zero), so an empty table can't silently remove every limit.
- It refuses a row with `window_seconds` above 900 (logs `ratelimit.sync.window_too_long` with the path, skips that row, exits non-zero after the others are synced). The table allows up to 86400 s, but anonymous counters are keyed by a raw IP address and must expire within 15 minutes (section 7).

A rule change reaches the API within 60 s (sync) plus 10 s (process cache).

### Valkey (`valkey-state`)

| Key | Type | TTL |
|-----|------|-----|
| `ratelimit:rules` | Path Hash, path = `<prefix>/`, fields `anonymous authenticated window algorithm` | none |
| `rl:<subject>:<rulePath>:<windowStart>` | Counter (fixed window) | `window` from the first request (ENX); the key name changes every window |
| `rl:<subject>:<rulePath>:log` | Sorted set of server-generated request IDs (`uuid4().hex`) scored by ms (sliding) | `window` (`PEXPIRE` on every accepted request) |
| `rl:<subject>:<rulePath>:tb` | Hash `tokens ts` (token bucket) | time to refill to full + 1 s, at most the rule window |

`<subject>` is `user:<uuid>` or `ip:<addr>`; `<rulePath>` is the matched rule path (bounded by the rule count, not by request paths). Example: `rl:ip:203.0.113.7:/api/cart/:1796079600`, `rl:user:0192d4e0-...:/api/search/:1796079600`, `rl:ip:2001:db8:1:2:::/api/search/:1796080140`.

**Path matching is by bytes, not by segment** (verified): with `/api/cart` stored, `PHPREFIXES ratelimit:rules /api/cartography` returns `/api/cart`, and `/api/search?q=x` returns `/api/search`. The design stores every rule path with one trailing `/` and looks up `normalise(request.path)` (repeated slashes collapsed, one trailing `/`). Verified replies:

```
PHSET ratelimit:rules /api/cart/ FIELDS 3 anonymous 10 authenticated 30 window 60     -> OK
PHPREFIXES ratelimit:rules /api/cart/items/product:0192d4e6-.../ COUNT 1 WITHVALUES
-> 1) 1) "/api/cart/"  2) 1) "anonymous" 2) "10" 3) "authenticated" 4) "30" 5) "window" 6) "60"
PHPREFIXES ratelimit:rules /api/cartography/ COUNT 1 WITHVALUES      -> "/api/" rule
PHPREFIXES ratelimit:rules /api/checkout/startx/ COUNT 1 WITHVALUES  -> "/api/" rule
PHPREFIXES ratelimit:rules /healthz/live/ COUNT 1 WITHVALUES         -> (empty array)
# without COUNT: every stored ancestor, longest first (run while the rules were stored without '/')
PHPREFIXES ratelimit:rules /api/cart/items                           -> 1) "/api/cart" 2) "/api"
PHPATHSCAN ratelimit:rules 0 COUNT 100                               -> 1) "0" 2) 1) "/api/" 2) "/api/old/" 3) "/api/search/"
PHDEL ratelimit:rules /api/old/                                      -> 1
```

GLIDE returns `PHPREFIXES ... WITHVALUES` as `[[b'/api/cart/', {b'anonymous': b'10', b'authenticated': b'30', b'window': b'60'}]]` (a dict per path).

Fixed window (verified):

```
INCREX rl:ip:1.2.3.4:/api/cart/:1764540000 EX 60 ENX UBOUND 10   -> 1) 1  2) 1
... tenth call                                                    -> 1) 10 2) 1
... eleventh call                                                 -> 1) 10 2) 0   (blocked, value unchanged)
TTL ...                                                           -> 60 (ENX: set once)
INCREX rl:x EX 60 ENX UBOUND 0                                    -> 1) 0  2) 0, and the key is not created
```

Because the window start is in the key name, a key created mid-window lives up to `window` seconds after the window ends and is never reused; the extra memory is one small counter per subject and rule.

### Sliding-window log (`platform/scripts/sliding_log.lua`, verified)

```lua
-- KEYS[1] = rl:<subject>:<rulePath>:log
-- ARGV[1] = limit, ARGV[2] = window in ms, ARGV[3] = unique request id (uuid4().hex, generated by the server)
-- Returns {allowed (1|0), remaining, retry_after_ms}
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local t = server.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
server.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local n = server.call('ZCARD', KEYS[1])
if n < limit then
  server.call('ZADD', KEYS[1], now, ARGV[3])
  server.call('PEXPIRE', KEYS[1], window)
  return {1, limit - n - 1, 0}
end
if limit == 0 then
  return {0, 0, window}
end
local oldest = server.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return {0, 0, tonumber(oldest[2]) + window - now}
```

The member must be unique per request and chosen by the server. `ZADD` with a member already in the set only updates its score, so a client-chosen value (for example the trace ID from a client's `traceparent`) sent on every request keeps `ZCARD` at 1 and is never limited. Verified with limit 5, window 900 s, eight calls: one fixed member → all eight allowed, `ZCARD` 1; `uuid.uuid4().hex` per call → five allowed, three rejected, `ZCARD` 5. The middleware therefore always passes `uuid.uuid4().hex` and never a trace ID.

Verified with limit 3, window 1000 ms: `[1,2,0] [1,1,0] [1,0,0] [0,0,1000] [0,0,1000]`; `ZCARD` stays 3 after the rejects (rejected requests are not logged); after 1.05 s `[1,2,0]`. Limit 0 → `[0,0,60000]` and no key. The time comes from the server's `TIME`, so API pods with skewed clocks agree. Memory: one sorted-set entry per accepted request in the window, so the log is used only for low limits (login 5, checkout 5). Through the middleware: six logins in a row → `200 ×5` with `X-RateLimit-Remaining` 4, 3, 2, 1, 0, then `429` with `Retry-After: 900`.

### Token bucket (`platform/scripts/token_bucket.lua`, verified)

```lua
-- KEYS[1] = rl:<subject>:<rulePath>:tb
-- ARGV[1] = capacity (tokens), ARGV[2] = refill window in ms (capacity tokens per window), ARGV[3] = tokens requested
-- Returns {allowed (1|0), remaining whole tokens, retry_after_ms}
local capacity = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local requested = tonumber(ARGV[3])
local rate = capacity / window                -- tokens per ms, fractional
local t = server.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local b = server.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1]) or capacity
local ts = tonumber(b[2]) or now
if now > ts then
  tokens = math.min(capacity, tokens + (now - ts) * rate)   -- keep the fraction
end
if tokens >= requested then
  tokens = tokens - requested
  server.call('HSET', KEYS[1], 'tokens', string.format('%.6f', tokens), 'ts', now)
  server.call('PEXPIRE', KEYS[1], math.min(window, math.ceil((capacity - tokens) / rate) + 1000))   -- never longer than the window: a raw IP in the key name
  return {1, math.floor(tokens), 0}
end
if rate == 0 then
  return {0, 0, window}
end
return {0, math.floor(tokens), math.ceil((requested - tokens) / rate)}
```

Verified: capacity 5 per 1000 ms → five `[1,n,0]` then `[0,0,200]`; stored `tokens 0.000000`, `PTTL` 999 (the TTL is capped at the 1000 ms window; without the cap it was 2000). Capacity 3 per 60 s: after one call `PTTL` 21000, after three calls 60000. Capacity 1 per 2000 ms, one call every 1.1 s → allowed pattern `[1,0,1,0,1,0]` (the 0.55-token remainders add up). Through the middleware (`/api/agent`, capacity 3 per 60 s): `200 200 200 429`, `Retry-After: 20`.

What is wrong with the HACKATHON token bucket (both reproduced against the container with the HACKATHON script):

1. `refill = math.floor(elapsed * rate)` followed by `last_refill = now` on every success throws away the fractional tokens. With rate 0.6/s, capacity 1 and a request every 1.5 s for 60 s, it allowed **20** of 40 requests; the configured rate allows about 36.
2. `now` comes from the caller. With two API pods 2 s apart, `elapsed` goes negative, `refill` is negative and tokens drain: calls at `now` 1000, 998, 998 with capacity 5 left `[1,4] [1,1] [1,0]`.
3. The key `ratelimit:bucket:{userId}:{endpoint}` grows with every distinct endpoint string if `endpoint` is the request path (product IDs in paths). The design keys by the matched rule path.
4. `HMSET` is deprecated; `redis.call` works in Valkey but conventions use `server.call`.

The fixed design keeps the fraction (no `floor`, `tokens` stored with 6 decimals), takes time from `TIME`, ignores negative elapsed time, and returns the retry time.

### HACKATHON sliding-window log

`ZADD` first, then `ZREMRANGEBYSCORE`, then `ZCARD` and "if count > limit, reject": three separate commands (not atomic: parallel requests all see a low count), the rejected request is already in the log, so a client that keeps retrying stays blocked forever, and the key has no TTL. `sliding_log.lua` removes old entries, counts, and adds only accepted requests, in one atomic script with a `PEXPIRE`.

## 4. API

No new endpoints. The limiter adds headers to every response of a rate-limited route and can short-circuit any `/api/*` request.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| any | `/api/*` | optional | any | handler response plus `X-RateLimit-Limit: <limit>`, `X-RateLimit-Remaining: <n>`, `X-RateLimit-Reset: <unix seconds>` | `429 rate_limit_exceeded` with `Retry-After`; `401 authentication_required` when the anonymous limit is 0; `503 dependency_unavailable` on fail-closed routes |

`429` body (HACKATHON text, plus the `details` object the error format requires):

```json
{"error": "rate_limit_exceeded", "message": "Too many requests. Try again in 41 seconds.",
 "details": {"limit": 10, "windowSeconds": 60, "retryAfter": 41}}
```

`X-RateLimit-Reset` is the window end for fixed windows, `now + retry` when a sliding or bucket check blocks, and an upper bound (`now + window`) when it passes. Routes outside `/api/` (`/healthz/*`, `/metrics`) are not limited and get no headers.

### Middleware (`platform/ratelimit.py`)

Ran with a Flask 3.1.3 test client against the container, Python 3.14. Production code calls the typed wrappers (`phprefixes`, `increx`) of `clients/valkey.py` instead of `custom_command`.

```python
import hmac
import ipaddress
import re
import time
import uuid
from dataclasses import dataclass

from flask import Flask, Response, g, jsonify, request
from glide_sync import GlideClient, Script

RULES_KEY = "ratelimit:rules"
RULE_CACHE_TTL = 10.0          # seconds a process keeps a looked-up rule
RULE_CACHE_MAX = 4096
FAIL_CLOSED = ("/api/auth/login/", "/api/checkout/")
SCRIPTS = "platform/scripts/"


@dataclass(frozen=True)
class Rule:
    path: str                  # stored with a trailing slash, e.g. '/api/cart/'
    anonymous: int
    authenticated: int
    window: int
    algorithm: str = "fixed"   # 'fixed' | 'sliding' | 'token_bucket'


def normalise(path: str) -> str:
    """Collapse repeated slashes and end with one slash, so prefixes match whole segments."""
    return re.sub(r"/{2,}", "/", path).rstrip("/") + "/"


def client_ip(origin_secret: str) -> str:
    """CloudFront-Viewer-Address is trusted only when the request carries the secret origin header (ADR 0011)."""
    sent = request.headers.get("X-Origin-Verify", "")
    viewer = request.headers.get("CloudFront-Viewer-Address")
    raw = request.remote_addr or "0.0.0.0"
    if viewer and origin_secret and hmac.compare_digest(sent, origin_secret):
        raw = viewer.rsplit(":", 1)[0].strip("[]")      # '203.0.113.7:46532' or '[2001:db8::1]:46532'
    ip = ipaddress.ip_address(raw)
    if ip.version == 6:
        return str(ipaddress.ip_network(f"{ip}/64", strict=False).network_address)   # one subject per /64
    return str(ip)


class RateLimiter:
    def __init__(self, valkey: GlideClient, origin_secret: str) -> None:
        self.v = valkey
        self.origin_secret = origin_secret
        self.cache: dict[str, tuple[float, Rule | None]] = {}
        self.sliding = Script(open(SCRIPTS + "sliding_log.lua").read())
        self.bucket = Script(open(SCRIPTS + "token_bucket.lua").read())

    def rule_for(self, path: str) -> Rule | None:
        hit = self.cache.get(path)
        now = time.monotonic()
        if hit and now - hit[0] < RULE_CACHE_TTL:
            return hit[1]
        reply = self.v.custom_command(["PHPREFIXES", RULES_KEY, path, "COUNT", "1", "WITHVALUES"])
        rule = None
        if reply:
            p, f = reply[0]
            rule = Rule(p.decode(), int(f[b"anonymous"]), int(f[b"authenticated"]), int(f[b"window"]),
                        f.get(b"algorithm", b"fixed").decode())
        if len(self.cache) >= RULE_CACHE_MAX:
            self.cache.clear()
        self.cache[path] = (now, rule)
        return rule

    def check(self) -> Response | None:
        path = normalise(request.path)
        if not path.startswith("/api/"):
            return None
        user_id = g.get("user_id")                       # set by the auth before_request (feature 01)
        try:
            rule = self.rule_for(path)
            if rule is None:
                return None
            limit = rule.authenticated if user_id else rule.anonymous
            if limit == 0 and not user_id:
                return error(401, "authentication_required", "Sign in to use this endpoint.", {})
            subject = user_id or f"ip:{client_ip(self.origin_secret)}"
            now = int(time.time())
            if rule.algorithm == "fixed":
                start = now // rule.window * rule.window
                count, applied = self.v.custom_command(
                    ["INCREX", f"rl:{subject}:{rule.path}:{start}", "EX", str(rule.window), "ENX", "UBOUND", str(limit)])
                remaining, reset = limit - count, start + rule.window
            else:
                script, suffix = (self.sliding, "log") if rule.algorithm == "sliding" else (self.bucket, "tb")
                extra = [uuid.uuid4().hex] if suffix == "log" else ["1"]   # never a client-influenced value
                applied, remaining, retry_ms = self.v.invoke_script(
                    script, keys=[f"rl:{subject}:{rule.path}:{suffix}"], args=[str(limit), str(rule.window * 1000), *extra])
                reset = now + (-(-retry_ms // 1000) if not applied else rule.window)
        except Exception:                                # valkey-state timeout or connection error
            if path.startswith(FAIL_CLOSED):
                return error(503, "dependency_unavailable", "Try again shortly.", {})
            return None                                  # fail open for everything else
        g.rl_headers = {"X-RateLimit-Limit": str(limit), "X-RateLimit-Remaining": str(max(0, remaining)),
                        "X-RateLimit-Reset": str(reset)}
        if not applied:
            retry = max(1, reset - now)
            resp = error(429, "rate_limit_exceeded", f"Too many requests. Try again in {retry} seconds.",
                         {"limit": limit, "windowSeconds": rule.window, "retryAfter": retry})
            resp.headers["Retry-After"] = str(retry)
            return resp
        return None


def error(status: int, code: str, message: str, details: dict[str, object]) -> Response:
    resp = jsonify({"error": code, "message": message, "details": details})
    resp.status_code = status
    return resp


def install(app: Flask, limiter: RateLimiter) -> None:
    app.before_request(limiter.check)

    @app.after_request
    def add_headers(resp: Response) -> Response:
        for k, val in g.get("rl_headers", {}).items():
            resp.headers.setdefault(k, val)
        return resp
```

Results of that run: eleven anonymous `GET /api/cart/items/product:x` → ten `200`, then `429` with `X-RateLimit-Limit: 10`, `X-RateLimit-Remaining: 0`, `Retry-After: 41`; `/api/cartography` got the `/api/` limit (30); a signed-in cart call got limit 30, remaining 29; anonymous `POST /api/checkout/start` → `401`; a `CloudFront-Viewer-Address` without the secret header was ignored (subject `127.0.0.1`), with it the subject was `198.51.100.9`; `[2001:db8:1:2:3::9]` became `2001:db8:1:2::`. With the container paused (250 ms timeout): `GET /api/search` `200` (open), `POST /api/auth/login` and `POST /api/checkout/start` `503` (closed).

The rule cache holds the `PHPREFIXES` answer per normalised path for 10 s, bounded at 4096 entries (cleared when full). Hot paths such as `/api/search/` are always hits, so the steady state is one `INCREX`. Paths with IDs (`/api/products/<id>/`) miss once per path per 10 s and cost one more round trip.

## 5. Flows

### Request check

```mermaid
flowchart TD
  A["/api/* request, g.user_id set by feature 01"] --> N["normalise path: collapse //, add trailing /"]
  N --> C{"Rule in process cache (10 s)?"}
  C -- no --> P["PHPREFIXES ratelimit:rules path COUNT 1 WITHVALUES"]
  P --> R
  C -- yes --> R{"Rule found?"}
  R -- no --> PASS[Handler, no headers]
  R -- yes --> L{"Anonymous and limit = 0?"}
  L -- yes --> U401[401 authentication_required]
  L -- no --> S["subject = user:uuid or ip:addr"]
  S --> ALG{algorithm}
  ALG -- fixed --> F["INCREX rl:subject:rule:windowStart EX w ENX UBOUND limit"]
  ALG -- sliding --> SL["EVALSHA sliding_log"]
  ALG -- token_bucket --> TB["EVALSHA token_bucket"]
  F --> D{applied?}
  SL --> D
  TB --> D
  D -- yes --> OK[Handler, X-RateLimit headers]
  D -- no --> T429["429 rate_limit_exceeded, Retry-After"]
  P -- "valkey-state error" --> FC{"Login or checkout?"}
  F -- "valkey-state error" --> FC
  FC -- yes --> E503[503 dependency_unavailable]
  FC -- no --> PASS
```

### Fixed window over time

```mermaid
sequenceDiagram
  autonumber
  participant B as Client ip 203.0.113.7
  participant API as api
  participant V as valkey-state
  B->>API: GET /api/cart (t = 1796079605)
  API->>V: INCREX rl:ip:203.0.113.7:/api/cart/:1796079600 EX 60 ENX UBOUND 10
  V-->>API: 1, 1
  API-->>B: 200, Limit 10, Remaining 9, Reset 1796079660
  Note over B,API: nine more calls in the same minute
  B->>API: GET /api/cart (11th, t = 1796079619)
  API->>V: INCREX ... same key
  V-->>API: 10, 0
  API-->>B: 429, Remaining 0, Retry-After 41
  B->>API: GET /api/cart (t = 1796079661)
  API->>V: INCREX rl:ip:203.0.113.7:/api/cart/:1796079660 EX 60 ENX UBOUND 10
  V-->>API: 1, 1
  API-->>B: 200, Remaining 9
```

### Rule sync

```mermaid
sequenceDiagram
  participant CJ as CronJob ratelimit-sync (1 min)
  participant PG as PostgreSQL
  participant V as valkey-state
  participant API as api processes
  CJ->>PG: SELECT rtrim(path_prefix,'/') || '/', anonymous, authenticated, window_seconds, algorithm
  alt no rows
    CJ-->>CJ: log ratelimit.sync.empty, exit 1
  else rows
    CJ->>V: PHSET ratelimit:rules path FIELDS 4 ... (each row)
    CJ->>V: PHPATHSCAN ratelimit:rules 0 COUNT 100 (until cursor 0)
    CJ->>V: PHDEL ratelimit:rules path (each path not in PG)
  end
  API->>V: PHPREFIXES on cache miss (entries live 10 s)
```

## 6. Consistency, concurrency and failure modes

| Case | Effect | Handling |
|------|--------|----------|
| `valkey-state` down or slow (> 250 ms) | No counters | Fail open, except `/api/auth/login/` and `/api/checkout/` → `503`. CloudFront/WAF rate rules remain the outer limit |
| Burst at a fixed-window edge | Up to 2 × limit in a short span across two windows | Accepted for the fixed default; login and checkout use the sliding log |
| API pods with skewed clocks | Fixed windows start up to the skew apart | Pods run NTP (chrony on the EC2 host); sliding and bucket scripts use the server `TIME` |
| Parallel requests from one subject | | `INCREX` and the scripts are atomic: never more than `limit` accepted |
| Rules table emptied by mistake | | Sync refuses an empty set; existing `ratelimit:rules` stays |
| `ratelimit:rules` missing (Valkey rebuilt) | No rule matches → no limits until the next sync (≤ 60 s) | The deploy runs the sync; `ratelimit_rules_loaded` gauge alerts at 0 |
| Shared IP (NAT, mobile CGNAT, offices) | Many anonymous users share one IP counter, so one noisy user can use up the anonymous quota of the others | Signed-in users are limited per user; the anonymous limits are per IP by design; the login rule is 30 per 15 minutes per IP and the per-email counter (feature 01) is what stops guessing |
| Valkey loses the last second | Some counters undercount | Harmless |

## 7. Security

- The client IP is not taken from `X-Forwarded-For`. `CloudFront-Viewer-Address` is set by CloudFront (origin request policy) and trusted only when `X-Origin-Verify` matches the secret CloudFront adds as a custom origin header (ADR 0011; setting `ORIGIN_VERIFY_SECRET`, compared with `hmac.compare_digest`). Requests that reach the origin directly are keyed by the socket address.
- IPv6 callers are grouped by `/64`, because one host often controls a whole `/64`.
- The subject for a signed-in user is the user ID, so rotating IPs doesn't help a signed-in abuser, and many users behind one NAT don't share a limit.
- Key names hold an IP address. IPs are personal data under GDPR, UK GDPR and similar laws, so the keys live **at most 15 minutes**: rule windows are capped at 900 s by the sync job, fixed-window keys (`ENX`) and sliding logs expire after one window, the token bucket TTL is capped at the window. Keys are never logged in bulk; log events and metrics carry the IP truncated to `/24` or `/48` (17/11). The user subject (`user:<uuid>`) is pseudonymous and is deleted with the account (17/08).
- Rules come only from PostgreSQL via the sync job; requests can't create rule paths. Key cardinality is bounded by subjects × rules.
- Request IDs in the sliding log are `uuid.uuid4().hex`, generated per request by the API. No header or body value reaches a rate-limit key name or log member.
- ACL: covered by the `app-api` role (limiter) and the `app-worker` role (the `ratelimit-sync` CronJob) in 00-platform section 7 (the only role definition); this feature needs keys `ratelimit:rules` and `rl:*`, and no channels.

## 8. Observability

- Metrics: `ratelimit_decisions_total{rule, result="allowed|limited|unauthenticated|failed_open|failed_closed"}`, `ratelimit_check_seconds` histogram (target p99 < 2 ms), `ratelimit_rule_cache_misses_total`, `ratelimit_rules_loaded` (gauge from the sync job).
- Log events: `ratelimit.limited` (`rule`, `subject` as `user:<uuid>` or the IP's `/24` / `/48`, `retryAfter`), sampled 1 in 10; `ratelimit.sync` with counts; `ratelimit.fail_open`.
- Trace span: `ratelimit.check` with attributes `rule`, `algorithm`, `result`.

## 9. Test plan (TDD)

1. Unit: `normalise("/api//cart") == "/api/cart/"`, `normalise("/api/cart/") == "/api/cart/"`, `normalise("/api") == "/api/"`.
2. Unit: `client_ip` with no header, with a header and no secret, with a wrong secret, with the right secret (IPv4 and bracketed IPv6), IPv6 grouped by `/64`.
3. Integration: `test_cartography_does_not_match_cart_rule`, `test_longest_prefix_rule_applies`, `test_unmatched_path_has_no_limit`.
4. Integration: `test_fixed_window_blocks_at_limit` (the verified INCREX sequence), `test_ubound_zero_creates_no_key`.
5. Integration: `sliding_log.lua`: the verified sequence; rejected requests are not logged; `test_sliding_window_has_no_boundary_burst` (limit 5 in 2 s: five at t=1.9 s, none accepted at t=2.1 s).
6. Integration: `token_bucket.lua`: the verified sequences; `test_token_bucket_keeps_fractional_refill`; regression test running the HACKATHON script shows 20 allowed (documents the bug).
7. Contract: `test_headers_reflect_remaining_quota`, `test_429_body_and_retry_after`, `test_anonymous_checkout_is_401_not_429`, `test_authenticated_limit_is_higher`, `test_limits_are_independent_per_user_and_rule`.
8. Contract: `test_spoofed_viewer_header_is_ignored`.
9. Integration: `test_fail_open_for_reads_fail_closed_for_login_and_checkout` (pause the container).
10. Integration: `test_rule_change_applies_within_70_seconds` (sync + cache, with the cache TTL patched to 0 in the test).
11. Integration (PG + Valkey): `test_sync_adds_updates_and_removes_rules`, `test_sync_refuses_empty_rule_set`, `test_sync_refuses_window_over_900_seconds` (a row with `window_seconds` 901 is skipped and the sync exits non-zero).
12. Performance: `test_limiter_overhead_under_2ms`: p99 of 2000 `check()` calls under 2 ms against the test container.
13. Concurrency: 50 threads, limit 10 → exactly 10 accepted for each algorithm.
14. Contract: `test_repeated_traceparent_does_not_bypass_sliding_limit`: thirty-one `POST /api/auth/login` with the same `traceparent` header from one IP → thirty pass the limiter, the thirty-first gets `429`; `ZCARD rl:ip:...:/api/auth/login/:log` is 30.
15. Integration: `test_ip_keyed_counters_expire_within_15_minutes`: after one request per algorithm from `ip:198.51.100.9`, `PTTL` of every `rl:ip:*` key is at most 900000 ms (fixed 60 s, sliding login 900 s, token bucket never above its window).
16. Integration: `test_login_ip_rule_allows_30_per_15_minutes`: 30 `POST /api/auth/login` from one IP pass the limiter, the 31st gets `429 rate_limit_exceeded`; the per-email counter (feature 01) still blocks the sixth wrong password for one email.
17. Integration: `test_shared_ip_signed_in_users_have_own_limits`: two signed-in users behind the same IP each get their own `rl:user:*` counter.

## 10. Issue breakdown

See [`docs/issues/12-rate-limiting/`](../../issues/12-rate-limiting/):

1. [Rules table, seed and sync to the Path Hash](../../issues/12-rate-limiting/01-rules-and-sync.md)
2. [Fixed-window middleware, headers and 429](../../issues/12-rate-limiting/02-fixed-window-middleware.md)
3. [Client IP from CloudFront and IPv6 grouping](../../issues/12-rate-limiting/03-client-ip.md)
4. [Sliding-window log and token bucket scripts](../../issues/12-rate-limiting/04-sliding-and-token-bucket.md)

## 11. Open questions

- None. The earlier question about the per-IP login rule is settled: 30 per 15 minutes per IP (shared mobile carrier and office NATs exist everywhere), with the per-email limit of feature 01 as the guessing control.
