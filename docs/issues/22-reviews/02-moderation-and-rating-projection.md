---
title: "[Reviews] Moderation API, rating stats and the rating.changed projection into product:<id> and reviews_top:<id>"
labels: [backend, feature:reviews, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["22-reviews/01-schema-and-write-api", "00-platform/06-projector", "02-catalog/01-product-read-model", "18-ldap/03-staff-sign-in", "06-full-text-search/01-index-and-settings"]
estimate: 5
start: 2027-07-27
due: 2027-08-02
---
## Context

[Feature 22](../../design/features/22-reviews.md) sections 3, 5 and 6. Staff publish or reject pending reviews; the transaction locks `product_rating_stats`, recomputes it from published reviews and writes `rating.changed`. The projector writes `$.ratings` and `$.ratingsVersion` into `product:<uuid>` and rebuilds `reviews_top:<uuid>` with `project_ratings.lua`. The product projection of feature 02 switches to `project_product.lua`, which keeps newer ratings.

## Tests to write first (red)

- [ ] Unit `test_blended_ratings`: seed only; reviews only; `4.80 × 2183` plus one 1-star → `4.80`, count 2184, `reviewCount` 1, histogram `[1,0,0,0,0]`; nothing → `0`; half-up rounding.
- [ ] Integration (PG) `test_publish_recomputes_stats_and_writes_outbox`: `rating.changed` with the stats version, `review.published` with `productId` and `userId`.
- [ ] Integration (PG) `test_concurrent_publishes_on_one_product_give_correct_counts`: 20 threads publish 20 reviews; `review_count` 20, histogram sums to 20, versions strictly increase.
- [ ] Integration `test_edit_of_published_review_goes_back_to_pending_and_leaves_stats`: stats drop the review and a `rating.changed` is written.
- [ ] Contract `POST /api/admin/reviews/:id/publish|reject`: `409 version_conflict` when the review changed; `409 already_moderated`; reject without a reason `422`; `test_support_role_can_moderate`; `test_customer_session_is_403_on_admin_reviews`.
- [ ] Contract `GET /api/admin/reviews`: pending first by `id`, `flag` filter, `pendingCount`, the author's review count in the last 24 h.
- [ ] Integration (Valkey) `test_publish_updates_product_ratings_in_read_model`, `test_stale_rating_event_is_ignored` (returns `0`), `test_missing_product_document_is_skipped`.
- [ ] Integration (Valkey) `test_product_projection_keeps_newer_ratings`: first assert the reply shape of `JSON.GET key $.version $.ratingsVersion $.ratings` (an object keyed by path), then run the race of section 3.
- [ ] Integration (search) `test_min_rating_filter_follows_published_reviews`: on a product with no seed ratings, `FT.SEARCH idx:products "@rating:[4.5 +inf]"` finds it after a 5-star publish and not after a 1-star one.
- [ ] Integration `test_reviews_top_holds_ten_most_helpful_published`.
- [ ] Integration `test_delivery_after_review_sets_badge`: `order.delivered` on `events:order`, group `reviews`, sets `verified_purchase` and refreshes `reviews_top`.

## Implementation (green)

- [ ] `features/reviews/moderation.py` and admin routes (staff session of 18, CSRF).
- [ ] `platform/scripts/project_ratings.lua`, `platform/scripts/project_product.lua`; projector handler for `events:rating`; product projection query joins `product_rating_stats`.
- [ ] Consumer group `reviews` on `events:order` (add to `flask streams init`).
- [ ] Gauges `reviews_pending` and `reviews_pending_oldest_seconds` in the business collector.

## Acceptance criteria

- [ ] Publishing a review changes the product's average, count and histogram in `GET /api/products/:id` within a second, and the `minRating` filter follows it.

## Out of scope

The moderation screen (issue 06).
