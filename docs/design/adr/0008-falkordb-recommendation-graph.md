# ADR 0008: FalkorDB as a separate graph service for recommendations

- Status: accepted
- Date: 2026-11-30

## Context

Challenge 13 builds "bought together" from sorted sets (`copurchase:<productId>`). That covers one hop. Questions such as "customers who bought what you bought also bought" or "products popular with people like you" are two or three hops and are awkward as sorted-set unions. FalkorDB is a graph database (Cypher, sparse-matrix engine) that runs as a Valkey module.

## Decision

- Run `falkordb/falkordb:6.2.1-valkey` as its own service (verified: Valkey 9.2.0, arm64, module `graph` version `60201`, Cypher co-purchase query returns expected rows).
- Graph `recs`: `(:User {id})-[:BOUGHT {orderId, at, qty}]->(:Product {id, categoryId})-[:IN]->(:Category {id})`, one `BOUGHT` edge per user, product and order. Fed from `order.confirmed` events by consumer group `graph` with `MERGE ... {orderId: $oid}` (a redelivered event creates nothing), rebuildable from `order_items`.
- Sorted sets stay the fast path for one-hop "bought together"; FalkorDB answers the multi-hop queries in [13-recommendations](../features/13-recommendations.md).
- Never load the FalkorDB module into `valkey-state` or `valkey-cache`.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Sorted sets only | Multi-hop queries need many unions per request. |
| Neo4j | JVM service with its own protocol and client; FalkorDB uses the Valkey protocol already in the stack. |
| PostgreSQL recursive CTEs | Works for small data; slower and harder to read for the traversal queries. |

## Consequences

- License: FalkorDB is SSPL-1.0 or AGPL-3.0. Using the unmodified server as a separate network service is fine for this demo; modifying it or offering it as a service to third parties brings the license obligations. The rest of the stack stays BSD/Apache.
- Volumes created by Redis-based FalkorDB images need the steps in FalkorDB's [Moving a data volume from Redis to Valkey](https://github.com/FalkorDB/FalkorDB/blob/main/docs/valkey-migration.md) before the Valkey-based image loads them. This project starts with an empty volume, so it is not affected.
- One more stateful service to back up (its RDB file) or rebuild from PostgreSQL.

```mermaid
flowchart LR
  EV[events:order order.confirmed] -->|group graph| G[graph consumer]
  G -->|MERGE User, Product, BOUGHT| FK[(FalkorDB recs)]
  EV -->|group recs| Z[copurchase ZINCRBY]
  API[GET /api/recommendations/*] --> Z
  API -->|2-hop Cypher| FK
```
