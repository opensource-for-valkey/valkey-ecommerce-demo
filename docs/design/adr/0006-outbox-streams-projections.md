# ADR 0006: Transactional outbox, Valkey Streams and version-guarded projections

- Status: accepted
- Date: 2026-11-30

## Context

PostgreSQL is the system of record (ADR 0002), but the storefront reads products, categories and search results from Valkey JSON documents and Valkey Search. Writing to both stores from the request handler (dual write) loses updates when the second write fails, and can apply updates out of order.

## Decision

1. A write transaction inserts a row into `shop.outbox` with the aggregate, its ID, the event type and the row `version` (bumped by the `touch_row` trigger).
2. The **relay** (single active instance through a leader lock) reads unpublished rows in `id` order with `FOR UPDATE SKIP LOCKED`, appends them to `events:<aggregate>` streams, and marks them published. It wakes on `LISTEN outbox` and polls every second as a fallback.
3. **Consumer groups** read the outbox streams: `projector` (read models), `trending`, `recs`, `graph`, `delivery`, `stock` (projector process) and `analytics`, `notify` (jobs process). The API-written `events:interaction` stream has `trending`, `recs` and `analytics`. Each group is created only on the streams it reads, by the pre-deploy Job `flask streams init` (`XGROUP CREATE <stream> <group> 0 MKSTREAM`), before any process can publish, so no event predates its groups. Each acknowledges with `XACKDEL ... ACKED`, so an entry is deleted only after every group is done with it (verified: replies 2 then 1 with two groups).
4. The projector loads the **current** row from PostgreSQL and writes the document with `project_json.lua`, which applies it only if its `version` is newer than the stored one (verified). Delivery is at-least-once and may be out of order; the guard makes both harmless.
5. Consumers with non-idempotent effects (counters, leaderboards) record `dedupe:<group>:<outboxId>` with `SET NX EX 604800` before applying.
6. Catalog rows are never hard-deleted (`status = 'archived'`), so there is no delete-then-stale-upsert race; the search index `FILTER` drops archived products.
7. Each outbox row and job entry carries the originating request's W3C `traceparent` as a **separate stream field** (not inside `payload`, whose contracts are exact), so consumers continue the trace (feature 09).
8. Published outbox rows are kept 7 days so a lagging consumer can be replayed, because `XADD ... MAXLEN` in 9.2 has no mode that spares unacknowledged entries.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Dual write in the handler | Partial failure leaves the stores different with no record of it. |
| Logical replication / Debezium | Needs Kafka or a replication slot consumer; heavier than the hackathon needs. Possible later: the projector API does not change. |
| `LISTEN/NOTIFY` only | Notifications are lost while no listener is connected. |
| Event payload as the source of truth for projections | Out-of-order events would need full event sourcing. Reading the current row is simpler. |

## Consequences

- Read models lag writes by the relay + projector delay (target p99 under 1 s). Responses that must show the caller's own write read PostgreSQL.
- Every read model is rebuildable: `flask projections rebuild <aggregate>`.

```mermaid
sequenceDiagram
  participant H as handler
  participant PG as PostgreSQL
  participant R as relay
  participant S as events:<aggregate>
  participant P as projector
  participant V as read model
  H->>PG: UPDATE row (version n+1) + INSERT outbox, one transaction
  R->>PG: SELECT unpublished FOR UPDATE SKIP LOCKED
  R->>S: XADD outboxId, version n+1
  R->>PG: mark published
  P->>S: XREADGROUP projector
  P->>PG: SELECT current row (version n+1 or later)
  P->>V: project_json(version) applies only if newer
  P->>S: XACKDEL ACKED
```
