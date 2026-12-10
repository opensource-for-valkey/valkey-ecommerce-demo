---
title: "[Platform] Valkey GLIDE clients for valkey-state and valkey-cache, typed 9.2 command wrappers, ACL users"
labels: [backend, feature:platform, valkey, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton"]
estimate: 5
start: 2026-12-17
due: 2026-12-23
---
## Context

ADR 0004 (two instances) and ADR 0005 (GLIDE). One `valkey-glide-sync` 2.6.0 client per process and instance, created after fork; a dedicated client for blocking reads; no `MULTI` on the shared client (conventions section 9).

## Tests to write first (red)

- [ ] `tests/integration/test_valkey_wrappers.py` against `valkey/valkey-bundle:9.2-alpine`:
  - [ ] `increx(key, by=1, ex=900, enx=True, ubound=5)` returns `(value, applied)`; the sixth call returns `(5, False)`.
  - [ ] `increx(key, by=-2, lbound=0)` on value 1 returns `(1, False)`.
  - [ ] `hsetex` / `hgetex(fields=[...], ex=...)`: only listed fields get the new TTL (`HTTL`).
  - [ ] `set_ifeq`, `delex_ifeq` return booleans.
  - [ ] `phset`, `phprefixes(count=1, with_values=True)`, `phpathscan`, `phpathcount`.
  - [ ] `xackdel(stream, group, ids, mode="ACKED")` returns `[2]` then `[1]` with two groups.
  - [ ] `json_merge(key, "$", {"a": None})` removes field `a`.
- [ ] `test_cache_failure_is_a_miss`: with `valkey-cache` stopped, `cache.get_or_set` calls the loader and returns its value within 150 ms.
- [ ] `test_blocking_reads_use_dedicated_client`: a `GET` on the shared client completes in under 50 ms while a worker blocks in `XREADGROUP BLOCK 2000`.
- [ ] `test_clients_created_after_fork`: two Gunicorn workers produce two `lib-name=GlidePySync` connections (`CLIENT LIST`).
- [ ] `test_acl`: user `api` gets `NOPERM` for `FLUSHALL`, `CONFIG SET`, `HOTKEYS GET`, `FT.CREATE` and `FT.DROPINDEX`; `ops` can run them. (`FT.CREATE`/`FT.DROPINDEX` are only `@write @search`, so the roles exclude them by name.)

## Implementation (green)

- [ ] `clients/valkey.py`: `state()`, `cache()`, `blocking_state()`; `request_timeout` 250 ms / 100 ms; typed wrappers over `custom_command`; byte decoding.
- [ ] `platform/cache.py`: `get_or_set(key, ttl, loader)` with a short `SET NX PX` rebuild lock against stampedes.
- [ ] `ops/valkey/valkey-state.conf` (`appendonly yes`, `appendfsync everysec`, `maxmemory-policy noeviction`, `hotkeys-top-k 20`, and after the `loadmodule` lines `search.emulate-release 1.3.0`, `search.cursor-max-idle-ms 300000`, `search.enable-partial-results no`), `ops/valkey/valkey-cache.conf` (`appendonly no`, `save ""`, `maxmemory-policy allkeys-lru`).
- [ ] `ops/valkey/acl.valkey` and a start-up step that creates roles `app-api`, `app-realtime`, `app-worker`, `app-projector`, `app-metrics`, each with `-@dangerous -@admin -ft.dropindex -ft.create -ft._debug -ft.internal_update`.
- [ ] `/healthz/read` and `/healthz/write` include both Valkey instances.

## Acceptance criteria

- [ ] Every wrapper has an integration test; no business code calls `custom_command` directly.
- [ ] No Valkey password in code or logs; `.env.example` lists the variables with placeholders.

## Out of scope

Feature-specific keys and scripts (each feature issue).
