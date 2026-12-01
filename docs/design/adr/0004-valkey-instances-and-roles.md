# ADR 0004: Two Valkey instances: `valkey-state` and `valkey-cache`

- Status: accepted
- Date: 2026-11-30

## Context

Valkey holds two kinds of data with opposite needs. State (sessions, carts, stock gates, queues, streams, read models and the search index) must not be evicted and should survive a restart. Cache entries (HTTP responses, embeddings, agent results) can be evicted at any time. A single `maxmemory-policy` can't serve both: `allkeys-lru` would evict carts and queue entries, and `noeviction` would make the cache fail writes when full. The `valkey-bundle` defaults are `appendonly no` and `maxmemory-policy noeviction` (verified).

## Decision

| Instance | Image | Persistence | `maxmemory-policy` | Holds |
|----------|-------|-------------|--------------------|-------|
| `valkey-state` | `valkey/valkey-bundle:9.2-alpine` (pinned by digest) | `appendonly yes`, `appendfsync everysec`, RDB preamble | `noeviction` | read models, `idx:products`, `idx:orders`, sessions, carts, counters, streams, queues, Path Hashes, geo sets, Bloom filters |
| `valkey-cache` | same image | `appendonly no`, `save ""` | `allkeys-lru` | `cache:v1:*`, `emb:*`, `agent_cache:*`, `semcache:*` + `idx:semcache`, `recs:feed:*` |

- Standalone (no cluster, no replica) in v1, on a persistent volume for `valkey-state`. Keys are still named so that the multi-key operations of each feature could get a hash tag later (conventions section 6).
- `hotkeys-top-k 20` in both configs (20 keeps the Prometheus label count small, feature 08); forkless snapshots stay off until the bundle ships Valkey 9.2.1 (conventions section 1).
- ACL users per process type, `default` off (conventions section 8).
- FalkorDB is a third, separate instance (ADR 0008).

## Alternatives considered

| Option | Why not |
|--------|---------|
| One instance, `volatile-lru` | Only keys with a TTL are evicted, so a cache entry without TTL (a bug) fills memory, and state with TTLs (sessions, carts) becomes evictable. |
| One instance, two databases | Eviction policy and persistence are per server, not per database. |
| Valkey cluster from day one | Single EC2 node; cluster adds slot rules to every multi-key command. |
| ElastiCache / MemoryDB | User preference for self-run, portable services. |

## Consequences

- Two connection settings (`VALKEY_STATE_URL`, `VALKEY_CACHE_URL`) and two clients per process.
- `valkey-state` memory must be sized for all read models plus the index: the 408-product catalog is small, and the sizing rule is in [ci-cd.md](../ci-cd.md).
- RPO for state that only lives in Valkey (carts, counters): about 1 second.

```mermaid
flowchart LR
  APP[api / workers]
  subgraph state[valkey-state: AOF everysec, noeviction]
    RM[read models + idx:products]
    SE[sessions, carts]
    ST[streams, queues]
    CT[counters, leaderboards, geo, Path Hash, Bloom]
  end
  subgraph cache[valkey-cache: allkeys-lru, no persistence]
    HC[HTTP response cache]
    EM[query embeddings]
    AG[agent + semantic cache]
  end
  APP -->|250 ms timeout, errors surface| state
  APP -->|100 ms timeout, errors = miss| cache
```
