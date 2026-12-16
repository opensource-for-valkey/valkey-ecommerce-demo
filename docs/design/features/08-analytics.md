# 08. Analytics with Prometheus

> HACKATHON.md: Challenge 8. Depends on: 00-platform (outbox streams, consumer groups, `dedupe:` keys), 01-auth, 21-staff-console (`require_staff`), 03-cart-coupons (the cart service appends `add_to_cart` entries to `events:interaction`), 04-trending (the `events:interaction` entry format), 10-checkout (`order.*` events, `order:<uuid>` read model).

## 1. Goal and scope

Operators see how the shop is doing (orders, revenue, active users, cart abandonment, stock) and how the system behaves (request latency, Valkey latency, error rates) in Grafana and in an admin dashboard that is never more than 5 seconds behind.

Two kinds of numbers, two mechanisms:

- **System metrics** are per process: `prometheus_client` 0.26.0 counters and histograms in multiprocess mode under Gunicorn, scraped by Prometheus from every pod.
- **Business metrics** are shop-wide: time-bucketed Valkey counters, hashes and HyperLogLogs fed by the `analytics` consumer group on the outbox streams, plus Valkey Search reducers over the `order:<uuid>` read models. A custom collector reads them at scrape time on a separate path, scraped once through a Service.

In scope: the counters and their consumer, `/metrics`, `/metrics/business`, the analytics API, `idx:orders`, hot-key export, Prometheus scrape and alert rules, Grafana dashboards as JSON in the repo.

Out of scope: long-term reporting beyond the counters' retention (7 days hourly, 24 hours per minute; PostgreSQL holds the facts for anything older), per-vendor analytics, A/B testing.

### Changes from HACKATHON.md

| HACKATHON.md | This design | Why |
|--------------|-------------|-----|
| `ZADD metrics:api_latency:{minute} 45 {requestId}` for percentiles | Prometheus histogram `http_request_duration_seconds` (Grafana), plus a fixed-size bucket hash `metrics:latency:<minute>` in Valkey for the admin dashboard | One sorted-set member per request costs about 74 bytes (measured: 6000 members, 444,632 bytes). At 100 requests/s with 1 h retention that is 27 MB; at 1000 requests/s, 267 MB. The bucket hash is about 40 to 200 bytes per minute whatever the traffic |
| `ZRANGEBYSCORE metrics:api_latency:{minute} -inf +inf` then index into the result | (if a sorted set is ever used) `ZRANGE key <rank> <rank> WITHSCORES` with `rank = floor(q * ZCARD)` | The HACKATHON form ships every member to the client to read one value |
| `HINCRBY metrics:latency_histogram:{minute} "le_10" 1` ... `"le_inf"` | Field = upper bound of the **one** bucket the request falls in (`5`, `10`, `25`, ..., `inf`); cumulative sums are computed when reading | Fields named `le_` suggest Prometheus' cumulative buckets, but the example increments one field per request, so the stored counts are not cumulative. The name now says what is stored |
| `HSET metrics:gauges items_in_stock 48230` | `HSETEX metrics:gauges EX 900 FIELDS 1 items_in_stock <n>`; computed gauges (abandonment) are calculated at read time | A gauge without TTL shows its last value forever after the writer stops |
| `INCREX metrics:counters:valkey_commands:{minute}` per Valkey command | Prometheus histogram `valkey_command_duration_seconds` in process | Counting each command with another Valkey command doubles the write load |
| `INCREX metrics:counters:http_requests:{status_code}:{minute}` per status code | Per status class: `metrics:http:<2xx..5xx>:<minute>` | Same data for the dashboard with 4 keys per minute instead of one per status code; Prometheus keeps the exact codes |
| `INCREX metrics:revenue:{hour} BYINT 100299` | Two counters per order: `metrics:revenue:<hour>` with `BYINT <reportingTotalAmount>` (always in `REPORTING_CURRENCY`, default EUR) and `metrics:revenue:cur:<CUR>:<hour>` with `BYINT <totalAmount>` in the order's own currency | Orders come in many currencies, and adding INR paise to yen to euro cents gives a meaningless number. One reporting-currency sum answers "how much", the per-currency sums answer "in what". Tax is already inside `total` for inclusive-tax countries and added on top for exclusive ones (ADR 0016 section 4); revenue is the amount the shopper paid |
| `idx:orders` on `$.createdAtTs` only, revenue over every order | `idx:orders` adds `$.confirmedAtTs`, `$.reportingTotal`, `$.currency` and `$.shippingCountry`; revenue queries filter `@status:{confirmed\|shipped\|delivered}` and `@confirmedAt` and sum `@reportingTotal` | Pending and cancelled orders are not revenue; `@total` is in the order currency and must never be summed across currencies |
| Active users and cart abandonment count every visitor | Active users skip visitors without `analytics` consent. Cart abandonment skips every `events:interaction` entry with an empty `viewerId` (the cart service writes it empty when the viewer has not granted `personalization`, feature 04) and buyers without `personalization` consent; the numbers undercount and say so (section 3, "Consent") | Statistics about people are optional processing; the counters over orders and products stay complete |
| `CONFIG SET hotkeys-top-k 20` at runtime | `hotkeys-top-k 20` in `valkey-state.conf`; `HOTKEYS GET` through the `metrics` ACL user with `+hotkeys\|get` | `CONFIG` is `@admin`, which no application user has (conventions section 8) |
| "Metrics Storage: Sorted Sets (score = timestamp)" vs the example's score = latency | No sorted sets for metrics | See the first row |

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Business metric: orders per minute | `metrics:orders:count:<minute>` (`INCREX ... EX 86400 ENX`); gauge `shop_orders_last_minute`; series `GET /api/analytics/orders` | `test_order_confirmed_increments_minute_and_hour_buckets` |
| Business metric: revenue per hour | `metrics:revenue:<hour>` in `REPORTING_CURRENCY` (`INCREX ... BYINT <reportingTotalAmount> EX 604800 ENX`) and `metrics:revenue:cur:<CUR>:<hour>` per order currency; `GET /api/analytics/revenue` (`?currency=` picks the breakdown) | `test_revenue_is_summed_per_hour`, `test_revenue_reporting_and_per_currency` |
| Business metric: active users | `active_users:<YYYYMMDD>:<HH>` HyperLogLog, `PFCOUNT` over 1 or 24 keys; only viewers with `analytics` consent are added | `test_active_users_counts_distinct_users`, `test_active_users_skips_viewer_without_analytics_consent` |
| Business metric: cart abandonment rate | `1 - PFCOUNT metrics:buyers:<hour> / PFCOUNT metrics:carts:<hour>`, previous complete hour, clamped to 0..1; both sets hold only viewers who granted `personalization` (entries with an empty `viewerId` are skipped) | `test_cart_abandonment_ratio`, `test_abandonment_ignores_viewer_without_consent` |
| At least 5 business metrics | Orders per minute, orders per hour, revenue per hour (reporting currency and per currency), average order value, active users (1 h and 24 h), cart abandonment, items in stock, p95 order value, distinct buyers | `test_business_collector_exposes_all_metrics` |
| System metric: API response times | `http_request_duration_seconds` histogram `{method, route}` | `test_request_is_observed_in_histogram` |
| System metric: Valkey command latency | `valkey_command_duration_seconds` histogram `{instance, command}` from the client wrapper | `test_valkey_wrapper_observes_latency` |
| System metric: error rates | `http_requests_total{status}`, `errors_total{service,type}` (feature 09), `metrics:http:5xx:<minute>` | `test_5xx_counted` |
| At least 3 system metrics | The three above plus `valkey_hot_key_qps{key}`, `stream_group_lag{stream,group}`, `stream_group_pending{stream,group}` | as above |
| Valkey sorted sets, hashes, HyperLogLog for aggregation | Hashes (`metrics:latency:<minute>`, `metrics:gauges`), HyperLogLog (`active_users:`, `metrics:buyers:`, `metrics:carts:`), counters; sorted sets rejected (section 1) | |
| `/metrics` in Prometheus exposition format | `/metrics` (multiprocess registry) and `/metrics/business` (collector registry) on the metrics port 9100 | `test_metrics_exposition_parses`, scrape test with Prometheus 3.16.0 config |
| Time-bucketed keys with TTL cleanup | Minute buckets 24 h, hour buckets 7 days, HLLs 48 h, all with TTL set on creation (`ENX`, `EXPIRE ... NX`) | `test_every_metrics_key_has_a_ttl` |
| Prometheus can scrape `/metrics` | Scrape config validated with `promtool check config` (section 5) | `test_prometheus_scrapes_metrics` (testcontainers, nightly) |
| Dashboard updates with < 5 s delay | `GET /api/analytics/dashboard` reads Valkey live; counters lag the commit by relay + consumer (target p99 under 1 s); the admin UI polls every 2 s | `test_dashboard_reflects_order_within_5_s` |
| Latency percentiles p50, p95, p99 calculable from stored data | PromQL `histogram_quantile` on the Prometheus TSDB; the dashboard interpolates from `metrics:latency:<minute>` | `test_quantile_from_buckets` |
| `GET /api/analytics/dashboard` | Section 4, admin only | contract test |
| `GET /api/analytics/revenue?from=&to=&interval=1h` | Section 4 | contract test |
| `GET /api/analytics/orders?from=&to=` | Section 4 | contract test |
| `GET /api/analytics/active-users` | Section 4 | contract test |
| Order KPIs from order documents with Search reducers | `idx:orders`, `FT.AGGREGATE ... GROUPBY 0 REDUCE COUNT/SUM/AVG/QUANTILE/COUNT_DISTINCTISH` | `test_order_kpis_from_index` |
| Hot keys as a system metric | `HOTKEYS GET` through the `metrics` user, exported as `valkey_hot_key_qps{key}` | `test_hot_keys_exported` |

