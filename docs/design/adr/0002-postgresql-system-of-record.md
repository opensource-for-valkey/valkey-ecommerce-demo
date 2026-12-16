# ADR 0002: PostgreSQL 18 is the system of record

- Status: accepted
- Date: 2026-11-30

## Context

HACKATHON.md stores users, products and orders as Valkey JSON documents. The user asked for PostgreSQL as the primary database and Valkey for everything else. An order, a payment or a password hash must survive any cache or memory failure, and must be queryable with joins and constraints.

## Decision

- PostgreSQL 18 (18.7) holds every business fact: users, addresses, catalog, inventory, coupons and redemptions, orders, payments, ads and their daily totals, deliveries and their history, rate-limit rules, durable notifications, agent feedback. The reference schema is [`schema.sql`](../schema.sql).
- Primary keys are `uuid DEFAULT uuidv7()` (native in 18, verified). The API exposes `domain:uuidv7` strings (ADR 0013).
- Constraints carry the invariants: `inventory.reserved <= on_hand`, `orders.total_amount = subtotal - discount + shipping`, one capture per order, one coupon redemption per user.
- Run it with CloudNativePG 1.30.2 in k3s (ADR 0011), backed up to S3 by the Barman Cloud plugin 0.16.0.
- Valkey holds read models derived from PostgreSQL (ADR 0006) and state that is short-lived or approximate (sessions, carts, counters, queues).

## Alternatives considered

| Option | Why not |
|--------|---------|
| Valkey JSON as the only store (HACKATHON default) | The user ruled it out. No foreign keys or multi-entity transactions; AOF `everysec` can lose the last second of orders. |
| PostgreSQL 19.0 | Released 2026-11-19, eleven days before this decision. Upgrade after 19.1. |
| Amazon RDS / Aurora | Works, but the user prefers portable building blocks on k3s. The schema has no RDS-specific feature, so moving is a connection-string change. |
| pgvector for embeddings | Not in the `postgres:18` image, and vector search is a Valkey Search 1.3 showcase. Embeddings are stored in PostgreSQL as `bytea` so the index can be rebuilt without recomputing them. |

## Consequences

- Two stores to keep in step. The outbox pattern (ADR 0006) does it without distributed transactions.
- Reads that must reflect the caller's own write go to PostgreSQL; other reads use Valkey and may lag by under a second.
- Status columns are `text` + `CHECK` (easy to extend) rather than PostgreSQL enums.

```mermaid
flowchart LR
  subgraph PG[PostgreSQL: facts]
    U[users]
    C[catalog]
    I[inventory]
    O[orders + payments]
    A[ads]
    D[deliveries]
    OB[outbox]
  end
  subgraph VK[Valkey: derived and ephemeral]
    RM[read models + search index]
    S[sessions, carts]
    Q[streams, queues]
    K[counters, leaderboards]
  end
  OB -->|relay| Q -->|projector| RM
```
