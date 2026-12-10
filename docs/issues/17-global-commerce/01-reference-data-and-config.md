---
title: "[Global] Reference data in Valkey: ref-sync, offered currencies, GET /api/config"
labels: [backend, feature:global, tdd, valkey]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton", "00-platform/02-postgres-migrations", "00-platform/03-valkey-clients"]
estimate: 3
start: 2026-12-28
due: 2026-12-30
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) sections 3, 4 and 5.3, ADR 0016. Currencies, countries, tax rates and shipping rates are data: this issue loads `reference-data.sql` in dev and CI, copies the four tables to Valkey with the `ref-sync` CronJob (every 5 minutes) and serves them to the storefront through `GET /api/config`. The freshness filter for currencies comes with 17/02; here `offered` is the enabled currencies.

## Tests to write first (red)

- [ ] `test_build_ref_docs_shapes`: from the demo data, `ref:currencies` has `JPY.exponent = 0`, `ref:tax` is keyed `country -> region -> {name, rateBps, inclusive}`, `ref:shipping.IN = {currency: INR, fee: 4900, freeFrom: 99900}`, `ref:countries.US.enabled` is false.
- [ ] `test_ref_sync_writes_four_keys_atomically` (Valkey integration): after the run all four keys exist; a reader running `MGET` in a loop during repeated syncs never sees a mix of old and new documents for one key (each is one `SET`).
- [ ] `test_reference_cache_holds_for_60_seconds` (injected clock): a changed document is read again only after 60 s; a missing key is read as `{}`.
- [ ] `test_config_contract`: `GET /api/config` returns `catalogCurrency`, `defaultCurrency`, `defaultLocale`, `locales`, `currencies` (code, exponent, name), enabled `countries` only (no `US`) with `postalCodeRegex`, `fxAsOf`, `consentPolicyVersion`; `Cache-Control: public, max-age=60`; `If-None-Match` gives `304`.
- [ ] `test_config_without_ref_data_falls_back_to_catalog_currency`: empty Valkey gives the catalog currency only, and `/readyz` reports `ref_data` failing.
- [ ] `test_reference_data_applies_to_postgres`: `schema.sql` then `reference-data.sql` load into an empty `postgres:18` container (also run by `scripts/docs/check-design.sh`).

## Implementation (green)

- [ ] `platform/reference.py`: `build_ref_docs(pg)`, `ref_sync(pg, valkey)` (one atomic GLIDE batch of four `SET`), `Reference` (in-process cache, 60 s), `build_config`, blueprint `config`.
- [ ] `cron/ref_sync.py`; CronJob `ref-sync` (every 5 minutes) and one run in the deploy job; Alembic data migration or `flask seed reference` that applies `reference-data.sql` for dev and CI only (production data is managed by operators).
- [ ] Settings: `CATALOG_CURRENCY`, `DEFAULT_CURRENCY`, `DEFAULT_LOCALE`, `ENABLED_LOCALES`, `CONSENT_POLICY_VERSION` in `settings.py` and `.env.example` (placeholders).
- [ ] Rate-limit rule for `/api/config/` (feature 12). Metrics `ref_sync_runs_total{result}`, `config_requests_total{status}`.

## Acceptance criteria

- [ ] `GET /api/config` answers in under 5 ms p99 from process memory with a warm cache.
- [ ] A tax or shipping edit in PostgreSQL reaches `/api/config` and the tax provider within 6 minutes.
- [ ] No endpoint reads the reference tables directly except `ref-sync`.

## Out of scope

The freshness filter for currencies (17/02), tax and shipping calculation (17/04), an admin UI for reference data (edit with SQL migrations or `psql`), localised country and currency names (the client uses `Intl.DisplayNames`).
