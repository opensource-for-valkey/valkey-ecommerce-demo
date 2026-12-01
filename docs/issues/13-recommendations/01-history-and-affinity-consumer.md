---
title: "[Recs] recs consumer: browsing history, guest session history and category affinity"
labels: [backend, feature:recommendations, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["04-trending/01-interaction-events-api"]
---
## Context

`docs/design/features/13-recommendations.md` section 3. Consumer group `recs` on `events:interaction` (`view` entries from the API, `add_to_cart` entries from the cart service, feature 03), created by `flask streams init` with ID `0` (00-platform), not by this consumer. One atomic GLIDE batch per event: `LREM` + `LPUSH` + `LTRIM` on `user_history:<userId>` (50) or `session_history:<guestId>` (20, `EXPIRE 1800`), and `ZINCRBY user_affinity:<userId>` (view 1, add-to-cart 3; members are `category:<uuid>`) with `EXPIRE 7776000`. After the write, `DEL recs:feed:<viewerId>` on `valkey-cache`, then `XACKDEL ... ACKED`. No dedupe key for interactions (documented bounded over-count).

## Tests to write first (red)

- [ ] `test_history_is_newest_first_without_duplicates`: viewing P1, P2, P1 gives `[P1, P2]`.
- [ ] `test_user_history_is_capped_at_50` and `test_session_history_is_capped_at_20_with_30_minute_ttl`.
- [ ] `test_affinity_weights_1_3_5` (purchase weight comes in issue 02) and `TTL user_affinity:<userId>` 7776000 after each write.
- [ ] `test_affinity_members_are_categories` (never products).
- [ ] `test_feed_cache_deleted_after_write`: a feed cached before the event is gone after the consumer processes it; a feed request racing the consumer is never cached from the old state after the delete.
- [ ] `test_redelivered_interaction_keeps_one_history_entry`.
- [ ] `test_entry_written_before_consumer_start_is_applied`: with the group from `streams init`, an entry appended before the consumer starts is applied.

## Implementation (green)

- [ ] `features/recs/consumer.py` (`apply_interaction` as in the design), thread in the `projector` process with its own blocking client, `XAUTOCLAIM ... 60000`.
- [ ] Metric `recs_consumer_lag_seconds`.

## Acceptance criteria

- [ ] p99 from `XADD` to history write under 500 ms in the integration test.

## Out of scope

- Merging guest history into the account on login.
