---
title: "[Platform] Job queue on Valkey Streams with retries, delayed jobs and dead letters"
labels: [backend, feature:platform, valkey, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/03-valkey-clients"]
estimate: 2
start: 2027-01-11
due: 2027-01-12
---
## Context

ADR 0010. `jobs:<queue>` streams, consumer group `workers`, `jobs:delayed` sorted set for backoff and scheduled work, `jobs:<queue>:dead` for poison jobs.

## Tests to write first (red)

- [ ] `test_enqueue_and_run`: `enqueue("email", {...})` runs the registered handler once and the entry is gone after `XACKDEL`.
- [ ] `test_retry_with_backoff`: a handler failing once runs again after about 2 s (`attempt=2`).
- [ ] `test_dead_letter_after_five_attempts`.
- [ ] `test_delayed_job_runs_at_time`: `enqueue_at(t+1s)` does not run before `t+1s` and runs within 1.5 s.
- [ ] `test_delayed_mover_is_atomic`: two movers never enqueue the same delayed job twice (Lua script).
- [ ] `test_worker_crash_job_is_claimed` with `XAUTOCLAIM`.

## Implementation (green)

- [ ] `platform/queue.py` (`enqueue`, `enqueue_at`, `@handler("queue")`), `workers/jobs.py`, `platform/scripts/move_delayed.lua`.
- [ ] Metrics `job_runs_total`, `job_dead_total`, `stream_group_lag`.

## Acceptance criteria

- [ ] Handlers are documented as at-least-once; the docstring of `@handler` says so.

## Out of scope

Specific job handlers (owned by the features that enqueue them).
