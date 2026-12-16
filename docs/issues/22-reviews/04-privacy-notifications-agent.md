---
title: "[Reviews] Export and deletion hooks, author notifications, and review text for the agent's get_reviews tool"
labels: [backend, feature:reviews, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["22-reviews/03-review-list-and-helpful-votes", "17-global-commerce/08-export-and-delete", "00-platform/10-notification-consumer", "14-agentic-search/02-agent-tools"]
estimate: 3
start: 2027-09-22
due: 2027-09-24
---
## Context

[Feature 22](../../design/features/22-reviews.md) section 7 (privacy) and section 2 (agent). Closes [16-backlog](../16-backlog/01-deferred-hackathon-items.md) item 2.

## Tests to write first (red)

- [ ] Integration `test_export_contains_reviews`: keys `reviews` (all statuses, with `rejectReason`) and `helpfulVotes`.
- [ ] Integration `test_deletion_removes_reviews_and_votes_and_updates_ratings`: the deletion transaction deletes the user's reviews and writes `rating.changed` per product; the `privacy` consumer empties `user_review_votes:<u>`, removes the user from every `review_helpful:` set, deletes the sets of the deleted reviews, and a second run deletes nothing.
- [ ] Integration `test_review_published_and_rejected_notify_the_author`: `notify` group on `events:review`, `kind` `review.published` / `review.rejected` with the reason; `review.created`, `review.updated`, `review.deleted` are ignored; duplicate delivery skipped by `dedupe:notify:<outboxId>`.
- [ ] Contract (agent) `test_get_reviews_tool_returns_summary_and_viewer_language_first`: reviews in `en`, `es`, `de`, an `es` viewer → `es` first, then by helpful count; at most 5; each `body` cut to 600 characters; no author names beyond `displayName`.
- [ ] Unit `test_tool_specs_match_models` updated for `get_reviews`.
- [ ] Integration `test_pii_purge_drops_rejected_reviews_after_90_days`.

## Implementation (green)

- [ ] `features/reviews/privacy.py` called by 17/08's export builder and deletion transaction; keys added to `valkey_keys_of` handling in the `privacy` consumer.
- [ ] `notify` group on `events:review` (`flask streams init`).
- [ ] Agent tool `get_reviews` reading `reviews_top:<productId>`; `get_product_details` keeps the summary only.

## Acceptance criteria

- [ ] A deleted account leaves no review, vote or Valkey key behind and the product ratings are corrected; the agent quotes real reviews.

## Out of scope

Review translation for the agent.
