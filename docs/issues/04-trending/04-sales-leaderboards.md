---
title: "[Trending] Monthly sales leaderboards: products by units, vendors by revenue"
labels: [backend, feature:trending, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["04-trending/02-trending-consumer-buckets", "10-checkout/03-payment-and-confirm", "17-global-commerce/02-money-and-fx"]
estimate: 4
start: 2027-05-31
due: 2027-06-03
---
## Context

`04-trending.md` sections 3 and 4. `lb:product_sales:<YYYYMM>` (member `product:<uuid>`, score units) and `lb:vendor_sales:<YYYYMM>` (member `vendor:<uuid>`, score = the line's revenue in `REPORTING_CURRENCY` minor units, from the order's `reportingTotalAmount / totalAmount`, see `line_revenue_reporting` in the design) and `lb:vendor_sales:<YYYYMM>:<CUR>` (score `quantity * unitPriceAmount` in the order currency, exact), all in the same `zincr_once` call as the purchase buckets. Month = UTC month of `confirmedAt`. Expire 400 days after the first second of the month. Leaderboards count confirmed sales; later cancellations are not subtracted.

## Tests to write first (red)

- [ ] Unit: `lb_expire_at(2026, 11)` equals `2026-11-01T00:00:00Z + 400 days`.
- [ ] `test_order_at_month_boundary_lands_in_its_utc_month` (`2026-10-31T23:59:59Z` in `202610`).
- [ ] Unit: `line_revenue_reporting(1, 89900, 144700, 1346) == 836`; `total == 0` returns `0`; rounds half up (`line_revenue_reporting(1, 1, 2, 1) == 1`).
- [ ] `test_leaderboard_counts_units_and_revenue`: an order with 2 x 2000 and 1 x 1000 from two vendors, in one currency with `reportingTotalAmount == totalAmount`.
- [ ] `test_vendor_revenue_uses_reporting_amount`: an INR order (total `144700`, reporting EUR `1346`) and a JPY order (total `150000`, reporting EUR `93000`) give vendor A `93836` and vendor B `10454` EUR cents; raw `unitPriceAmount` is never added across currencies.
- [ ] `test_per_currency_boards_are_exact`: `lb:vendor_sales:202611:INR` has `{A: 89900, B: 49900}`, `:JPY` has `{A: 150000}`, `:EUR` has `{B: 9990}`.
- [ ] `test_duplicate_event_does_not_double_count_leaderboards`.
- [ ] `test_products_board_hides_archived_but_not_out_of_stock`.
- [ ] `test_vendor_board_access`: admin sees all rows; a vendor sees only its own row (`ZREVRANK ... WITHSCORE`); a customer gets `403 forbidden`; anonymous `401`.
- [ ] `test_invalid_month`: `202613`, 13 months back, and non-numeric give `400 invalid_month`.
- [ ] `test_vendor_board_currency_param`: `?currency=JPY` returns the exact per-currency board; `?currency=XXX` gives `400 invalid_currency`; amounts are `{amount, currency}` pairs.
- [ ] Contract: `GET /api/leaderboards/products` and `/api/leaderboards/vendors` responses.

## Implementation (green)

- [ ] Extend `purchase_script_args` with the three `lb:` keys (9 per line, 7 for a top-level category).
- [ ] `features/leaderboards/api.py`, `service.py`; responses cached 60 s in `cache:v1:leaderboards:<sha256(query)>`.

## Acceptance criteria

- [ ] After 200 random confirmed orders in 4 currencies the boards equal the SQL in `04-trending.md` section 6.

## Out of scope

- Rebuild command (issue 05).
- Changing `REPORTING_CURRENCY` for past months (needs historical rates; change it at a month boundary).
- Revenue after discount, shipping or tax (the board is a ranking of gross item revenue).
