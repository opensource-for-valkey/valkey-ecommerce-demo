---
title: "[Trending] Monthly sales leaderboards: products by units, vendors by revenue"
labels: [backend, feature:trending, valkey, tdd]
milestone: "M5 Insights and AI"
depends_on: ["04-trending/02-trending-consumer-buckets", "10-checkout/03-payment-and-confirm"]
---
## Context

`04-trending.md` sections 3 and 4. `lb:product_sales:<YYYYMM>` (member `product:<uuid>`, score units) and `lb:vendor_sales:<YYYYMM>` (member `vendor:<uuid>`, score `quantity * unitPriceAmount` in rupees), both in the same `zincr_once` call as the purchase buckets. Month = UTC month of `confirmedAt`. Expire 400 days after the first second of the month. Leaderboards count confirmed sales; later cancellations are not subtracted.

## Tests to write first (red)

- [ ] Unit: `lb_expire_at(2026, 11)` equals `2026-11-01T00:00:00Z + 400 days`.
- [ ] `test_order_at_month_boundary_lands_in_its_utc_month` (`2026-10-31T23:59:59Z` in `202610`).
- [ ] `test_leaderboard_counts_units_and_revenue`: an order with 2 x 2000 and 1 x 1000 from two vendors.
- [ ] `test_duplicate_event_does_not_double_count_leaderboards`.
- [ ] `test_products_board_hides_archived_but_not_out_of_stock`.
- [ ] `test_vendor_board_access`: admin sees all rows; a vendor sees only its own row (`ZREVRANK ... WITHSCORE`); a customer gets `403 forbidden`; anonymous `401`.
- [ ] `test_invalid_month`: `202613`, 13 months back, and non-numeric give `400 invalid_month`.
- [ ] Contract: `GET /api/leaderboards/products` and `/api/leaderboards/vendors` responses.

## Implementation (green)

- [ ] Extend `purchase_script_args` with the two `lb:` keys.
- [ ] `features/leaderboards/api.py`, `service.py`; responses cached 60 s in `cache:v1:leaderboards:<sha256(query)>`.

## Acceptance criteria

- [ ] After 200 random confirmed orders the boards equal the SQL in `04-trending.md` section 6.

## Out of scope

- Rebuild command (issue 05).
