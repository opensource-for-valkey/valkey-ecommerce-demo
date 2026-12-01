# ADR 0014: Test-driven development with real containers

- Status: accepted
- Date: 2026-11-30

## Context

Most bugs in this design would be wrong assumptions about Valkey 9.2 commands (for example `HGETEX` re-timing only the listed fields), races (overselling) or ordering (stale projections). Mocks would hide exactly those.

## Decision

- Every issue lists its tests first; the pull request shows them failing, then passing (conventions section 11).
- Test pyramid: unit (pure functions, Hypothesis properties), integration (testcontainers 4.15.0 with `valkey/valkey-bundle:9.2-alpine`, `postgres:18`, `rustfs/rustfs:1.0.7`, `falkordb/falkordb:6.2.1-valkey`), contract (Flask test client against Pydantic models of the HACKATHON contracts), concurrency (threads racing on real containers), frontend (Jest), smoke (after deploy).
- Mocks only at third-party boundaries: payment provider, LLM, OpenSearch (the forwarder also has a nightly test against the real image).
- CI runs on native ARM64 runners, the same architecture as production.
- Coverage gate 85% lines on `src/shop`.

## Alternatives considered

| Option | Why not |
|--------|---------|
| fakeredis-style fakes | No Valkey 9.2 commands, no Search, no JSON; would pass tests that fail in production. |
| Shared long-lived test database | Order-dependent tests; parallel CI jobs collide. |

## Consequences

- The integration suite needs Docker; it runs in about 5 minutes on CI. Developers run `uv run pytest -m "not integration"` for the fast loop.

```mermaid
flowchart TB
  R[Write failing test] --> G[Make it pass]
  G --> F[Refactor]
  F --> R
  subgraph Pyramid
    U[unit: many, ms]
    I[integration: real containers]
    C[contract: API shapes]
    S[smoke: deployed]
  end
```
