# ADR 0001: Python 3.14 + Flask modular monolith, several process types from one image

- Status: accepted
- Date: 2026-11-30

## Context

The hackathon has 14 challenge areas. Teams need one backend they can run on a laptop, test quickly and deploy without a platform team. The user asked for Python and Flask. Some work is request/response (REST), some is long-lived (server-sent events), some is background (stream consumers, sweeps).

## Decision

- One Python package, `shop`, in `backend/`. Each challenge is a module under `shop/features/<name>/` with its own Flask blueprint, service, repository and key definitions. Modules call each other through service functions, never through another module's tables or keys.
- Python 3.14 (`python:3.14-slim`). GLIDE 2.6.0 ships CPython wheels up to 3.14 and no musl wheels, so the image is Debian slim, not Alpine.
- Flask 3.1.3 served by Gunicorn 27.0.1 with the `gthread` worker class.
- One container image, several process types selected by command: `api`, `realtime` (SSE), `relay`, `projector`, `jobs`, and CronJobs (see [00-platform](../features/00-platform.md)).

## Alternatives considered

| Option | Why not |
|--------|---------|
| Microservice per challenge | 14 deployables, 14 pipelines and network calls between them; too much for a hackathon starter. Module boundaries keep the option open. |
| FastAPI / async | The user chose Flask. GLIDE also has an async client, but the sync client is thread-safe and simpler to test. |
| Gunicorn `gevent` | Monkey-patching does not make GLIDE (Rust core over FFI) cooperative, so one slow call blocks the whole worker. |
| Gunicorn `sync` | One request per process; SSE would need one process per open stream. |
| Alpine image | No musl wheels for `valkey-glide-sync`. |

## Consequences

- Each `gthread` thread holds one request; SSE streams hold a thread for their lifetime, so they run in the separate `realtime` deployment with more threads.
- Python's GIL limits CPU-bound work per process; embedding generation runs in the `jobs` process, not in request threads.
- The `features/` boundary must be enforced: an import-linter contract in CI forbids `features.a` importing `features.b.repo` or `features.b.keys`.

```mermaid
flowchart TB
  IMG[valkey-shop-backend image] --> API[api: gunicorn gthread 2x8]
  IMG --> RT[realtime: gunicorn gthread 1x64]
  IMG --> RELAY[relay]
  IMG --> PROJ[projector]
  IMG --> JOBS[jobs]
  IMG --> CRON[CronJobs]
  subgraph shop package
    F1[features/auth]
    F2[features/catalog]
    F3[features/cart]
    FN[features/...]
    PLAT[platform: outbox, queue, notify, cache]
    CL[clients: valkey, pg, s3, falkor, llm]
  end
  API --> F1 & F2 & F3 & FN
  F1 & F2 & F3 & FN --> PLAT --> CL
```
