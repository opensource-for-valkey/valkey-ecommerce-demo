---
title: "[RateLimit] rate_limit_rules seed (nine rules with algorithm) and CronJob sync to the ratelimit:rules Path Hash"
labels: [backend, feature:rate-limiting, tdd, valkey, database]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/03-valkey-clients"]
estimate: 3
start: 2027-01-13
due: 2027-01-15
---
## Context

Feature doc `docs/design/features/12-rate-limiting.md` section 3. `rate_limit_rules` has a text key and is not an outbox aggregate, so a sync job (every minute and at deploy) writes `ratelimit:rules`. The table, including the `algorithm` column, comes from the base migration (`00-platform/02-postgres-migrations`, `schema.sql`); this issue adds only the seed. Paths are stored with one trailing `/` because `PHPREFIXES` matches bytes, not segments (verified: `/api/cartography` matched `/api/cart`).

## Tests to write first (red)

- [ ] Integration (PG) `test_seed_rules`: the nine rows of the doc's seed table, with their `algorithm` (`sliding` for `/api/checkout/start` and `/api/auth/login`, `token_bucket` for `/api/agent`, `fixed` for the rest); running the seed twice leaves nine rows and restores an edited row; `/health` rejected by the CHECK.
- [ ] Integration (PG) `test_algorithm_column_check` rejects `'leaky'`.
- [ ] Integration `test_sync_adds_updates_and_removes_rules` (`PHSET`, `PHPATHSCAN`, `PHDEL`).
- [ ] Integration `test_sync_refuses_empty_rule_set` (exit 1, hash untouched).
- [ ] Integration `test_synced_paths_end_with_one_slash`.
- [ ] Integration (PG + Valkey) `test_sync_refuses_window_over_900_seconds`: a row with `window_seconds` 901 is skipped (`ratelimit.sync.window_too_long`), the other rows are synced, the exit code is non-zero. Anonymous counters are keyed by a raw IP and must expire within 15 minutes (ADR 0016).
- [ ] Integration (PG) `test_login_rule_is_30_per_15_minutes`: the seed row for `/api/auth/login` is `(30, 30, 900, 'sliding')`: shoppers share IP addresses (CGNAT, offices), and the per-email limit of 5 per 15 minutes stays in feature 01.

## Implementation (green)

- [ ] Alembic data migration with the seed `INSERT ... ON CONFLICT (path_prefix) DO UPDATE SET ... algorithm = EXCLUDED.algorithm` from the feature doc (no DDL: the column is in the base migration).
- [ ] `shop/cron/ratelimit_sync.py`; CronJob manifest entry `ratelimit-sync` (1 min); run once in the deploy job.
- [ ] Gauge `ratelimit_rules_loaded`.
- [ ] Sync job skips rows with `window_seconds` above 900.

## Acceptance criteria

- [ ] A rule edited in PostgreSQL is in Valkey within 60 s.

## Out of scope

Admin endpoints for rules.
