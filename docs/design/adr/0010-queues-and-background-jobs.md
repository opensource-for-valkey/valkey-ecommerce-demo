# ADR 0010: Background work on Valkey Streams, delayed jobs in a sorted set, Kubernetes CronJobs

- Status: accepted
- Date: 2026-11-30

## Context

The backend needs background work: projections, embedding generation, notifications, log forwarding, checkout expiry, nightly roll-ups. The user asked for Valkey for queues.

## Decision

- **Queues** are Valkey Streams `jobs:<queue>` with consumer group `workers`: at-least-once delivery, `XAUTOCLAIM` after 60 s idle, up to 5 attempts with exponential backoff, then `jobs:<queue>:dead`.
- **Delayed and retried jobs** sit in the sorted set `jobs:delayed` (score = run-at in ms). A mover moves due entries to their stream with one Lua script, so two movers can't enqueue a job twice.
- **Periodic tasks** are Kubernetes CronJobs running `python -m shop.cron <task>` with `concurrencyPolicy: Forbid`: `checkout-sweep`, `stock-reconcile`, `ads-rollup`, `delivery-archive`, `outbox-prune`, `ratelimit-sync`, `assets-orphans`, `fx-sync`, `ref-sync`, `pii-purge` (schedules in 00-platform section 3), plus a `lock:job:<name>` leader lock for tasks that also run in loops.
- **Event fan-out** from PostgreSQL uses the outbox streams (ADR 0006); queues are for work items.
- A small in-house library (`shop/platform/queue.py`, about 300 lines) rather than a framework.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Celery or RQ | Both use redis-py with Redis lists or their own protocol, a second Valkey client next to GLIDE, and hide the Streams features this demo shows. |
| Valkey lists (`LPUSH`/`BRPOP`) | No consumer groups, no pending-entry list, a crashed worker loses the job. |
| Amazon SQS | AWS-only; user prefers portable components. |
| PostgreSQL `SKIP LOCKED` queue | Valid, and the outbox relay already uses it; but the user wants Valkey for queues. |

## Consequences

- Handlers must be idempotent.
- Queue depth and lag are Prometheus metrics (`stream_group_lag`), with alerts.

```mermaid
flowchart LR
  P[producer] -->|XADD| Q[jobs:queue stream]
  Q -->|XREADGROUP workers| W[worker]
  W -->|ok: XACKDEL| DONE((done))
  W -->|error, attempt < 5| D[jobs:delayed ZSET]
  D -->|mover Lua at run-at| Q
  W -->|attempt = 5| DLQ[jobs:queue:dead]
  CRON[CronJob] -->|enqueue or run| Q
```
