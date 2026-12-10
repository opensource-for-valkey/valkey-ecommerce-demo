---
title: "[Recs] recs consumer: browsing history, guest session history and category affinity"
labels: [backend, feature:recommendations, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["04-trending/01-interaction-events-api", "17-global-commerce/07-consent"]
estimate: 4
start: 2027-03-12
due: 2027-03-17
---
## Context

`docs/design/features/13-recommendations.md` section 3. Consumer group `recs` on `events:interaction` (`view` entries from the API, `add_to_cart` entries from the cart service, feature 03), created by `flask streams init` with ID `0` (00-platform), not by this consumer. One atomic GLIDE batch per event: `LREM` + `LPUSH` + `LTRIM` on `user_history:<userId>` (50) or `session_history:<guestId>` (20, `EXPIRE 1800`), and `ZINCRBY user_affinity:<userId>` (view 1, add-to-cart 3; members are `category:<uuid>`) with `EXPIRE 7776000`. After the write, `DEL recs:feed:<viewerId>` on `valkey-cache`, then `XACKDEL ... ACKED`. No dedupe key for interactions (documented bounded over-count). **An entry with an empty `viewerId` (no `personalization` consent when it was written, feature 04) is acknowledged and skipped: nothing is stored for that visitor.** This issue also adds `features/recs/privacy.py` with `forget_viewer(viewer_id)` (deletes `user_history`, `user_affinity` or `session_history`, the `recs_seen` keys of yesterday, today and tomorrow in UTC, and `recs:feed`), which feature 17/07 calls when `personalization` is withdrawn (now, and again 60 s later through the job queue).

## Tests to write first (red)

- [ ] `test_history_is_newest_first_without_duplicates`: viewing P1, P2, P1 gives `[P1, P2]`.
- [ ] `test_user_history_is_capped_at_50` and `test_session_history_is_capped_at_20_with_30_minute_ttl`.
- [ ] `test_affinity_weights_1_3_5` (purchase weight comes in issue 02) and `TTL user_affinity:<userId>` 7776000 after each write.
- [ ] `test_affinity_members_are_categories` (never products).
- [ ] `test_entry_without_viewer_id_is_skipped_and_acked`: an entry with `viewerId` empty changes no key (`DBSIZE` equal), `recs:feed:*` is untouched and the entry is acknowledged.
- [ ] `test_forget_viewer_removes_history_and_affinity`: for `user:<uuid>` it removes the history, affinity, seen-filter and feed cache and leaves `user_purchased`; for `guest:<id>` it removes `session_history`, the seen-filter and the feed cache; a second call returns `0` and fails nothing.
- [ ] `test_feed_cache_deleted_after_write`: a feed cached before the event is gone after the consumer processes it; a feed request racing the consumer is never cached from the old state after the delete.
- [ ] `test_redelivered_interaction_keeps_one_history_entry`.
- [ ] `test_entry_written_before_consumer_start_is_applied`: with the group from `streams init`, an entry appended before the consumer starts is applied.

## Implementation (green)

- [ ] `features/recs/consumer.py` (`apply_interaction` as in the design), thread in the `projector` process with its own blocking client, `XAUTOCLAIM ... 60000`.
- [ ] `features/recs/privacy.py`: `forget_viewer` as in the design (`UNLINK` on `valkey-state`, feed cache `UNLINK` on `valkey-cache`).
- [ ] Metrics `recs_consumer_lag_seconds`, `recs_events_skipped_total{reason="no_consent"}`, `recs_forget_total{kind="viewer"}`.

## Acceptance criteria

- [ ] p99 from `XADD` to history write under 500 ms in the integration test.

## Out of scope

- Merging guest history into the account on login: decided against (design section 1); a later issue may do it only with `personalization` consent.
- The consent cookie and the call from `POST /api/consent` (17-global-commerce/07-consent).
- Deleting `user_purchased` and the FalkorDB node (issue 05).
