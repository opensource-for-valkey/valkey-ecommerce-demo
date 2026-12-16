---
title: "[Wishlist] Price-drop alerts on product.updated: target in the shopper's currency, fired only by a seller's price cut"
labels: [backend, feature:wishlist-alerts, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["23-wishlist-alerts/03-back-in-stock-consumer", "02-catalog/04-product-writes"]
estimate: 3
start: 2027-08-24
due: 2027-08-26
---
## Context

[Feature 23](../../design/features/23-wishlist-alerts.md) section 5.3. On `product.updated` the `alerts` group loads the product and its overrides from PostgreSQL, quotes it with `viewer_price` (feature 02) in each alert's currency and runs `price_alert_decision`. Exchange-rate moves never fire an alert.

## Tests to write first (red)

- [ ] Unit `test_price_alert_decision`: base cut below target fires; base cut above target doesn't; FX-only change doesn't; override compared with `refOverride`; a new override below `seenAmount` fires; no fresh rate (source `base`) skips and keeps the reference; a rise moves the reference up. Hypothesis: never fires when `base_amount >= refBase` and no override changed.
- [ ] Integration `test_price_cut_below_target_fires`: `alert.price_drop` notification with the old and new price in the target currency.
- [ ] Integration `test_fx_move_alone_never_fires`: new `fx:rates` and a description edit, nothing fires.
- [ ] Integration `test_override_price_is_compared_in_its_currency` (USD override on an INR product, USD target).
- [ ] Integration `test_second_cut_below_target_fires_again` and `test_same_event_twice_fires_once`.
- [ ] Integration `test_archived_product_drops_alerts_silently` (both sides removed, no notification).
- [ ] Integration `test_hscan_pages_over_600_price_alerts`.

## Implementation (green)

- [ ] `features/wishlist/price.py` (`price_alert_decision`), handler for `events:product` in the consumer.

## Acceptance criteria

- [ ] A shopper in Japan with a ¥1,500 target is alerted when the seller cuts the INR price so that the JPY quote is ¥1,500 or less, and not when the yen strengthens.

## Out of scope

Alerts on coupon or flash-sale prices.
