# ADR 0009: `valkey-large-object` evaluated, not adopted in v1

- Status: accepted (not adopted)
- Date: 2026-11-30

## Context

`valkey-large-object` 0.1 (released 2026-11-17, BSD-3-Clause, [valkey-io/valkey-large-object](https://github.com/valkey-io/valkey-large-object)) is a module that stores large binary values in a DRAM pool or, in Tiered mode, in files on local NVMe, with TCP (`BLOB.TCP_SET`, `BLOB.TCP_GET`) or RDMA (`BLOB.RDMA_*`) transfer. The question is whether product images or other assets should live in it.

## Findings

| Property | Value (from the module README and docs) | Effect here |
|----------|------------------------------------------|-------------|
| Persistence | None, in both modes. Tiered mode deletes `largeobj.disk-dir` at start-up and shutdown | Can't be a system of record for assets |
| API stability | 0.x; commands, replies and configuration may change before 1.0 | Not for a starter other teams copy |
| Transactions and scripts | Data commands are blocking and can't run in `MULTI`, Lua or functions | Fine for blobs, but GLIDE's shared client must not run blocking commands (ADR 0005) |
| Build and runtime | Needs libfabric 2.0+ to build; Tiered mode supports XFS only, with `O_DIRECT` | Not in `valkey-bundle`; a custom image and an XFS volume |
| Eviction | With `allkeys-lru`, a full pool evicts objects instead of failing | Cache semantics only |
| Intended use | Model data and cache blocks for ML inference, RDMA (EFA) transfers | Possible later for an embedding-model or KV cache, not for images |

## Decision

Do not use `valkey-large-object` in v1. Assets go to the S3 store (ADR 0003). Revisit when it reaches 1.0 and if the agentic search (Challenge 14) runs a self-hosted model whose weights or KV cache need fast shared storage.

## Consequences

- No custom Valkey image; both instances stay on the official bundle.
- `docs/design/valkey-modules-review.md` keeps the evaluation notes.

```mermaid
flowchart TD
  Q{Asset or blob to store}
  Q -->|must survive restart| S3[S3 / RustFS]
  Q -->|ML weights or KV blocks, rebuildable, RDMA hardware| LOB[valkey-large-object, post-1.0]
  Q -->|small hot metadata| VK[valkey-state JSON]
```
