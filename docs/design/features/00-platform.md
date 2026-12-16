# 00. Platform

> HACKATHON.md: "General Guidelines". Every other feature depends on this one.

## 1. Goal and scope

The platform is the code every feature reuses: the Flask application skeleton, settings, Valkey/PostgreSQL/S3/FalkorDB clients, the error format, IDs, migrations, the catalog seed, the outbox relay and projector, a job queue on Valkey Streams, delayed jobs, notifications, cache-aside helpers, health checks and the local development stack.

Out of scope: feature endpoints (01 to 14), Kubernetes manifests (see [ci-cd.md](../ci-cd.md)).

## 2. Requirements traceability

| Requirement | Where it is met | Test |
|-------------|-----------------|------|
| Connect to Valkey at a configurable URL (`VALKEY_URL`) | `settings.py`: `VALKEY_STATE_URL`, `VALKEY_CACHE_URL` (two instances, ADR 0004). `VALKEY_URL` is accepted as an alias for `VALKEY_STATE_URL` | `test_settings_accepts_valkey_url_alias` |
| ACL roles per service | `ops/valkey/acl.valkey` loaded at start-up | `test_api_user_cannot_flushall` |
| Key naming: entity ID is the key | `ids.py`, read models keyed by API ID | `test_product_read_model_key_is_api_id` |
| Error format `{"error","message","details"}` | `errors.py` | contract tests on every blueprint |
| PostgreSQL is the system of record | `schema.sql`, outbox (ADR 0002, 0006) | `test_product_update_reaches_valkey_read_model` |
| Valkey for cache, sessions, leaderboards, notifications, queues | Key registry in `conventions.md` section 6 | per feature |

## 3. Components

```mermaid
flowchart LR
  subgraph Browser
    SPA[React storefront]
  end
  CF[CloudFront]
  SPA --> CF
  CF -->|/*| S3W[(S3 site bucket)]
  CF -->|/api/*| API
  CF -->|/api/stream/* and /api/delivery/*/track| RT
  subgraph k3s["k3s on EC2 Graviton"]
    API[api: Flask + Gunicorn gthread]
    RT[realtime: SSE]
    RELAY[outbox relay]
    PROJ[projector]
    JOBS[jobs worker]
    CRON[CronJobs]
    PG[(PostgreSQL 18)]
    VS[(valkey-state)]
    VC[(valkey-cache)]
    FK[(FalkorDB)]
    OS[(OpenSearch)]
    PROM[Prometheus]
  end
  S3A[(S3 assets bucket)]
  API --> PG
  API --> VS
  API --> VC
  API --> FK
  API --> S3A
  RT --> VS
  RELAY --> PG
  RELAY --> VS
  PROJ --> VS
  PROJ --> PG
  PROJ --> FK
  JOBS --> VS
  JOBS --> PG
  JOBS --> OS
  CRON --> PG
  CRON --> VS
  PROM --> API
```

All process types run from one container image, `ghcr.io/<owner>/valkey-shop-backend`, with a different command:

| Process | Command | Replicas (v1) | Notes |
|---------|---------|---------------|-------|
| `api` | `gunicorn -c gunicorn.conf.py 'shop.app:create_app()'` | 2 | `worker_class = "gthread"`, `workers = 2`, `threads = 8`, `timeout = 30`. Second bind `0.0.0.0:9100` inside the pod serves `/metrics` only, reached through the ClusterIP Service `api-metrics` and a NetworkPolicy that admits only Prometheus (feature 08) |
| `realtime` | same app, `SHOP_ROUTES=realtime` | 1 | Server-sent events. `threads = 64`; each open stream holds a thread |
| `relay` | `python -m shop.workers.relay` | 1 | Single active instance through `lock:job:relay` |
| `projector` | `python -m shop.workers.projector` | 2 | Group `projector` on the outbox streams (`events:<aggregate>` except `events:interaction`), plus the `trending`, `recs` and `graph` groups; one thread and one dedicated blocking client per group. No `projector` group on `events:interaction`, because `XACKDEL ... ACKED` would keep every entry until that group acknowledged it |
| `jobs` | `python -m shop.workers.jobs` | 2 | Groups `workers` (`jobs:*`), `analytics`, `notify`, `log-forwarder`, `alerting` (see the table below); one dedicated blocking client per group |
| CronJobs | `python -m shop.cron <task>` | | `checkout-sweep` (1 min), `ratelimit-sync` (1 min), `stock-reconcile` (5 min), `delivery-archive` (5 min), `ads-rollup` (daily), `outbox-prune` (daily), `fx-sync` (daily, alerts when rates are older than 72 h), `ref-sync` (5 min), `pii-purge` (daily), `assets-orphans` (nightly: deletes `media/` objects older than 24 h with no `product_images`, `ads` or `vendors` row) |
| Pre-deploy Job | `flask streams init` then `flask search init` | once per deploy | Runs as the Valkey `ops` user before any other process starts: creates every consumer group below with `XGROUP CREATE <stream> <group> 0 MKSTREAM` (ignores `BUSYGROUP`) and the search indexes. Processes never create groups, so no event is published before its groups exist. Test fixtures call the same commands after `FLUSHALL` |