## 3. Data model

### PostgreSQL

None owned. The counters are derived and approximate; the facts are `orders`, `order_items` and `payments` (feature 10). Reports older than the counters' retention query PostgreSQL through the `shop_readonly` role.

### Valkey

All keys on `valkey-state`. Verified with GLIDE 2.6.0 and `valkey-cli` against Valkey 9.2.0. Bucket arithmetic follows conventions section 5 (UTC): `<minute> = ts // 60 * 60`, `<hour> = ts // 3600 * 3600`.

| Key | Written by | Command | Reply (verified) |
|-----|-----------|---------|------------------|
| `metrics:orders:count:<minute>` | `analytics` consumer on `order.confirmed` | `INCREX metrics:orders:count:1747905300 EX 86400 ENX` | `[1, 1]`, then `[2, 1]`; `TTL` 86400, not extended by later calls |
| `metrics:orders:count:h:<hour>` | same | `INCREX metrics:orders:count:h:1747904400 EX 604800 ENX` | `[n, 1]` |
| `metrics:revenue:<hour>` | same | `INCREX metrics:revenue:1747904400 BYINT 1782 EX 604800 ENX` (the order's `reportingTotalAmount`, in `REPORTING_CURRENCY`) | `[1782, 1782]`; after a second order of 1998: `[3780, 1998]` |
| `metrics:revenue:cur:<CUR>:<hour>` | same | `INCREX metrics:revenue:cur:INR:1747904400 BYINT 179910 EX 604800 ENX` (the order's `totalAmount`, minor units of its own currency) | `[179910, 179910]`; a JPY order of 3500 creates its own key: `[3500, 3500]`, so `GET` of INR still reads 179910 |
| `metrics:buyers:<hour>` | same, only when the buyer's latest `personalization` consent is granted | `PFADD metrics:buyers:<hour> <userId>` + `EXPIRE metrics:buyers:<hour> 172800 NX` | `1`; `EXPIRE ... NX` returns `1` once, then `0` |
| `metrics:checkouts:<hour>` | `analytics` consumer on `order.created` | `INCREX metrics:checkouts:<hour> EX 604800 ENX` | |
| `metrics:carts:<hour>` | `analytics` consumer on `type add_to_cart` entries of `events:interaction` (fields `type productId categoryId viewerId ts`, format from feature 04). The cart service (feature 03) appends them after `cart_upsert.lua` reports a quantity increase; clients cannot write them (`POST /api/events/add-to-cart` is an accepted no-op). An entry with an **empty `viewerId` is skipped** for this metric | `PFADD metrics:carts:<hour> <viewerId>` + `EXPIRE ... 172800 NX` | `PFADD` is idempotent, so these entries need no dedupe key |
| `active_users:<YYYYMMDD>:<HH>` | api, after each authenticated response **when the request carries `analytics` consent** | `PFADD active_users:20250522:09 user:<uuid>` + `EXPIRE ... 172800 NX` | `PFCOUNT active_users:20250522:08 active_users:20250522:09` returns the union count (`3` for {a,b} and {a,c}) |
| `metrics:latency:<minute>` | api, after each response | `HINCRBY metrics:latency:<minute> <bucket> 1` + `EXPIRE ... 86400 NX` | `HGETALL` gives e.g. `5 1 25 2 50 2 100 5` |
| `metrics:http:<class>:<minute>` | api, after each response | `INCREX metrics:http:5xx:<minute> EX 86400 ENX` | |
| `metrics:gauges` | stock reconciler (feature 10) | `HSETEX metrics:gauges EX 900 FIELDS 1 items_in_stock 48230` | `1` |
| `dedupe:analytics:<outboxId>` | `analytics` consumer | `SET dedupe:analytics:<id> 1 NX EX 604800` | `OK`, then nil for a duplicate |
| `idx:orders` | `ops` user at deploy | `FT.CREATE` below | `OK` |

Every key above has its own row in the conventions section 6 registry.

The per-request writes go in one non-atomic GLIDE batch after the response has been sent (`response.call_on_close`), so they add one round trip to the worker thread and none to the client's latency:

```python
import time

from glide_sync import Batch

DAY, TWO_DAYS = "86400", "172800"
BOUNDS_MS = (5, 10, 25, 50, 100, 250, 500, 1000, 2500)


def record_request(client, user_id: str | None, status: int, duration_ms: float, now: float,
                   analytics_consent: bool = False) -> None:
    ts = int(now)
    m = ts // 60 * 60
    bucket = next((str(x) for x in BOUNDS_MS if duration_ms <= x), "inf")
    b = Batch(is_atomic=False)
    b.custom_command(["HINCRBY", f"metrics:latency:{m}", bucket, "1"])
    b.custom_command(["EXPIRE", f"metrics:latency:{m}", DAY, "NX"])
    b.custom_command(["INCREX", f"metrics:http:{status // 100}xx:{m}", "EX", DAY, "ENX"])
    if user_id and analytics_consent:        # no consent, no per-person statistic
        hll = "active_users:" + time.strftime("%Y%m%d:%H", time.gmtime(ts))
        b.custom_command(["PFADD", hll, user_id])
        b.custom_command(["EXPIRE", hll, TWO_DAYS, "NX"])
    client.exec(b, raise_on_error=False)   # metrics never fail a request
```

The `analytics` consumer (consumer group `analytics` on `events:order` and `events:interaction`, in the `jobs` process; like every group it is created by `flask streams init` in the pre-deploy Job with ID `0`, never by the process) handles `order.confirmed` like this. The event payload is the shared contract from feature 10 (`userId`, `confirmedAt`, `confirmedAtTs`, `items`, bare UUIDs); the payload carries `currency`, `totalAmount`, `reportingCurrency` and `reportingTotalAmount`, so the consumer needs no query for the amounts, and converts `userId` to `user:<uuid>`. Revenue is the order total (after discount, with shipping, tax as the order's tax mode says), not the sum of the item lines. The reporting amount was converted once, at confirm time, with the rate in force then (`fx_as_of`); the consumer never converts, so a rate change later does not rewrite history. The dedupe key comes first, so a crash between the two steps loses one event's increments instead of counting it twice; the dashboard numbers are approximate by design, and `idx:orders` / PostgreSQL give exact ones.

```python
from glide_sync import Batch

DAY, WEEK, TWO_DAYS = "86400", "604800", "172800"


def on_order_confirmed(client, outbox_id: str, user_id: str, currency: str, total: int,
                       reporting_total: int, confirmed_at_ts: int, analytics_consent: bool) -> bool:
    if client.custom_command(["SET", f"dedupe:analytics:{outbox_id}", "1", "NX", "EX", WEEK]) is None:
        return False
    m, h = confirmed_at_ts // 60 * 60, confirmed_at_ts // 3600 * 3600
    b = Batch(is_atomic=False)
    b.custom_command(["INCREX", f"metrics:orders:count:{m}", "EX", DAY, "ENX"])
    b.custom_command(["INCREX", f"metrics:orders:count:h:{h}", "EX", WEEK, "ENX"])
    b.custom_command(["INCREX", f"metrics:revenue:{h}", "BYINT", str(reporting_total), "EX", WEEK, "ENX"])
    b.custom_command(["INCREX", f"metrics:revenue:cur:{currency}:{h}", "BYINT", str(total), "EX", WEEK, "ENX"])
    if analytics_consent:
        b.custom_command(["PFADD", f"metrics:buyers:{h}", user_id])
        b.custom_command(["EXPIRE", f"metrics:buyers:{h}", TWO_DAYS, "NX"])
    client.exec(b, raise_on_error=True)
    return True
```

Verified (Valkey 9.2.0 through GLIDE 2.6.0): three orders (INR 179910 = EUR 1782, JPY 3500 = EUR 1998, INR 94800 = EUR 939; the amounts feature 10 computes from the seeded rates) give `metrics:revenue:<hour>` 4719, `metrics:revenue:cur:INR:<hour>` 274710, `metrics:revenue:cur:JPY:<hour>` 3500, and `metrics:revenue:cur:EUR:<hour>` stays absent. Without consent the JPY buyer is not added: `PFCOUNT metrics:buyers:<hour>` is 1 for the two consenting INR orders of one user. Every key has a TTL (604800 or 172800). The same outbox ID twice counts once. Buckets use the event's `confirmedAtTs`, not the time the consumer runs, so a lagging consumer still fills the right minute. Late events for minutes whose key already expired recreate the key with a fresh 24 h TTL; that is harmless because the API never reads buckets older than the retention window.

Quantiles from the bucket hash (linear interpolation inside the bucket, as PromQL `histogram_quantile` does; verified: counts `{5: 50, 10: 30, 25: 15, 50: 4, inf: 1}` give p50 5, p95 25, p99 50 ms):

```python
def quantile(q: float, counts: dict[str, int]) -> float | None:
    total = sum(counts.values())
    if total == 0:
        return None
    rank = q * total
    seen, lower = 0, 0.0
    for b in BOUNDS_MS:
        n = counts.get(str(b), 0)
        if seen + n >= rank and n > 0:
            return lower + (b - lower) * (rank - seen) / n
        seen += n
        lower = float(b)
    return float(BOUNDS_MS[-1])  # rank falls in the +Inf bucket: report the highest finite bound
```

For a window, the dashboard sums the fields of the minute hashes in that window (5 `HGETALL`s in one batch for 5 minutes).

#### Consent (ADR 0016 section 8)

Statistics about people need consent (ADR 0016 section 8); counts of orders, revenue and requests do not (they are about the shop, and the orders exist anyway). So:

- `active_users:*`: the api adds the viewer only when the request's `__Host-consent` cookie includes `analytics` (the viewer context from 17/03 and 17/07 exposes `consent.allows("analytics")`).
- `metrics:carts:<hour>`: the consumer skips `add_to_cart` entries whose `viewerId` is empty. Feature 04 defines the rule: the entry carries a `viewerId` only when the viewer granted `personalization`. So this metric follows `personalization`, not `analytics`; it is the population the stream can express without a second field.
- `metrics:buyers:<hour>`: to compare like with like, the consumer adds a buyer only if the buyer's latest `personalization` choice is granted. One indexed read (verified `Index Scan using consent_events_subject_idx`, newest row, no row counts as no consent; the verified run used purpose `analytics`, the `personalization` query differs only in the literal):

```sql
SELECT coalesce((SELECT granted FROM shop.consent_events
                 WHERE subject = %(subject)s AND purpose = 'analytics'
                 ORDER BY id DESC LIMIT 1), false);      -- subject = 'user:<uuid>'
```

Effect: `activeUsers` undercounts by the share of visitors without `analytics` consent, and `cartAbandonmentRate` (carts and buyers) by the share without `personalization` consent (with all purposes off until opt-in this can be most visitors), and a viewer who withdraws consent drops out of later hours but not out of hours already counted (HyperLogLogs can't remove members and hold no identifiable data). The dashboard says so: `approximate: true` and a `consent` note on those fields (`"analytics"` for active users, `"personalization"` for abandonment). Abandonment is a ratio of two consenting populations, so it stays meaningful even when both counts are small; the order, revenue and request counters are complete.

#### `idx:orders`

Created by the `ops` user (conventions section 7, ACL roles and Search):

```
FT.CREATE idx:orders ON JSON PREFIX 1 order: SCHEMA
  $.total AS total NUMERIC
  $.reportingTotal AS reportingTotal NUMERIC
  $.currency AS currency TAG
  $.shippingCountry AS shippingCountry TAG
  $.userId AS userId TAG
  $.status AS status TAG
  $.createdAtTs AS createdAt NUMERIC SORTABLE
  $.confirmedAtTs AS confirmedAt NUMERIC SORTABLE
```

`$.total` is in the order's currency and exists for the per-currency breakdown; every cross-currency number uses `@reportingTotal`, which is in `REPORTING_CURRENCY` (the document's `reportingCurrency` field is not indexed because it is the same for all documents of one deployment). Verified on 200 sample order documents in INR, EUR and JPY (150 confirmed with `confirmedAtTs` and `reportingTotal`, 50 pending without them): `num_docs` 200, so a document missing those fields is still indexed and simply never matches a `@confirmedAt` range.

```
FT.AGGREGATE idx:orders "@confirmedAt:[1747900000 1747912000] @status:{confirmed|shipped|delivered}"
  GROUPBY 0
  REDUCE COUNT 0 AS orders
  REDUCE SUM 1 @reportingTotal AS revenue
  REDUCE AVG 1 @reportingTotal AS aov
  REDUCE QUANTILE 2 @reportingTotal 0.95 AS p95_order_value
  REDUCE COUNT_DISTINCTISH 1 @userId AS buyers
  DIALECT 2
```

Reply (the mixed-currency sample, EUR cents): `[{orders: 150, revenue: 539058, aov: 3593.72, p95_order_value: 10393, buyers: 39}]`. Exact values computed in Python on the same documents: 150, 539058, buyers 39, nearest-rank p95 9978. `SUM` and `COUNT_DISTINCTISH` matched exactly; `QUANTILE` is approximate (4.2 % high here) and fine for a dashboard.

Breakdown by order currency (and, with `@shippingCountry`, by country), verified against sums computed in Python (`INR 4134355 / 40956 EUR cents / 59 orders`, `JPY 523077 / 298610 / 53`, `EUR 199492 / 199492 / 38`). With `DIALECT 2` the group field comes back under the name `$.currency`:

```
FT.AGGREGATE idx:orders "@confirmedAt:[<from> <to>] @status:{confirmed|shipped|delivered}"
  GROUPBY 1 @currency
  REDUCE COUNT 0 AS orders
  REDUCE SUM 1 @total AS revenue
  REDUCE SUM 1 @reportingTotal AS reportingRevenue
  SORTBY 2 @currency ASC
  DIALECT 2
```

The reply has one row per currency actually sold in the window, which is at most the number of enabled currencies, so the Prometheus label `currency` has bounded cardinality.

Hourly revenue in the reporting currency from the index, used by tests to cross-check the counters (verified, 5 buckets returned in order):

```
FT.AGGREGATE idx:orders "@confirmedAt:[<from> <to>] @status:{confirmed|shipped|delivered}"
  LOAD 1 @confirmedAt
  APPLY "floor(@confirmedAt / 3600) * 3600" AS hour
  GROUPBY 1 @hour REDUCE SUM 1 @reportingTotal AS revenue
  SORTBY 2 @hour ASC
  DIALECT 2
```

#### Hot keys

`valkey-state.conf` sets `hotkeys-top-k 20`. The defaults are `hotkeys-sampling-percentage 1` and `hotkeys-window-seconds 1` (`CONFIG GET hotkeys*`); `HOTKEYS GET` returns "the hottest keys of the last completed window" (`HOTKEYS HELP`). Through GLIDE the reply is a list of maps: `[{b'key': b'product:hot', b'db': 0, b'qps': 3306}]` (verified). With 1 % sampling, keys below a few hundred requests per second may not show up; the metric is for spotting hot spots, not for counting.

Valkey ACL: covered by the `app-metrics` role in 00-platform section 7 (the only role definition; password `VALKEY_METRICS_PASSWORD` from a Kubernetes Secret, `.env` locally). The collector needs read access to the keys `metrics:*` and `active_users:*`, `XINFO GROUPS` on `events:*`, `jobs:*` and `logs:app`, and `HOTKEYS GET`; it writes nothing and needs no channels. The dashboard's `FT.AGGREGATE idx:orders` runs on the api client (`app-api`), not on this one.

#### Shared decisions this feature relies on

- The conventions section 6 registry has one row per metrics key above.
- `idx:orders` has `$.confirmedAtTs AS confirmedAt NUMERIC SORTABLE` in addition to HACKATHON's four fields.
- The conventions section 6 registry gains `metrics:revenue:cur:<CUR>:<hour>` (counter, 7 days, feature 08); `metrics:revenue:<hour>` is now in `REPORTING_CURRENCY`; `active_users:*` and `metrics:buyers:<hour>` are written only for viewers with `analytics` consent.
- Counters that need no viewer (orders, revenue, checkouts, request counters, items in stock) are never skipped. Viewer-based metrics skip entries with an empty `viewerId` (cart abandonment) or requests without `analytics` consent (active users).
- 00-platform section 3: the `api` pods have a second Gunicorn bind, `0.0.0.0:9100`, for `/metrics` (in-pod bind; no host port; only the ClusterIP Service `api-metrics` selects it).

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/metrics` | none at the app; reachable only on port 9100 inside the cluster (section 7) | | `200 text/plain; version=0.0.4` exposition of this pod's process metrics (all Gunicorn workers aggregated) | `404` on any other port |
| GET | `/metrics/business` | same | | `200` exposition of the business collector | `404` on any other port |
| GET | `/api/analytics/dashboard` | session, admin | | `200` (below) | `401`, `403 forbidden` |
| GET | `/api/analytics/revenue` | session, admin | `from`, `to` ISO 8601 UTC, `interval=1h\|1d` (default `1h`); `from` not older than 7 days; optional `currency=<ISO 4217>` | Without `currency`: `200 {"interval": "1h", "currency": "EUR", "points": [{"bucket": "2025-05-22T09:00:00Z", "revenue": {"amount": 3780, "currency": "EUR"}}]}` (`REPORTING_CURRENCY`). With `currency=INR`: the same shape from `metrics:revenue:cur:INR:<hour>`, in INR minor units. Summing different currencies is never done | `400 invalid_range`, `400 range_too_large` (`details.maxFrom`), `400 invalid_currency` (not an enabled currency, so the key set stays bounded) |
| GET | `/api/analytics/orders` | session, admin | `from`, `to`, `interval=1m\|1h` (default `1m`; `1m` within the last 24 h, `1h` within 7 days) | `200 {"interval": "1m", "points": [{"bucket": "...", "orders": 2}]}` | as above |
| GET | `/api/analytics/active-users` | session, admin | `window=1h\|24h` (default `1h`) | `200 {"window": "1h", "activeUsers": 1542, "approximate": true}` | `400 invalid_window` |

Range reads build the bucket list in Python and fetch it with one `MGET` (at most 1440 keys for a day of minutes, 168 for a week of hours). Missing keys are zero.

Dashboard response:

```json
{
  "generatedAt": "2025-05-22T09:15:03Z",
  "ordersLastMinute": 2,
  "ordersPerMinute": [{"bucket": "2025-05-22T08:16:00Z", "orders": 0}],
  "revenueCurrentHour": {"amount": 3780, "currency": "EUR"},
  "revenueCurrentHourByCurrency": [{"amount": 274710, "currency": "INR"}, {"amount": 3500, "currency": "JPY"}],
  "revenueLast24h": [{"bucket": "2025-05-21T10:00:00Z", "revenue": {"amount": 0, "currency": "EUR"}}],
  "activeUsers": {"currentHour": 1, "last24h": 3, "consent": "analytics-only"},
  "cartAbandonmentRate": 0.62,
  "itemsInStock": 48230,
  "latencyMs": {"p50": 5.0, "p95": 25.0, "p99": 50.0, "window": "5m"},
  "errorRate5m": 0.1,
  "kpis24h": {"currency": "EUR", "orders": 150, "revenue": 539058, "averageOrderValue": 3594, "p95OrderValue": 10393, "buyers": 39,
              "byCurrency": [{"currency": "EUR", "orders": 38, "revenue": 199492}, {"currency": "INR", "orders": 59, "revenue": 4134355}, {"currency": "JPY", "orders": 53, "revenue": 523077}]},
  "hotKeys": [{"key": "product:0192d4e6-...", "qps": 297}]
}
```

`cartAbandonmentRate` is `null` when no cart was created in the hour; `cartAbandonmentRate` covers only viewers with a `viewerId` (`personalization`), `activeUsers` only viewers with `analytics` consent. `kpis24h` comes from the two `FT.AGGREGATE` queries above (totals in `REPORTING_CURRENCY`, `byCurrency` in each order currency); the rest from one non-atomic batch. `revenueCurrentHourByCurrency` reads one `GET` per enabled currency (`ref:currencies`) in the same batch and leaves out zeros.

## 5. Flows

### 5.1 From a confirmed order to a dashboard

```mermaid
sequenceDiagram
  autonumber
  participant API as api (checkout)
  participant PG as PostgreSQL
  participant R as relay
  participant V as valkey-state
  participant AN as analytics consumer
  participant D as admin dashboard
  API->>PG: COMMIT confirm with outbox order.confirmed (userId, confirmedAtTs, items)
  R->>V: XADD events:order ... type order.confirmed
  AN->>V: XREADGROUP GROUP analytics an-1 COUNT 100 BLOCK 5000 STREAMS events:order events:interaction
  AN->>V: SET dedupe:analytics:outboxId 1 NX EX 604800
  AN->>PG: SELECT total_amount FROM orders WHERE id
  AN->>V: batch, INCREX orders minute and hour, INCREX revenue hour BYINT total, PFADD buyers
  AN->>V: XACKDEL events:order analytics ACKED IDS 1 entryId
  D->>API: GET /api/analytics/dashboard every 2 s
  API->>V: batch MGET counters, PFCOUNT, HGETALL latency hashes, HOTKEYS GET (metrics client)
  API->>V: FT.AGGREGATE idx:orders last 24 h
  API-->>D: 200 dashboard JSON
```

### 5.2 Prometheus scrape

```mermaid
sequenceDiagram
  autonumber
  participant PR as Prometheus 3.16.0
  participant W as api worker (any Gunicorn worker)
  participant F as PROMETHEUS_MULTIPROC_DIR
  participant V as valkey-state (metrics user)
  PR->>W: GET pod-ip:9100/metrics every 15 s
  W->>F: MultiProcessCollector reads every worker's .db files
  W-->>PR: process metrics summed across workers
  PR->>W: GET api-metrics service :9100/metrics/business every 5 s
  W->>V: one non-atomic batch (GET, MGET, PFCOUNT, HGET, HOTKEYS GET, XINFO GROUPS)
  W-->>PR: business gauges, one series each
```

Multiprocess setup (verified with Gunicorn 27.0.1, `gthread`, 2 workers: 40 requests split 12/28 between the two PIDs were reported as `http_requests_total{...} 40.0` by a single scrape):

```python
# gunicorn.conf.py (excerpt)
import os
import shutil


def on_starting(server):
    # Stale files from a previous run would be summed into the new counters.
    d = os.environ["PROMETHEUS_MULTIPROC_DIR"]
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)


def child_exit(server, worker):
    from prometheus_client import multiprocess
    multiprocess.mark_process_dead(worker.pid)
```

```python
from flask import Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, generate_latest, multiprocess


def metrics():
    registry = CollectorRegistry()
    multiprocess.MultiProcessCollector(registry)
    return Response(generate_latest(registry), mimetype=CONTENT_TYPE_LATEST)


def business_metrics():
    registry = CollectorRegistry()
    registry.register(BusinessCollector(metrics_client()))   # only on this per-request registry
    return Response(generate_latest(registry), mimetype=CONTENT_TYPE_LATEST)
```

`PROMETHEUS_MULTIPROC_DIR` is an `emptyDir` volume (`medium: Memory`) per pod. The `BusinessCollector` is never registered on the default `REGISTRY`: in multiprocess mode the default registry is not what `/metrics` serves, and registering it there would also run its Valkey reads in any other exposer. Process gauges, if any are added, need `multiprocess_mode` (`livesum` or `max`).

The collector (verified: one scrape of 6 business gauges plus `valkey_hot_key_qps` took 5.7 ms):

```python
import time

from glide_sync import Batch
from prometheus_client.core import GaugeMetricFamily


class BusinessCollector:
    """Reads business metrics from Valkey at scrape time with one non-atomic batch."""

    def __init__(self, client, currencies, now=time.time):
        self._c = client
        self._currencies = currencies    # callable: enabled ISO codes from ref:currencies (in-process cache, 60 s)
        self._now = now

    def collect(self):
        now = int(self._now())
        last_min = now // 60 * 60 - 60                      # last complete minute
        h = now // 3600 * 3600
        prev_h = h - 3600                                   # last complete hour
        day_hour = time.strftime("%Y%m%d:%H", time.gmtime(now))
        b = Batch(is_atomic=False)
        b.custom_command(["GET", f"metrics:orders:count:{last_min}"])
        b.custom_command(["GET", f"metrics:revenue:{h}"])
        b.custom_command(["PFCOUNT", f"active_users:{day_hour}"])
        b.custom_command(["PFCOUNT", f"metrics:carts:{prev_h}"])
        b.custom_command(["PFCOUNT", f"metrics:buyers:{prev_h}"])
        b.custom_command(["HGET", "metrics:gauges", "items_in_stock"])
        b.custom_command(["HOTKEYS", "GET"])
        for cur in self._currencies():                      # enabled codes from ref:currencies, cached 60 s
            b.custom_command(["GET", f"metrics:revenue:cur:{cur}:{h}"])
        r = self._c.exec(b, raise_on_error=False)

        def num(x):
            return 0 if x is None or isinstance(x, Exception) else int(x)

        orders, revenue, active, carts, buyers, stock = (num(x) for x in r[:6])
        for name, doc, value in (
            ("shop_orders_last_minute", "Confirmed orders in the last complete minute", orders),
            ("shop_revenue_current_hour_reporting", "Revenue of confirmed orders this hour, minor units of REPORTING_CURRENCY", revenue),
            ("shop_active_users", "Unique signed-in users this hour (HyperLogLog)", active),
            ("shop_cart_abandonment_ratio", "1 - buyers / cart owners, last complete hour",
             0.0 if carts == 0 else min(1.0, max(0.0, 1 - buyers / carts))),
            ("shop_items_in_stock", "Sum of available units (stock reconciler)", stock),
        ):
            g = GaugeMetricFamily(name, doc)
            g.add_metric([], value)
            yield g
        by_cur = GaugeMetricFamily("shop_revenue_current_hour_by_currency",
                                   "Revenue this hour in the order currency, minor units", labels=["currency"])
        for cur, v in zip(self._currencies(), r[7:]):      # enabled currencies only: bounded label values
            if v is not None and not isinstance(v, Exception):
                by_cur.add_metric([cur], int(v))
        yield by_cur
        hk = GaugeMetricFamily("valkey_hot_key_qps", "Estimated QPS of the hottest keys (HOTKEYS GET)", labels=["key"])
        if isinstance(r[6], list):
            for e in r[6]:
                hk.add_metric([e[b"key"].decode()], int(e[b"qps"]))
        yield hk
```

The real collector also yields `shop_orders_last_hour` (`MGET` of 60 minute keys), `shop_average_order_value_reporting`, `shop_active_users_24h` (`PFCOUNT` of 24 keys) and `stream_group_lag` / `stream_group_pending` from `XINFO GROUPS` on each `events:*`, `jobs:*` and `logs:app` stream. `XINFO GROUPS` reports `lag` 0 for entries that were delivered but not acknowledged (verified: `pending 2`, `lag 0`), so backlog alerts add both.

The `hotKeys` label values are key names. They are bounded by `hotkeys-top-k` (20), so label cardinality stays small, and no key in the registry contains an email or phone number (conventions section 5).

### 5.3 Scrape configuration and alert rules

`ops/prometheus/prometheus.yml` (validated: `promtool check config` from `prom/prometheus:v3.16.0` reports `SUCCESS`):

```yaml
global:
  scrape_interval: 15s
rule_files:
  - /etc/prometheus/rules/shop.yml
scrape_configs:
  # Process metrics: every api, realtime and worker pod, on the metrics port only.
  - job_name: shop-pods
    metrics_path: /metrics
    kubernetes_sd_configs:
      - role: pod
        namespaces: {names: [shop]}
    relabel_configs:
      - source_labels: [__meta_kubernetes_pod_container_port_name]
        regex: metrics
        action: keep
      - source_labels: [__meta_kubernetes_pod_label_app_kubernetes_io_component]
        target_label: component
      - source_labels: [__meta_kubernetes_pod_name]
        target_label: pod
  # Business metrics read from Valkey: one target (the Service), so each series exists once.
  - job_name: shop-business
    metrics_path: /metrics/business
    scrape_interval: 5s
    static_configs:
      - targets: ["api-metrics.shop.svc.cluster.local:9100"]
```

`ops/prometheus/rules/shop.yml` (validated with `promtool check rules`: `SUCCESS: 10 rules found`, including feature 09's log rules):

```yaml
groups:
  - name: shop-system
    rules:
      - record: shop:http_request_duration_seconds:p95_5m
        expr: histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))
      - record: shop:http_errors:ratio_5m
        expr: sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m]))
      - alert: ApiHighErrorRate
        expr: shop:http_errors:ratio_5m > 0.02
        for: 5m
        labels: {severity: page}
        annotations: {summary: "More than 2% of API requests fail with 5xx"}
      - alert: ApiSlow
        expr: histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m]))) > 1
        for: 10m
        labels: {severity: ticket}
      - alert: ValkeySlow
        expr: histogram_quantile(0.99, sum by (le, command) (rate(valkey_command_duration_seconds_bucket[5m]))) > 0.01
        for: 10m
        labels: {severity: ticket}
  - name: shop-business
    rules:
      - alert: NoOrdersFor30Minutes
        expr: max_over_time(shop_orders_last_minute[30m]) == 0
        for: 5m
        labels: {severity: ticket}
      - alert: AnalyticsConsumerLagging
        expr: max by (stream) (stream_group_lag{group="analytics"} + stream_group_pending{group="analytics"}) > 10000
        for: 5m
        labels: {severity: ticket}
