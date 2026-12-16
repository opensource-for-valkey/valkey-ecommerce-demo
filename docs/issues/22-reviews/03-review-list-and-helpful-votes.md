---
title: "[Reviews] Review list with keyset sorts (newest, helpful, rating), language filter, helpful votes and the roll-up"
labels: [backend, feature:reviews, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["22-reviews/02-moderation-and-rating-projection"]
estimate: 4
start: 2027-08-18
due: 2027-08-23
---
## Context

[Feature 22](../../design/features/22-reviews.md) sections 3 and 4. `GET /api/products/:id/reviews` reads PostgreSQL with keyset cursors; votes are a Valkey set per review behind `review_vote.lua`; the `review-votes-rollup` CronJob copies counts into `reviews.helpful_count`.

## Tests to write first (red)

- [ ] Unit `test_review_cursor_round_trip` and `test_cursor_with_other_filters_is_invalid` (`400 invalid_cursor`).
- [ ] Contract `test_pages_cover_all_reviews_once_for_each_sort`: 37 published reviews, page size 10, sorts `newest`, `helpful`, `rating_desc`, `rating_asc`, with ties on rating and helpful count; pending and rejected never appear.
- [ ] Contract `test_lang_filter_matches_language_subtag`: `es` matches `es` and `es-MX`, not `et`; `verified=true` and `rating=5` filters.
- [ ] Contract `test_mine_is_returned_while_pending`: the author sees their pending review in `mine` with `status`; another viewer doesn't.
- [ ] Integration (wrappers) replies of `SADD`, `SREM`, `SCARD`, `SMISMEMBER`, `SPOP key 500` on `valkey-bundle:9.2-alpine`.
- [ ] Integration `test_vote_twice_counts_once`, `test_unvote`, `test_author_cannot_vote_own_review` (`403 own_review`), `test_vote_on_pending_review_is_404`, `test_guest_vote_is_401`.
- [ ] Integration `test_by_me_uses_one_smismember_per_page`.
- [ ] Integration `test_rollup_writes_helpful_count_and_reorders_top`.
- [ ] Integration `test_full_rollup_repairs_lost_dirty_marks`.
- [ ] Integration `test_first_page_cache_is_shared_and_by_me_is_per_viewer` (`cache:v1:reviews:*`, 60 s).

## Implementation (green)

- [ ] `features/reviews/listing.py` (keyset queries on the partial indexes), `votes.py`, `platform/scripts/review_vote.lua`.
- [ ] CronJob `review-votes-rollup` (1 min) and `--full` (nightly).

## Acceptance criteria

- [ ] Every sort pages through all published reviews exactly once; a shopper's helpful vote counts once and moves the review in the `helpful` sort within two minutes.

## Out of scope

Vote abuse detection beyond signed-in and rate-limited votes.