Routing: Traefik sends `/api/stream/*` and the path regex `^/api/delivery/[^/]+/track$` (HACKATHON's SSE path, feature 11) to the `realtime` Service, and everything else under `/api/` to `api`. CloudFront has matching behaviours `/api/stream/*` and `/api/delivery/*/track` ([ci-cd.md](../ci-cd.md)).

Consumer groups (authoritative; a group exists only on the streams it reads, because `XACKDEL ... ACKED` keeps an entry until every group on that stream has acknowledged it):

| Stream | Group | Process | Dedupe key | Feature |
|--------|-------|---------|------------|---------|
| `events:<aggregate>` (all outbox streams it projects) | `projector` | projector | none (version guard) | 00 |
| `events:order` | `trending`, `recs`, `graph` | projector | `dedupe:trending:` / `dedupe:recs:`; graph uses `MERGE` | 04, 13 |
| `events:order` | `delivery` | projector | state checks in PostgreSQL | 11 |
| `events:inventory` | `stock` | projector | `dedupe:stock:<outboxId>` | 10 |
| `events:order` | `analytics` | jobs | `dedupe:analytics:<outboxId>` | 08 |
| `events:order`, `events:delivery` | `notify` | jobs | `dedupe:notify:<outboxId>` | 00 |
| `events:user` | `privacy` | jobs | `dedupe:privacy:<outboxId>` | 17 (handles `user.deleted`) |
| `events:interaction` | `trending`, `recs` | projector | none (stream entry IDs) | 04, 13 |
| `events:interaction` | `analytics` | jobs | none | 08 |
| `logs:app` | `log-forwarder`, `alerting` | jobs | none | 09 |
| `jobs:<queue>` | `workers` | jobs | handler-specific | 00 |

There is no `embed` group: embedding work is the job queue `jobs:embed`, handled by `workers`.

Gunicorn `gthread` is used because GLIDE's sync client is thread-safe and shared within a process; `gevent` monkey-patching does not make GLIDE calls cooperative. Blocking commands (`XREADGROUP ... BLOCK`, `BLPOP`) never run on the shared client: they hold its multiplexed connection, and a `GET` from another thread waited 1.84 s behind a `BLOCK 2000` in our test. Workers open a second, dedicated client for blocking reads, with `request_timeout` above the `BLOCK` time. The GLIDE client is created in a Gunicorn `post_fork` hook or lazily on first use, never at import time and never with `--preload` (ADR 0005).

## 4. Data model

### PostgreSQL

The full reference schema is [`schema.sql`](../schema.sql). The platform owns `outbox`, `notifications`, `rate_limit_rules` and the `touch_row()` trigger.

```sql
CREATE TABLE outbox (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  aggregate      text NOT NULL CHECK (aggregate IN (...)),
  aggregate_id   uuid NOT NULL,
  event_type     text NOT NULL,          -- 'product.updated', 'order.confirmed', ...
  version        bigint NOT NULL,        -- row version after the change
  payload        jsonb NOT NULL DEFAULT '{}',
  traceparent    text,                   -- W3C trace context, carried as its own stream field
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz
);
CREATE INDEX outbox_unpublished_idx ON outbox (id) WHERE published_at IS NULL;
```

Published outbox rows are kept 7 days (CronJob `outbox-prune`) so a lagging stream consumer can be replayed from PostgreSQL.

### Valkey

| Key | Commands |
|-----|----------|
| `events:<aggregate>` | `XADD events:product MAXLEN ~ 1000000 * outboxId <uuid> type product.updated aggregateId <uuid> version 7 traceparent <w3c> payload <json>` |
| | `XGROUP CREATE events:product projector 0 MKSTREAM` (only in the pre-deploy Job `flask streams init`; ignore `BUSYGROUP`). ID `0`, not `$`: a group created after an entry still receives it |
| | `XREADGROUP GROUP projector <consumer> COUNT 100 BLOCK 5000 STREAMS events:product events:order ... > > ...` |
| | `XACKDEL events:product projector ACKED IDS 1 <entryId>`: the entry is deleted once every group has acknowledged it |
| | `XAUTOCLAIM events:product projector <consumer> 60000 0-0 COUNT 100` to take over entries idle for 60 s |
| `jobs:<queue>` | `XADD jobs:email MAXLEN ~ 100000 * jobId <uuid> type <t> attempt 1 traceparent <w3c> payload <json>`; same group/claim/ack pattern with group `workers` |
| `jobs:<queue>:dead` | A job whose `attempt` field reaches 5 is copied here, then acknowledged (retries go through `jobs:delayed` with `attempt + 1`) |
| `jobs:delayed` | `ZADD jobs:delayed <runAtMs> <json>`, where `<json>` is `{"queue", "type", "payload", "attempt"}` (retries and scheduled jobs such as the 60 s second `forget_viewer`); the scheduler loop moves due entries with a Lua script (`ZRANGEBYSCORE ... LIMIT 0 100`, `XADD`, `ZREM`) |
| `lock:job:<name>` | `SET lock:job:relay <podName> NX PX 10000`, renewed every 3 s with `SET ... IFEQ <podName> PX 10000`, released with `DELEX lock:job:relay IFEQ <podName>` |
| `dedupe:<group>:<outboxId>` | `SET dedupe:analytics:<id> 1 NX EX 604800` before a non-idempotent effect (counter increments) |
| `notifications:<userId>` | `XADD notifications:<userId> MAXLEN ~ 200 * kind order.confirmed payload <json>`, `EXPIRE notifications:<userId> 7776000`, then `PUBLISH notify:<userId> <entryId>` |
| `notifications_read:<userId>` | `SET notifications_read:<userId> <entryId> EX 7776000`; unread = `XRANGE notifications:<userId> (<lastRead> + COUNT 100` |

Read models are written by the projector with this script (`platform/scripts/project_json.lua`, verified):

```lua
-- KEYS[1] = read-model key, ARGV[1] = row version, ARGV[2] = JSON document (contains "version")
local cur = server.call('JSON.GET', KEYS[1], '$.version')
if cur then
  local arr = cjson.decode(cur)
  if arr[1] ~= nil and tonumber(arr[1]) >= tonumber(ARGV[1]) then
    return 0
  end
end
server.call('JSON.SET', KEYS[1], '$', ARGV[2])
return 1
```

A stale or duplicate event returns `0` and changes nothing, so the projector can process events in any order and more than once.

## 5. Flows

### Write path: PostgreSQL first, Valkey eventually

```mermaid
sequenceDiagram
  autonumber
  participant API as api
  participant PG as PostgreSQL
  participant R as relay
  participant V as valkey-state
  participant P as projector
  API->>PG: BEGIN, then UPDATE products ... RETURNING version
  API->>PG: INSERT INTO outbox (aggregate, aggregate_id, event_type, version)
  API->>PG: COMMIT (trigger: pg_notify('outbox'))
  R-->>PG: LISTEN outbox (wakes up, or polls every 1 s)
  R->>PG: SELECT ... WHERE published_at IS NULL ORDER BY id LIMIT 500 FOR UPDATE SKIP LOCKED
  R->>V: XADD events:product MAXLEN ~ 1000000 * outboxId ... version 8
  R->>PG: UPDATE outbox SET published_at = now() WHERE id = ANY(...), then COMMIT
  P->>V: XREADGROUP GROUP projector p-1 ... STREAMS events:product >
  P->>PG: SELECT product row + joins (current state)
  P->>V: EVALSHA project_json KEYS product:<uuid> ARGV 8 {...}
  P->>V: XACKDEL events:product projector ACKED IDS 1 <entryId>
```

The projector loads the **current** row rather than trusting the event payload, then the version guard drops anything older than what Valkey already holds. If `XADD` succeeds and the relay's `COMMIT` fails, the row is published again; consumers see a duplicate and handle it (version guard, or `dedupe:` key).

Read-your-writes: an API call that changed a row and then returns it reads from PostgreSQL, not from the read model. Lists and search may lag by the relay + projector delay (target p99 under 1 s).

### Job queue

```mermaid
stateDiagram-v2
  [*] --> Queued: XADD jobs:q
  Queued --> Pending: XREADGROUP (delivery 1)
  Pending --> Done: handler ok, XACKDEL
  Pending --> Pending: consumer died, XAUTOCLAIM after 60 s
  Pending --> Retry: handler error, attempt < 5
  Retry --> Queued: ZADD jobs:delayed (backoff 2^attempt s), XACKDEL
  Pending --> Dead: attempt = 5, XADD jobs:q:dead, XACKDEL
  Done --> [*]
```

Handlers must be idempotent: a job can run twice when a consumer dies after the effect and before the acknowledgement.

### Notifications

```mermaid
sequenceDiagram
  participant J as jobs worker
  participant V as valkey-state
  participant RT as realtime (SSE)
  participant B as Browser
  B->>RT: GET /api/stream/notifications (cookie)
  RT->>V: SUBSCRIBE notify:<userId> (GLIDE subscribe on the realtime client)
  RT->>V: XRANGE notifications:<userId> (<lastEventId> + (replay)
  J->>V: XADD notifications:<userId> MAXLEN ~ 200 * ...
  J->>V: PUBLISH notify:<userId> <entryId>
  V-->>RT: message <entryId>
  RT->>V: XRANGE notifications:<userId> <entryId> <entryId>
  RT-->>B: id: <entryId>, event: notification, data: {...}
```

### Notification consumer

Consumer group `notify` (jobs process) turns business events into notifications:

| Event (stream) | `kind` | Text |
|----------------|--------|------|
| `order.confirmed` (`events:order`) | `order.confirmed` | "Order confirmed" with order ID and total |
| `order.cancelled` (`events:order`) | `order.cancelled` | Reason: `expired`, `user`, `payment_failed` |
| `order.payment_refunded` (`events:order`) | `order.refunded` | Amount |
| `delivery.status_changed` (`events:delivery`) | `delivery.<status>` | Tracking code and status. Payload `{"trackingId", "orderId", "userId", "status"}` with bare UUIDs; `userId` is the recipient |

For each event: `SET dedupe:notify:<outboxId> 1 NX EX 604800` (skip on nil), then one PostgreSQL transaction inserts the `notifications` row, then `notify()` appends to `notifications:<userId>` and publishes. If the process dies between the insert and `notify()`, redelivery finds the dedupe key and skips the Valkey part; the durable row is still listed by `GET /api/notifications`, which reads PostgreSQL for anything older than the stream holds. Nothing else (projector, checkout, delivery) sends notifications. Other order events (`order.created`, `order.shipped`, `order.delivered`) are acknowledged and ignored by `notify`.

API: `GET /api/notifications?limit=1..50` (session) → `200 {"items": [{"id", "kind", "payload", "createdAt"}], "unread": n, "lastReadId": "<entryId>"|null}`, newest first, with PostgreSQL rows for entries older than the stream holds; `POST /api/notifications/read {"lastId": "<entryId>"}` (session + CSRF) → `204`. The storefront bell is [feature 20](20-storefront-screens.md).

Pub/Sub only says "something new"; the stream holds the data. A browser that reconnects sends `Last-Event-ID` and the realtime service replays the gap from the stream, so a missed Pub/Sub message loses nothing.

## 6. Consistency, concurrency and failure modes

| Failure | Effect | Handling |
|---------|--------|----------|
| `valkey-state` down | Sessions, carts, checkout, rate limiting unavailable | Readiness probe fails; API returns `503 dependency_unavailable`. Rate limiter fails **open** for reads and **closed** for `/api/auth/login` and `/api/checkout/*` |
| `valkey-cache` down | Slower responses | Cache calls time out after 100 ms and count as misses |
| PostgreSQL down | Writes fail; catalog reads keep working from read models | Readiness splits into `/healthz/read` and `/healthz/write`; CloudFront keeps serving the SPA |
| Relay down | Read models go stale | Outbox rows accumulate; alert when the oldest unpublished row is older than 60 s |
| A consumer group lags | `MAXLEN` may trim entries it hasn't read (Valkey 9.2 has no `ACKED` trim mode on `XADD`) | Alert on `XINFO GROUPS` `lag > 100000`; replay from `outbox` by `id` range |
| Valkey loses the last second of writes (AOF `everysec`) | Recent cart edits or counters lost | Accepted RPO for state that is not the system of record. Read models are rebuilt with `flask projections rebuild` |
| Two relays run at once | Duplicate stream entries | Leader lock `lock:job:relay`; duplicates are harmless anyway |

Rebuild: `flask projections rebuild <aggregate>` scans PostgreSQL in `id` order and calls `project_json` for every row; it is safe while traffic runs because of the version guard.

## 7. Security

- Valkey ACL file (`ops/valkey/acl.valkey`), `default` user off:

  ```
  user default off
  user ops on >${VALKEY_OPS_PASSWORD} ~* &* +@all
  ```

  The pre-deploy Job creates the roles as the `ops` user. These are the only role definitions; feature documents list the keys they need but don't define roles:

  ```
  ACL SETROLE app-api       ~* &notify:* &delivery:location:* +@all -@dangerous -@admin -ft.dropindex -ft.create -ft._debug -ft.internal_update
  ACL SETROLE app-realtime  ~* &notify:* &delivery:location:* +@all -@dangerous -@admin -ft.dropindex -ft.create -ft._debug -ft.internal_update
  ACL SETROLE app-worker    ~* &notify:* &delivery:location:* +@all -@dangerous -@admin -ft.dropindex -ft.create -ft._debug -ft.internal_update
  ACL SETROLE app-projector ~* &notify:* &delivery:location:* +@all -@dangerous -@admin -ft.dropindex -ft.create -ft._debug -ft.internal_update
  ACL SETROLE app-metrics   ~metrics:* ~active_users:* %R~events:* %R~jobs:* %R~logs:app +@read -@dangerous -ft.dropindex -ft.create -ft._debug -ft.internal_update +info +hotkeys|get
  ```

  Rules apply left to right, so explicit grants such as `+info +hotkeys|get` come after `-@dangerous` (verified: in the other order `HOTKEYS GET` and `INFO` are refused). The `metrics` user can run `HOTKEYS GET`, `INFO`, reads on `metrics:*` and read-only `XINFO GROUPS` on the streams (`%R~` patterns, for lag metrics), and gets `NOPERM` for `SET`, `HOTKEYS RESET` and `CONFIG GET`. Each process user gets `role=app-<name>`. `FT.CREATE` and `FT.DROPINDEX` are in `@write @search` only, so they are excluded by name. Valkey Search checks `FT.CREATE` prefixes only against key patterns on the user itself, so index creation runs as `ops` (conventions section 7).
- PostgreSQL roles: `shop_migrator` (DDL), `shop_app` (DML on `shop.*`, no DDL), `shop_readonly` (analytics). The app never connects as a superuser.
- S3: the `shop-api` and `shop-jobs` Kubernetes service accounts assume the IAM role `valkey-shop-app` through web identity (k3s service-account token issuer registered as an IAM OIDC provider, [ci-cd.md](../ci-cd.md) section 3). That role can `GetObject`/`PutObject`/`DeleteObject` on `media/*` of the assets bucket only. Pods can't reach the instance role: IMDS hop limit is 1. Locally, a RustFS access key from `.env`. Uploads use presigned `PUT` URLs with `Content-Type` and `Content-Length` conditions.
- Every request gets a `traceId` (`X-Trace-Id`, Challenge 9) and runs through the rate limiter (Challenge 12).

## 8. Observability

- Metrics: `outbox_unpublished_rows`, `outbox_oldest_unpublished_seconds`, `stream_group_lag{stream,group}`, `job_runs_total{queue,result}`, `job_dead_total{queue}`, `projection_writes_total{aggregate,result="applied|stale"}`.
- Logs: JSON lines with `traceId`, `level`, `service`, `event`, written to stdout and to `logs:app` (Challenge 9).

## 9. Test plan (TDD)

Write the tests in this order. Integration tests use the containers from `conventions.md` section 11.

1. Unit: `ids.parse_id` accepts `product:<uuidv7>`, rejects wrong domain, non-UUID, UUIDv4. Hypothesis round-trip `to_api_id(parse_id(x)) == x`.
2. Unit: `money.percentage_discount(1999, 10, max=150) == 150`; `money.tax_included(1180) == 180`; property: `0 <= discount <= subtotal`.
3. Unit: `errors.py` renders `{"error","message","details"}` for `NotFound`, `ValidationError`, `RateLimited`.
4. Integration (Valkey): each `clients/valkey.py` wrapper (`increx`, `hsetex`, `hgetex`, `delex`, `set_ifeq`, `phset`, `phprefixes`, `xackdel`, `hotkeys_get`, `json_merge`) returns typed values, against `valkey-bundle:9.2-alpine`.
5. Integration: the GLIDE client is created after fork: a test app factory with two Gunicorn workers serves requests from both without sharing a connection (`CLIENT LIST` shows a separate `lib-name=GlidePySync` connection per worker).
6. Integration (PG): `alembic upgrade head` on an empty `postgres:18` matches `schema.sql` (`pg_dump --schema-only` diff, ignoring ordering).
7. Integration: `touch_row` bumps `version` on update.
8. Integration: an `UPDATE products` + outbox insert in one transaction results, after relay + projector run, in `JSON.GET product:<uuid> $.version` equal to the row version.
9. Integration: replaying an older event leaves the read model unchanged (`project_json` returns 0).
10. Integration: kill a projector between `XREADGROUP` and `XACKDEL`; a second consumer claims the entry with `XAUTOCLAIM` and the read model is still correct.
11. Integration: two consumer groups on `events:order`; the entry disappears only after both `XACKDEL` (replies 2 then 1).
12. Integration: a job that fails 5 times lands in `jobs:<q>:dead`; a job that fails once succeeds on retry after its backoff.
13. Integration: relay leader lock: two relays started, one publishes; killing it lets the other take over within 10 s.
14. Integration: `flask streams init` creates every group in the table of section 3 with ID `0`; an entry published before a consumer starts is still delivered to every group (`test_groups_exist_before_first_publish`); running it twice is a no-op.
15. Integration: the `notify` consumer writes one `notifications` row and one stream entry per `order.confirmed`, and none for a redelivered event.
16. Integration: notification published while the SSE client is disconnected is replayed on reconnect with `Last-Event-ID`.
17. Integration: `api` ACL user gets `NOPERM` for `FLUSHALL`, `CONFIG SET`, `FT.CREATE`, `FT.DROPINDEX`, `HOTKEYS GET`; `metrics` can run `HOTKEYS GET`, `INFO` and `XINFO GROUPS` but gets `NOPERM` for `SET`, `XADD` and `HOTKEYS RESET`; `ops` can run all of them.
18. Integration: catalog seed loads 408 products, 48 categories, 6 vendors and one brand row per distinct product brand from `frontend/public/data/catalog/*.json` into PostgreSQL, idempotently (second run changes 0 rows), preserving the existing IDs.
19. Contract: `GET /healthz/live`, `/healthz/read`, `/healthz/write` report each dependency.

## 10. Issue breakdown

See [`docs/issues/00-platform/`](../../issues/00-platform/).

## 11. Open questions

- None blocking. Multi-node k3s and Valkey replicas are future work (ADR 0011).
