---
title: "[Recs] Co-purchase sets and user_purchased from order.confirmed, with rebuilds"
labels: [backend, feature:recommendations, valkey, postgres, tdd]
milestone: "M5 Insights and AI"
depends_on: ["13-recommendations/01-history-and-affinity-consumer", "04-trending/02-trending-consumer-buckets", "10-checkout/03-payment-and-confirm", "17-global-commerce/07-consent"]
estimate: 5
start: 2027-05-18
due: 2027-05-24
---
## Context

`13-recommendations.md` section 3. On `order.confirmed` the `recs` group runs `zincr_once.lua` (from feature 04) with `dedupe:recs:<outboxId>`: `copurchase:<a>` += 1 member `<b>` for every ordered pair of the first 20 distinct lines, and, **only when the buyer's latest `personalization` row in `consent_events` (subject `user:<uuid>`) is a grant**, `user_affinity:<userId>` += 5 per line category (no row means no consent). Co-purchase counts and `user_purchased` are written regardless: they are product statistics and the user's own order data. `user_purchased:<userId>` is updated with `zadd_if_exists.lua`; when the set is missing it is rebuilt from PostgreSQL with a `__none__` sentinel so an expired set never comes back partial.

## Tests to write first (red)

- [ ] Unit: `copurchase_pairs` (3 lines give 6 pairs, duplicates once, 50 lines give 380).
- [ ] `test_copurchase_pairs_from_order` (both directions).
- [ ] `test_duplicate_order_confirmed_is_applied_once`.
- [ ] `test_purchase_adds_affinity_5`: for a buyer whose latest consent row is a grant.
- [ ] `test_order_affinity_requires_consent`: no row, or a grant followed by a withdrawal, gives co-purchase counts and `user_purchased` but no `user_affinity` key; a withdrawal followed by a grant gives +5 per line (latest row wins, ordered by UUIDv7 `id`).
- [ ] `test_purchased_exclusion_data_is_kept_without_consent`.
- [ ] `test_zadd_if_exists_returns_0_for_missing_set`.
- [ ] `test_user_purchased_rebuilds_when_missing`: with older orders in PostgreSQL and the key missing, a new order produces the full set plus `__none__`; TTL 7776000.
- [ ] `test_user_with_no_orders_gets_sentinel_only` (rebuild from the API path).
- [ ] `test_copurchase_rebuild_matches_stream` with the SQL from the design and the outbox-marking step.

## Implementation (green)

- [ ] `platform/scripts/zadd_if_exists.lua`.
- [ ] `features/recs/purchased.py` (`ensure_purchased(user_id)` used by the consumer and the API).
- [ ] `features/recs/consent.py`: `has_personalization(user_id)` with the `consent_events` query from the design, one query per order.
- [ ] `flask recs rebuild-copurchase` (Flask CLI, prints counts).
- [ ] Metric `recs_purchased_rebuilds_total`.

## Acceptance criteria

- [ ] After 200 random confirmed orders, `copurchase:` sets equal the rebuild SQL.

## Out of scope

- Trimming large co-purchase sets (shortcut comment in the code).
- Writing the `user:<uuid>` consent row when a visitor who consented as a guest signs in (17-global-commerce/07-consent; open question in the design).