```

Grafana 13.3.2 dashboards live in `ops/grafana/dashboards/` as JSON, provisioned from a ConfigMap (`ops/grafana/provisioning/dashboards.yml`, folder "Shop"):

| File | Panels (PromQL) |
|------|-----------------|
| `shop-business.json` | Orders per minute `shop_orders_last_minute`; revenue this hour `shop_revenue_current_hour_reporting` and `shop_revenue_current_hour_by_currency` by `currency`; active users `shop_active_users`, `shop_active_users_24h`; cart abandonment `shop_cart_abandonment_ratio`; items in stock `shop_items_in_stock`; AOV `shop_average_order_value_reporting` |
| `shop-system.json` | Request rate `sum by (route) (rate(http_requests_total[5m]))`; p50/p95/p99 `histogram_quantile(q, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))`; error ratio `shop:http_errors:ratio_5m`; Valkey p99 by command; hot keys `topk(10, valkey_hot_key_qps)`; stream backlog `stream_group_lag + stream_group_pending` |

CI validates each JSON file with `python -m json.tool` and checks that every panel query parses with `promtool` (queries extracted into a temporary rules file).

## 6. Consistency, concurrency and failure modes

| Failure | Effect | Handling |
|---------|--------|----------|
| Duplicate `order.confirmed` entry (relay retry, `XAUTOCLAIM`) | | `dedupe:analytics:<outboxId>` |
| Consumer crashes between dedupe and counters | One order missing from the counters | Accepted (approximate); `idx:orders` and PostgreSQL are exact. A nightly test job compares counters with `FT.AGGREGATE` and alerts above 1 % |
| `valkey-state` restart loses the last second (AOF `everysec`) | A few increments lost | Same |
| Analytics consumer lags | Dashboard behind | Alert `AnalyticsConsumerLagging`; buckets use event time, so a catch-up fills the right minutes |
| `MAXLEN ~ 1000000` trims unread `events:*` entries | Lost increments | Alert on backlog long before; replay from `outbox` by id range |
| Valkey slow or down during a scrape | Business gauges missing or zero | 250 ms request timeout; the collector catches errors per command (`raise_on_error=False`); `up{job="shop-business"}` stays 1 so the gap is visible as missing values, and `shop_business_scrape_errors_total` counts them |
| Gunicorn worker restarts | Its counters must not vanish or double | `child_exit` → `mark_process_dead`; `on_starting` wipes stale files |
| Two scrapers hit `/metrics/business` on different pods | | They read the same Valkey keys: same values |
| HLL error | ±0.81 % standard error | Responses mark `approximate: true` |

## 7. Security

- `/metrics` and `/metrics/business` are not public. The api pods bind a second Gunicorn listener on port 9100 inside the pod; the app answers `/metrics*` only on that port and `404` on the public port 8000 (verified with two Gunicorn binds on test ports 8098 and 9198: `/metrics` gave 404 on the app port and 200 on the metrics port, `/api/ping` the reverse). The Ingress and CloudFront route only `/api/*` to port 8000. A `NetworkPolicy` in namespace `shop` allows ingress to port 9100 only from pods labelled `app.kubernetes.io/name=prometheus` in namespace `monitoring`. Prometheus itself has no `NodePort`, `hostPort` or `LoadBalancer` (ADR 0011); Grafana is reached through SSM port forwarding.
- The analytics API is admin only (`users.role = 'admin'`, checked by the 01-auth decorator); other users get `403 forbidden`.
- The `metrics` Valkey user (`app-metrics` role) can read only `metrics:*` and `active_users:*`, run `XINFO GROUPS` on the stream keys and `HOTKEYS GET`; it cannot write or reset anything (verified `NOPERM` for `SET`, `XADD` and `HOTKEYS RESET`).
- Metric labels never contain user IDs, emails or free text: `route` is the Flask URL rule (`/api/products/<id>`), not the raw path, so cardinality is bounded and IDs don't leak. Unmatched paths are labelled `unmatched`.
- `active_users:` HLLs hold user IDs in a form that can't be listed back (HyperLogLog registers), only counted.
- Per-person statistics are fed only with consent (section 3, "Consent"): `active_users:*` with `analytics`, `metrics:carts:*` and `metrics:buyers:*` with `personalization` (non-empty `viewerId`). A request without the consent cookie, or with a malformed one, counts as no consent. Revenue labels carry only the ISO currency code of an enabled currency.

## 8. Observability

This feature is the observability of the others. Its own health: `analytics_events_total{type,result="counted|duplicate|ignored"}`, `shop_business_scrape_duration_seconds`, `shop_business_scrape_errors_total`, and the consumer group's lag and pending count on `events:order` and `events:interaction`.

## 9. Test plan (TDD)

1. Unit: bucket arithmetic (`minute(1747905321) == 1747905300`, `hour(...) == 1747904400`, `active_users:20250522:09`).
2. Unit: `bucket_field` and `quantile` (counts `{5: 50, 10: 30, 25: 15, 50: 4, inf: 1}` give 5 / 25 / 50 ms; empty gives `None`; hypothesis: monotone in `q`).
3. Unit: cart abandonment clamps to 0..1 and is `None` with no carts.
4. Unit: request range validation (`range_too_large` beyond 7 days for `1h`, beyond 24 h for `1m`).
5. Integration (Valkey): `test_order_confirmed_increments_minute_and_hour_buckets`, `test_duplicate_event_counted_once`, `test_revenue_is_summed_per_hour`.
6. Integration: `test_every_metrics_key_has_a_ttl` (after a simulated hour of traffic, `TTL` of every `metrics:*` and `active_users:*` key is > 0).
7. Integration: `test_active_users_counts_distinct_users` and the 24 h union.
8. Integration: `test_order_kpis_from_index` (mixed INR, EUR and JPY sample documents: `SUM` of `@reportingTotal` and the count equal the exact values, `QUANTILE` within 10 %; `num_docs` includes pending documents) and `test_kpis_by_currency_matches_python` (`GROUPBY @currency`).
9. Integration: `test_counters_match_index` (hourly revenue from counters equals the `APPLY ... GROUPBY @hour` result).
10. Integration: `test_hot_keys_exported` (the `metrics` user reads `HOTKEYS GET`; `api` user gets `NOPERM`).
11. Integration: `test_business_collector_exposes_all_metrics` and `test_business_collector_survives_valkey_timeout`.
12. Integration (Gunicorn): `test_multiprocess_metrics_sum_workers` (2 workers, 40 requests, one scrape shows 40) and `test_dead_worker_files_are_marked`.
13. Contract: `test_metrics_only_on_metrics_port` (8000 gives 404, 9100 gives 200) and `test_metrics_exposition_parses` (`prometheus_client.parser.text_string_to_metric_families`).
14. Contract: analytics endpoints, admin only (`403` for a customer); `test_revenue_endpoint_rejects_disabled_currency` (`400 invalid_currency`).
14a. Integration: `test_revenue_reporting_and_per_currency` (INR 179910 / EUR 1782, JPY 3500 / EUR 1998: `metrics:revenue:<hour>` 3780, per-currency keys 179910 and 3500, no EUR key; the reporting key equals the sum of `reportingTotalAmount`), `test_revenue_uses_payload_amounts_without_sql` (the consumer runs no query for amounts), `test_business_collector_currency_label_is_bounded` (an order in a currency that was disabled later is not exported).
14b. Integration (consent): `test_active_users_skips_viewer_without_analytics_consent`, `test_abandonment_ignores_viewer_without_consent` (an `add_to_cart` entry with empty `viewerId` adds nothing to `metrics:carts`; a buyer whose latest `consent_events` row for `personalization` is `granted = false`, or who has none, is not added to `metrics:buyers`; order, revenue and checkout counters still count the order).
15. Integration: `test_dashboard_reflects_order_within_5_s` (confirm an order, poll the dashboard).
16. Nightly: Prometheus 3.16.0 container scrapes a test app with the repo config; `promtool check rules` on `ops/prometheus/rules/*.yml`; Grafana JSON validation.

## 10. Issue breakdown

- [`08-analytics/01-prometheus-multiprocess-system-metrics`](../../issues/08-analytics/01-prometheus-multiprocess-system-metrics.md)
- [`08-analytics/02-analytics-consumer-and-counters`](../../issues/08-analytics/02-analytics-consumer-and-counters.md)
- [`08-analytics/03-business-collector-and-hot-keys`](../../issues/08-analytics/03-business-collector-and-hot-keys.md)
- [`08-analytics/04-orders-index-and-analytics-api`](../../issues/08-analytics/04-orders-index-and-analytics-api.md)
- [`08-analytics/05-prometheus-grafana-config`](../../issues/08-analytics/05-prometheus-grafana-config.md)

## 11. Open questions

- Revenue is converted once at confirm time. Should a refund or cancellation after confirm subtract its reporting amount at the same rate? Out of scope for v1, because confirmed orders cannot be refunded here (feature 10).
- Cart abandonment uses `viewerId` from the cart service's `add_to_cart` interaction entries and `userId` from orders. A guest who adds to cart and buys after signing in counts as one abandoned cart and one buyer. Is this approximation acceptable, or should feature 03 emit a `cart.merged` interaction so the guest ID can be mapped?
