---
title: "[Global] Money in minor units, currency conversion and the fx-sync job"
labels: [backend, feature:global, tdd, valkey]
milestone: "M1 Platform and auth"
depends_on: ["17-global-commerce/01-reference-data-and-config", "00-platform/02-postgres-migrations", "00-platform/03-valkey-clients"]
estimate: 4
start: 2027-01-04
due: 2027-01-07
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) sections 5.1 and 5.2, ADR 0016 sections 1, 3 and 10. `shop/money.py` is pure integer arithmetic; `fx-sync` fills `fx_rates` and `fx:rates` from the ECB reference feed (`https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml`, EUR pivot, about 30 currencies, no AED or SAR).

## Tests to write first (red)

- [ ] `test_inr_899_to_jpy_and_usd` (`89900` INR is `1560` JPY and `967` USD with the 2026-12-02 rates), `test_round_trip_is_lossy` (INR 899.00 to EUR and back is INR 899.46), `test_kwd_has_three_decimals`, `test_half_up_not_bankers`, `test_unknown_currency`.
- [ ] Hypothesis: non-negative `int` for every currency pair, `convert(x, a, a) == x`, monotonic in the amount, tax never above the base, inclusive tax within 0.5 minor units of the exact value, tax monotonic in the base, discount at most subtotal and cap.
- [ ] `test_tax_examples`: inclusive `89900` at 1800 bps is `13714` and equals `(total * 18 + 59) // 118`; `order_total` matches the `orders` `CHECK`.
- [ ] `test_price_for_viewer_converts_and_honours_overrides` (override wins, `compareAt` converted separately, `None` when absent) and `test_bid_micro_eur_ranks_across_currencies` (USD 0.50 is `460575`, INR 50.00 is `495300`).
- [ ] `test_parse_real_feed` with a saved copy of the ECB file (29 currencies plus EUR, date `2026-12-02`, no AED), `test_parse_rejects_bad_feeds` (not XML, no dated Cube, zero rate, non-numeric rate, lower-case code, XML entity declaration), `test_fetch_rejects_old_feed` (6 days refused, 4 days accepted).
- [ ] `test_sync_writes_pg_and_valkey_and_keeps_aed_without_rate` (real PostgreSQL and Valkey): 10 rows in `fx_rates`, hash `fx:rates` with `__asof` and `__synced`, no `fx:rates:new` left, `AED` and `KWD` absent, a second run changes nothing.
- [ ] `test_staleness_rule`: a sync 71 hours old keeps currencies offered, 73 hours removes all but the catalog currency, no hash offers only the catalog currency. `test_config_hides_stale_currencies` (contract on `GET /api/config`).
- [ ] `test_fx_sync_failure_keeps_old_rates`: a provider that raises leaves `fx_rates` and `fx:rates` unchanged and increments `fx_sync_runs_total{result="error"}`.

## Implementation (green)

- [ ] `shop/money.py` (code in section 5.1 of the feature document), `platform/fx.py` (`FxProvider`, `EcbProvider`, `sync_fx`, `load_rates`, `offered_currencies`), `cron/fx_sync.py` with `httpx` 0.29.0 (HTTPS only, 10 s timeout, 1 MB cap), `defusedxml` 0.7.1.
- [ ] CronJob `fx-sync` (daily at 17:30 UTC, after the ECB publishes at about 15:00 UTC; the schedule table in 00-platform has `fx-sync`). Staleness measured from `__synced` (section 5.2).
- [ ] Wire `Reference.offered()` to `offered_currencies` so `GET /api/config` hides currencies without a fresh rate.
- [ ] Gauge `fx_rates_age_seconds` and Prometheus rules at 48 h (warn) and 72 h (page).
- [ ] Settings `FX_PROVIDER` (`ecb`), `FX_MAX_AGE_HOURS` (72). Registry: `fx:rates` gets `__synced` and the build key `fx:rates:new` (conventions section 6).

## Acceptance criteria

- [ ] Every function of `money.py` takes and returns integers (type-checked with `mypy --strict`); no float appears in the module.
- [ ] `fx-sync` is atomic from a reader's view and idempotent.
- [ ] A weekend or the ECB closing days do not remove currencies (the rule is measured from the sync time).
- [ ] No amount is converted back from a converted amount anywhere in `src/`.

## Out of scope

Other FX providers (the interface is the seam; AED and SAR stay disabled until one exists), intraday rates, charm pricing, per-vendor price lists, currency formatting (the client's job).
