---
title: "[Global] TaxProvider with table provider, and shipping fee by destination country"
labels: [backend, feature:global, tdd]
milestone: "M1 Platform and auth"
depends_on: ["17-global-commerce/01-reference-data-and-config", "17-global-commerce/02-money-and-fx"]
estimate: 2
start: 2027-01-14
due: 2027-01-15
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.5, ADR 0016 sections 4 and 5. `TaxProvider.quote(country, region, base, currency)` returns `(rate_bps, inclusive, name, amount)`; `shipping_fee()` reads `ref:shipping` and converts to the order currency. [10-checkout](../../design/features/10-checkout.md) section 4 calls both.

## Tests to write first (red)

- [ ] `test_orders_pass_the_schema_check` (parametrized, PostgreSQL 18): India with coupon `179910` base gives tax `27444`; India shipping `94800` gives `14461`; Germany `12999` gives `2075`; Japan `3500` gives `318`; US California (test row, `7.25 %` exclusive) `5099` gives `370` and total `5469`; Kuwait (test row, 3 decimals, 5 % exclusive) `13500` gives `675` and total `14175`. Each row is inserted into `orders` and passes the `total_amount` `CHECK`.
- [ ] `test_check_rejects_exclusive_order_that_forgot_the_tax`: `total_amount = 5099` with exclusive tax `370` is refused with `CheckViolation`.
- [ ] `test_region_fallback_and_unsupported`: `(DE, BY)` falls back to the country row; `(US, CA)` finds its row; `(US, NY)` with no `''` row, disabled `CA` and unknown `ZZ` raise `CountryNotSupported` (mapped to `422 country_not_supported`).
- [ ] `test_shipping_fee_boundaries_and_conversion`: India `99899` pays `4900`, `99900` pays `0`; UK address with a USD order pays `519` and is free from `5208`; Japan free from `5000`; a row with no `free_from` is never free; a country without a row raises.
- [ ] `test_tax_provider_is_swappable`: a stub provider implementing the Protocol replaces the table provider with no change in the caller.

## Implementation (green)

- [ ] `platform/tax.py`: `TaxQuote`, `TaxProvider` (Protocol), `TableTaxProvider(ref:tax, ref:countries)`, `shipping_fee(country, net, order_currency, ref:shipping, rates, exponents)`, `CountryNotSupported` mapped in `errors.py`.
- [ ] Use `money.tax_inclusive` and `money.tax_exclusive` only: no second copy of the formulas.
- [ ] Demo rows in `reference-data.sql` stay illustrative; add a README note that an operator verifies rates before enabling a country.

## Acceptance criteria

- [ ] Every example above matches the table in 10-checkout section 4 to the minor unit.
- [ ] No tax or shipping constant remains in `src/` or in `frontend/src/helper/shop.js` (the frontend part is 17/09).
- [ ] `US` stays disabled in the seed data.

## Out of scope

US sales tax, EU One-Stop-Shop, reverse charge and digital-goods VAT (backlog), carrier rates and cross-border shipping, the checkout flow itself (feature 10).
