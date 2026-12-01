# ADR 0005: Valkey GLIDE sync client (`valkey-glide-sync` 2.6.0)

- Status: accepted
- Date: 2026-11-30

## Context

The backend needs a Python client that speaks Valkey 9.2, works with Valkey Search and JSON, and runs under Gunicorn threads.

## Decision

- Use `valkey-glide-sync` 2.6.0 (import `glide_sync`), the official Valkey client with a Rust core. It ships `glide_sync.sync_commands.ft` (including `hybrid`) and JSON helpers, OpenTelemetry hooks, and wheels for manylinux x86_64/aarch64 and macOS, CPython 3.9 to 3.14.
- One shared client per process and per Valkey instance, created after Gunicorn forks. The client is thread-safe (16 threads x 500 `INCR` gave exactly 8000, verified).
- Rules, all verified on 2026-11-30 (conventions section 9):
  1. No blocking command on the shared client: `XREADGROUP ... BLOCK 2000` on one thread delayed a `GET` on another by 1.84 s. Blocking readers get their own client.
  2. No `MULTI` through `custom_command` on the shared client: commands from other threads would join the transaction. Use single atomic commands (`INCREX`, `SET IFEQ`, `DELEX`), `Batch(is_atomic=True)` without conditions, or Lua through `Script` + `invoke_script`.
  3. Valkey 9.2 commands without a GLIDE method (`INCREX`, `DELEX`, `PH*`, `HOTKEYS`, `XACKDEL`, `JSON.MERGE`, `HSETEX`/`HGETEX`) go through typed wrappers over `custom_command`, each with an integration test.
  4. Pub/Sub uses a client configured with `pubsub_subscriptions` and a callback, with `subscribe`/`unsubscribe` at runtime. `publish(message, channel)` takes the message first.

## Alternatives considered

| Option | Why not |
|--------|---------|
| `valkey-py` (redis-py fork) | Works and supports `MULTI` on pooled connections, but it trails GLIDE on Valkey-specific features and has no built-in OpenTelemetry. Kept as a fallback for a feature that needs a conditional `EXEC` on a dedicated connection. |
| GLIDE async client + async framework | Conflicts with the Flask choice (ADR 0001). |
| GLIDE `ClientPool` per request | Adds acquire/release on every request; not needed while rules 1 and 2 hold. |

## Consequences

- HACKATHON.md's `MULTI ... EXEC IFEQ` examples are implemented as Lua scripts or PostgreSQL conditional updates in this backend; each feature document says which.
- GLIDE returns `bytes`; wrappers decode at the boundary.

```mermaid
flowchart TB
  subgraph Gunicorn worker process
    T1[thread 1] --> SC
    T2[thread 2] --> SC
    T8[thread 8] --> SC
    SC[shared GlideClient: state]
    CC[shared GlideClient: cache]
    T1 --> CC
  end
  subgraph Worker process
    W[consumer loop] --> BC[dedicated client: XREADGROUP BLOCK]
    W --> WC[shared client: XACKDEL, JSON.SET, EVALSHA]
  end
  SC --> VS[(valkey-state)]
  BC --> VS
  WC --> VS
  CC --> VC[(valkey-cache)]
```
