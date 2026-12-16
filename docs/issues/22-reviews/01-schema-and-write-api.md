---
title: "[Reviews] Reviews schema and write API: create, edit, delete own review, verified purchase, daily write cap"
labels: [backend, feature:reviews, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/05-outbox-relay", "01-auth/02-sessions-and-csrf", "02-catalog/02-catalog-read-api", "11-delivery/04-status-changes-and-read-model", "12-rate-limiting/02-fixed-window-middleware", "17-global-commerce/03-viewer-context"]
estimate: 4
start: 2027-07-09
due: 2027-07-14
---
## Context

[Feature 22](../../design/features/22-reviews.md) sections 3 and 4. Adds `reviews` and `product_rating_stats` to `schema.sql` and an Alembic revision, the `review` and `rating` outbox aggregates, the ID domain `review`, and the shopper write endpoints. New reviews are `pending`; nothing is visible until issue 02 publishes it.

## Tests to write first (red)

- [ ] Migration `test_reviews_schema_constraints`: one review per user and product; `published` without `published_at` refused; `rejected` without `reject_reason` refused; `pending` with `moderated_at` refused; histogram of length 4 refused; `rating_sum > 5 * review_count` refused; `outbox` accepts `review` and `rating`.
- [ ] Unit `test_review_text_normalisation`: NFC, control characters stripped except `\n`, three or more blank lines collapsed to two; Hypothesis: never longer than the input.
- [ ] Unit `test_flags_detect_link_email_phone`: `https://x.example`, `ana@example.com`, `+34 600 000 000` (author country `ES`) give `link`, `email`, `phone`; plain text gives `[]`.
- [ ] Unit `parse_id("review", ...)` accepts `review:<uuidv7>` and rejects `product:<uuid>` with `400 invalid_id`.
- [ ] Contract `POST /api/products/:id/reviews`: `201` with `status: "pending"`, `locale` defaulting to the viewer locale; `401` without a session; `403 csrf_failed`; `404 product_not_found` for a `draft` product; `422 validation_error` for rating 0 and 6 and a 5001-character body.
- [ ] Contract `test_second_review_for_same_product_is_409`: `409 review_exists` with `details.reviewId`.
- [ ] Integration `test_verified_only_after_delivery`: a `shipped` order gives `verifiedPurchase: false`, a `delivered` one `true`.
- [ ] Contract `test_only_author_can_edit_or_delete`: another user gets `403 not_author`; `PATCH` returns the review to `pending`; `DELETE` returns `204` and writes `review.deleted` to the outbox.
- [ ] Integration `test_eleventh_review_write_in_a_day_is_429`: `INCREX review_writes:<u>:<YYYYMMDD> EX 86400 ENX UBOUND 10` replies `[10, 0]` and the API answers `429 review_limit`.
- [ ] Integration `test_review_create_fails_closed_when_valkey_is_down` → `503 dependency_unavailable`.
- [ ] Integration `test_body_is_never_logged`: the `review.created` log line has `bodyLength` and `flags`, not the text.

## Implementation (green)

- [ ] `schema.sql` + Alembic revision: `reviews`, `product_rating_stats`, `outbox.aggregate` check with `review` and `rating`, `touch_row` triggers on both tables.
- [ ] `ids.py`: domain `review`.
- [ ] `features/reviews/{api,service,repo,keys,models,text}.py`; blueprint routes `POST /api/products/<id>/reviews`, `PATCH`/`DELETE /api/reviews/<id>`, `GET /api/users/me/reviews`.
- [ ] Rate-limit seed row `('/api/reviews', 0, 60, 60, 'fixed')`.
- [ ] Stats recompute helper (used here for deletes of published reviews, and by issue 02).

## Acceptance criteria

- [ ] A signed-in shopper can write, edit and delete their review of an active product; a second review is refused; the badge reflects a delivered order.

## Out of scope

Publishing and the read model (issue 02), listing and votes (issue 03), the page (issue 05).
