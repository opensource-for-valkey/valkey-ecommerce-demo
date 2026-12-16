---
title: "[Trending] trending consumer group: 5-minute and hourly bucket sorted sets per scope"
labels: [backend, feature:trending, valkey, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["04-trending/01-interaction-events-api", "00-platform/05-outbox-relay", "10-checkout/03-payment-and-confirm"]
estimate: 4
start: 2027-04-30
due: 2027-05-05
---
## Context

`04-trending.md` section 3. Consumer group `trending` on `events:interaction` and `events:order`. Interactions are applied with an atomic GLIDE batch and no dedupe key (bounded over-count on redelivery, documented). `order.confirmed` is applied exactly once with `platform/scripts/zincr_once.lua`. Buckets: `trending:<scope>:m5:<ts//300*300>` (expire at bucket + 7200) and `trending:<scope>:h:<ts//3600*3600>` (expire at bucket + 90000); scopes `global`, `cat:<leafCategoryId>`, `cat:<parentCategoryId>`.

Uses the `order.confirmed` payload from `10-checkout/03-payment-and-confirm`: `items` with `productId vendorId categoryId quantity unitPriceAmount`, `confirmedAtTs`, and (used by issue 04) `currency`, `totalAmount`, `reportingCurrency`, `reportingTotalAmount`. Trending counters never read `viewerId`: they count with or without consent. The `trending` group on `events:interaction` and `events:order` is created by `flask streams init` (00-platform) with ID `0`; this issue does not create it.

## Tests to write first (red)

- [ ] Unit: `scopes_for(category)` returns global, leaf and parent; two scopes for a top-level category.
- [ ] Unit: `purchase_script_args(event)` gives the m5 and hourly buckets of each scope (6 keys, 4 for a top-level category) and the weight 5 per line regardless of quantity. The `lb:` keys are added by issue 04.
- [ ] `test_viewer_id_is_ignored`: entries with an empty `viewerId` and entries with a `user:<uuid>` give the same bucket scores.
- [ ] `test_scores_use_weights_1_3_5`: 2 views + 2 add-to-cart + 1 order line give 13 in the current m5 and hourly buckets of all three scopes.
- [ ] `test_bucket_ttls_are_fixed_from_bucket_start`: `TTL` equals `<bucket> + 7200 - now` (m5) and `<bucket> + 90000 - now` (hourly), also when written late.
- [ ] `test_late_event_never_deletes_a_bucket`: a 3-hour-old interaction or purchase leaves an existing 3-hour-old m5 bucket unchanged (`EXPIREAT` in the past would delete it).
- [ ] `test_duplicate_order_confirmed_is_counted_once`: `zincr_once` returns 1 then 0; scores unchanged; `dedupe:trending:<outboxId>` has TTL 604800.
- [ ] `test_consumer_redelivery_overcounts_at_most_one_batch`: kill between apply and `XACKDEL`; after `XAUTOCLAIM` (1 s idle in the test) the over-count is at most the batch.
- [ ] `test_entries_are_deleted_after_all_groups_ack`: with `trending`, `recs`, `analytics` groups (created by `streams init` in the fixture), `XACKDEL ... ACKED` replies `2` until the last group, then `1`.

## Implementation (green)

- [ ] `platform/scripts/zincr_once.lua` (as in the design, with the `TIME` guard).
- [ ] `features/trending/consumer.py`: loop on the dedicated blocking client, `XREADGROUP GROUP trending <pod> COUNT 100 BLOCK 5000 STREAMS events:interaction events:order > >`, `XAUTOCLAIM ... 60000`, `XACKDEL ... ACKED`.
- [ ] Parent category lookup `JSON.GET category:<uuid> $.parentId` with a 5-minute in-process cache.
- [ ] Run the group as a thread of the `projector` process with its own blocking client.
- [ ] Metrics `trending_consumer_lag_seconds`, `trending_late_bucket_skips_total{size}`, `trending_purchase_dedupe_hits_total`.

## Acceptance criteria

- [ ] p99 from `XADD` to bucket write under 500 ms in the integration test.
- [ ] No `ZINCRBY` on a trending key anywhere outside this consumer.

## Out of scope

- Leaderboard keys (issue 04 adds them to the same script call).
