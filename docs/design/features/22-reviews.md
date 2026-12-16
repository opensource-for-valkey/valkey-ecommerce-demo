# 22. Product reviews and ratings

> Not a HACKATHON.md challenge: completes the shop (milestone M6). Fills the `get_reviews` gap of Challenge 14 ([16-backlog](../../issues/16-backlog/01-deferred-hackathon-items.md) item 2). Depends on: 00-platform, 01-auth, 02-catalog, 11-delivery (delivered orders), 12-rate-limiting, 14-agentic-search (tools), 17-global-commerce (locale, export and deletion), 18-ldap (staff sessions), 19-storefront-api (adapters), 21-staff-console (shell).

## 1. Goal and scope

Signed-in shoppers write one review per product: a star rating from 1 to 5, an optional title and an optional text, in their language. A review shows a **verified purchase** badge when the author has a delivered order with the product. Every new or edited review waits for a staff member to publish or reject it. Shoppers mark published reviews as helpful, once each. The product page shows the rating summary (average, count, histogram) and the published reviews, sorted by newest, most helpful or rating, filtered by language and verified purchases. The agent's `get_reviews` tool gets real review text.

The rating summary is computed by PostgreSQL from published reviews and copied into the product read model through the outbox, so listing filters (`minRating`), the `rating` sort (feature 02 and 06) and the agent all see the same numbers.

Out of scope:

- Photos and videos in reviews, replies from vendors, questions and answers.
- Machine translation of reviews (the reader sees the original language; the `lang` filter lets them pick).
- Automatic moderation by a model. v1 flags links, e-mail addresses and phone numbers for the moderator and publishes nothing by itself.
- Reviews of vendors (`vendors.rating` stays seed data).
- Incentivised-review disclosure rules per country (a legal item for the operator).

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| One review per user per product | `UNIQUE (product_id, user_id)` on `reviews`; `409 review_exists` | `test_second_review_for_same_product_is_409` |
| Write, edit, delete own review | `POST /api/products/:id/reviews`, `PATCH` and `DELETE /api/reviews/:id`, author only | `test_only_author_can_edit_or_delete` |
| Verified purchase badge | `verified_purchase` set from `orders.status = 'delivered'` at write time and refreshed on `order.delivered` | `test_verified_only_after_delivery`, `test_delivery_after_review_sets_badge` |
| Moderation states pending, published, rejected | `reviews.status` with `CHECK`; edit returns a review to `pending`; staff endpoints under `/api/admin/reviews` | `test_edit_of_published_review_goes_back_to_pending`, `test_support_role_can_moderate` |
| Moderation screen | Staff console page `/staff/reviews` (21-staff-console shell) | `ReviewQueue.test.jsx` |
| Helpful votes, one per viewer | `review_vote.lua` on `review_helpful:<reviewId>` and `user_review_votes:<userId>`; rolled up to `reviews.helpful_count` | `test_vote_twice_counts_once`, `test_author_cannot_vote_own_review` |
| Rating aggregate in the product read model | `product_rating_stats` recomputed in the moderation transaction; outbox `rating.changed`; `project_ratings.lua` writes `$.ratings` behind `$.ratingsVersion` | `test_publish_updates_product_ratings_in_read_model`, `test_stale_rating_event_is_ignored` |
| Review list with keyset cursor and sort | `GET /api/products/:id/reviews?sort=newest\|helpful\|rating_desc\|rating_asc`, cursor `base64url(json([sortValue, id]))` (conventions section 9) | `test_pages_cover_all_reviews_once_for_each_sort` |
| Language of the review | `reviews.locale` (BCP 47, defaults to the viewer locale); `lang` filter on the language subtag | `test_lang_filter_matches_language_subtag` |
| Privacy export and deletion | Export key `reviews`; account deletion deletes the user's reviews and votes | `test_export_contains_reviews`, `test_deletion_removes_reviews_and_votes_and_updates_ratings` |
| Rate limit | Rule `/api/reviews` and a per-user daily write cap `review_writes:<userId>:<YYYYMMDD>` with `INCREX ... UBOUND 10` | `test_eleventh_review_write_in_a_day_is_429` |
| Agent `get_reviews` | `reviews_top:<productId>` JSON (summary + 10 most helpful published reviews), read by the tool | `test_get_reviews_tool_returns_summary_and_viewer_language_first` |
| Product page | `ReviewsTab` in `ProductDetailsView.jsx` on the `reviews` adapter (19 pattern) | `ReviewsTab.test.jsx`, `reviews.contract.test.js` |

## 3. Data model

### PostgreSQL

New tables (appended to `schema.sql` in the same PR as issue 01):

```sql
CREATE TABLE reviews (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  product_id         uuid NOT NULL REFERENCES products (id),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rating             smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title              text NOT NULL DEFAULT '' CHECK (length(title) <= 120),
  body               text NOT NULL DEFAULT '' CHECK (length(body) <= 5000),
  locale             text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  verified_purchase  boolean NOT NULL DEFAULT false,
  flags              text[] NOT NULL DEFAULT '{}' CHECK (flags <@ ARRAY['link', 'email', 'phone']),  -- hints for the moderator
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'rejected')),
  reject_reason      text CHECK (reject_reason IN ('spam', 'offensive', 'off_topic', 'personal_data', 'not_about_product', 'other')),
  moderated_by       text,                                  -- staff uid (18-ldap) or 'user:<uuid>' of an admin without LDAP
  moderated_at       timestamptz,
  published_at       timestamptz,
  helpful_count      integer NOT NULL DEFAULT 0 CHECK (helpful_count >= 0),  -- rolled up from Valkey every minute
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1,
  UNIQUE (product_id, user_id),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK ((status = 'published') = (published_at IS NOT NULL)),
  CHECK ((status = 'pending') = (moderated_at IS NULL))
);
CREATE INDEX reviews_user_idx ON reviews (user_id);
CREATE INDEX reviews_pending_idx ON reviews (id) WHERE status = 'pending';
CREATE INDEX reviews_pub_newest_idx  ON reviews (product_id, id DESC) WHERE status = 'published';
CREATE INDEX reviews_pub_helpful_idx ON reviews (product_id, helpful_count DESC, id DESC) WHERE status = 'published';
CREATE INDEX reviews_pub_rating_idx  ON reviews (product_id, rating, id) WHERE status = 'published';

CREATE TABLE product_rating_stats (         -- published reviews only; recomputed in every transaction that changes one
  product_id    uuid PRIMARY KEY REFERENCES products (id),
  review_count  integer NOT NULL DEFAULT 0 CHECK (review_count >= 0),
  rating_sum    integer NOT NULL DEFAULT 0 CHECK (rating_sum >= 0),
  histogram     integer[] NOT NULL DEFAULT '{0,0,0,0,0}'  -- count of 1..5 stars
                CHECK (array_length(histogram, 1) = 5 AND 0 <= ALL (histogram)),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       bigint NOT NULL DEFAULT 1,
  CHECK (rating_sum BETWEEN review_count AND 5 * review_count)
);
```

`products.rating_average` and `products.rating_count` keep the **seeded** synthetic ratings of the demo catalog (feature 02 section 7) and are never written by this feature. The summary the shop shows blends both:

```python
from decimal import Decimal, ROUND_HALF_UP

def blended_ratings(seed_avg: Decimal, seed_count: int, count: int, total: int, histogram: list[int]) -> dict:
    """Seeded ratings plus published reviews. The histogram covers reviews only (the seed has none)."""
    n = seed_count + count
    avg = Decimal(0) if n == 0 else ((seed_avg * seed_count + total) / n).quantize(Decimal("0.01"), ROUND_HALF_UP)
    return {"average": float(avg), "count": n, "reviewCount": count, "histogram": histogram}
```

A product with `4.80` from 2183 seeded ratings and one new 1-star review shows `4.80` (2184 ratings, 1 review, histogram `[1,0,0,0,0]`). A real shop seeds nothing and the blend reduces to the review average.

Outbox: two new aggregates. `review` (events `review.created`, `review.updated`, `review.published`, `review.rejected`, `review.deleted`; payload `{"productId", "userId"}` with bare UUIDs) feeds notifications to the author. `rating` (event `rating.changed`, `aggregate_id` = product ID, `version` = `product_rating_stats.version`) feeds the read model. A rating event is separate from `product.updated` so that publishing a review does not rewrite the large product document (embedding included), does not bump `products.version` and does not wake the price-drop alerts of feature 23.

The `outbox.aggregate` `CHECK` gains `'review'` and `'rating'`.

Every write that changes a review's visibility runs this in one transaction. Run on `postgres:18` after `schema.sql` and `reference-data.sql` (2026-12-16): publishing a 3-star and a 5-star review of three gave `version 2, review_count 2, rating_sum 8, histogram {0,0,1,0,1}`; a second review by the same user, a 4-element histogram, `rating_sum` above `5 × count`, an unknown flag, `published` without `published_at` and `rejected` without a reason were each refused by their constraint. The 20-thread concurrency test of issue 02 has not been run yet:

```sql
INSERT INTO shop.product_rating_stats (product_id) VALUES (%(p)s) ON CONFLICT DO NOTHING;
SELECT version FROM shop.product_rating_stats WHERE product_id = %(p)s FOR UPDATE;   -- serialises writers per product
-- ... the review INSERT / UPDATE / DELETE ...
UPDATE shop.product_rating_stats s SET
  review_count = a.n, rating_sum = a.total,
  histogram = ARRAY[a.h1, a.h2, a.h3, a.h4, a.h5]
FROM (SELECT count(*) AS n, coalesce(sum(rating), 0) AS total,
             count(*) FILTER (WHERE rating = 1) AS h1, count(*) FILTER (WHERE rating = 2) AS h2,
             count(*) FILTER (WHERE rating = 3) AS h3, count(*) FILTER (WHERE rating = 4) AS h4,
             count(*) FILTER (WHERE rating = 5) AS h5
        FROM shop.reviews WHERE product_id = %(p)s AND status = 'published') a
WHERE s.product_id = %(p)s
RETURNING s.version;
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version) VALUES ('rating', %(p)s, 'rating.changed', %(v)s);
```

The row lock comes first, so two moderators publishing reviews of the same product run one after the other, and the second recompute (a new statement under `READ COMMITTED`) sees the first one's commit. The recompute is a full count over the product's published reviews (indexed by `reviews_pub_newest_idx`); at demo scale a product has at most a few thousand.

Writes that do not change visibility (creating or editing a `pending` review that was not published) skip the stats part and insert only the `review` outbox row.

### Valkey

`valkey-state`:

| Key | Type | Commands | Reply | TTL |
|-----|------|----------|-------|-----|
| `product:<uuid>` `$.ratings`, `$.ratingsVersion` | Fields of the existing read model | `project_ratings.lua` (below) | `1` written, `0` stale or no document | none |
| `reviews_top:<productId>` | JSON `{version, ratings, items: [≤10 reviews]}` | `JSON.SET reviews_top:<p> $ '<json>'` inside `project_ratings.lua`, behind the same version | | none |
| `review_helpful:<reviewId>` | Set of `user:<uuid>` | `review_vote.lua` | | none (deleted with the review) |
| `user_review_votes:<userId>` | Set of `review:<uuid>` the user marked helpful | `review_vote.lua`; used by account deletion | | none |
| `review_votes:dirty` | Set of `review:<uuid>` whose vote count changed since the last roll-up | `SADD` in `review_vote.lua`, `SPOP review_votes:dirty 500` in the roll-up | | none |
| `review_writes:<userId>:<YYYYMMDD>` | Counter | `INCREX review_writes:<u>:<d> EX 86400 ENX UBOUND 10` (conventions section 7 form) | `[n, 1]`, `[10, 0]` at the cap | 24 h |

Commands that are not in conventions section 7 (`SADD`, `SREM`, `SISMEMBER`, `SMISMEMBER`, `SCARD`, `SPOP`, `SMEMBERS`) are standard Valkey commands. Their replies are asserted by the wrapper integration tests in issue 03; they are not listed as verified here.

`platform/scripts/project_ratings.lua`:

```lua
-- KEYS[1] = product:<uuid>, KEYS[2] = reviews_top:<uuid>
-- ARGV[1] = product_rating_stats.version, ARGV[2] = ratings JSON, ARGV[3] = reviews_top JSON
local cur = server.call('JSON.GET', KEYS[1], '$.ratingsVersion')
if not cur then return 0 end                      -- no product document yet: the product projection will include ratings
local arr = cjson.decode(cur)
if arr[1] ~= nil and tonumber(arr[1]) >= tonumber(ARGV[1]) then return 0 end
server.call('JSON.SET', KEYS[1], '$.ratings', ARGV[2])
server.call('JSON.SET', KEYS[1], '$.ratingsVersion', ARGV[1])
server.call('JSON.SET', KEYS[2], '$', ARGV[3])
return 1
```

`JSON.GET` of a missing key returns nil, so a rating event that arrives before the product exists in Valkey changes nothing; `JSON.SET` on a path of a missing key would error (conventions section 7). A document without `ratingsVersion` (projected before this feature) returns `[]`, `arr[1]` is nil, and the script writes.

**Change to the product projection (feature 02).** The product projection query adds `LEFT JOIN product_rating_stats` and writes `ratings` (from `blended_ratings`) and `ratingsVersion` (`coalesce(stats.version, 0)`) into the document. Because a product projection and a rating projection can race (projector A reads product + stats v5, B writes ratings v6, A writes the whole document with v5), `project_json.lua` gets a product variant, `project_product.lua`, that keeps the stored `$.ratings` and `$.ratingsVersion` when they are newer than the incoming ones:

```lua
-- KEYS[1] = product:<uuid>; ARGV[1] = product version, ARGV[2] = document, ARGV[3] = incoming ratingsVersion
local cur = server.call('JSON.GET', KEYS[1], '$.version', '$.ratingsVersion', '$.ratings')
local keep = nil
if cur then
  local d = cjson.decode(cur)
  if d['$.version'][1] ~= nil and tonumber(d['$.version'][1]) >= tonumber(ARGV[1]) then return 0 end
  local rv = d['$.ratingsVersion'][1]
  if rv ~= nil and tonumber(rv) > tonumber(ARGV[3]) then keep = {rv, d['$.ratings'][1]} end
end
server.call('JSON.SET', KEYS[1], '$', ARGV[2])
if keep then
  server.call('JSON.SET', KEYS[1], '$.ratingsVersion', tostring(keep[1]))
  server.call('JSON.SET', KEYS[1], '$.ratings', cjson.encode(keep[2]))
end
return 1
```

`JSON.GET` with several paths returns an object keyed by path; the test `test_product_projection_keeps_newer_ratings` asserts that shape on `valkey-bundle:9.2-alpine` before the script is merged. `$.ratings.average` is the `rating` field of `idx:products` (06 section 3.2), so the index follows every write without a re-index.

`platform/scripts/review_vote.lua`:

```lua
-- KEYS[1] = review_helpful:<r>, KEYS[2] = user_review_votes:<u>, KEYS[3] = review_votes:dirty
-- ARGV[1] = 'user:<uuid>', ARGV[2] = 'review:<uuid>', ARGV[3] = 'add' | 'remove'
local changed
if ARGV[3] == 'add' then
  changed = server.call('SADD', KEYS[1], ARGV[1])
  server.call('SADD', KEYS[2], ARGV[2])
else
  changed = server.call('SREM', KEYS[1], ARGV[1])
  server.call('SREM', KEYS[2], ARGV[2])
end
if changed == 1 then server.call('SADD', KEYS[3], ARGV[2]) end
return {changed, server.call('SCARD', KEYS[1])}
```

Cluster mode: `review_vote.lua` touches keys of a review, a user and a global set, which can't share a hash tag. In cluster mode the vote becomes `SADD review_helpful:<r>` (the decision), then `SADD user_review_votes:<u>` and `SADD review_votes:dirty` as separate idempotent calls. v1 is standalone. `project_ratings.lua` would need `{<productId>}` in both keys.

The roll-up CronJob `review-votes-rollup` (1 min): `SPOP review_votes:dirty 500`, then for each review `SCARD review_helpful:<r>` and one `UPDATE shop.reviews SET helpful_count = %s WHERE id = %s AND helpful_count <> %s`, then for each affected product the stats recompute above (which re-orders `reviews_top`). A crash after `SPOP` loses the dirty marks of that batch; the nightly run with `--full` recounts every review with a non-empty set (`SCAN 0 MATCH review_helpful:* COUNT 500`), so drift lasts at most a day. `helpful_count` is approximate by design (Valkey owns the votes, conventions section 3).

## 4. API

Review JSON: `{id: "review:<uuid>", productId, rating, title, body, locale, verifiedPurchase, author: {displayName}, helpful: {count, byMe}, status, rejectReason, createdAt, updatedAt, publishedAt}`. `displayName` is `first_name` plus the initial of `last_name` (`"Ana G."`), computed at read time; `status` and `rejectReason` appear only for the author and staff. `byMe` only for a signed-in viewer.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/products/:id/reviews` | none | `sort` `newest` (default) \| `helpful` \| `rating_desc` \| `rating_asc`, `lang` (language subtag, `es`), `verified` `true`, `rating` 1..5, `limit` 1..50 (default 10), `cursor` | `200 {"summary": ratings, "items": [review], "nextCursor": "..."\|null, "mine": review\|null}` | `400 invalid_id`, `400 invalid_filter`, `400 invalid_cursor`, `404 product_not_found` |
| POST | `/api/products/:id/reviews` | session, CSRF | `{"rating": 1..5, "title"?: ≤120, "body"?: ≤5000, "locale"?: BCP 47}` | `201` review with `status: "pending"` | `401`, `403 csrf_failed`, `404 product_not_found` (not `active`), `409 review_exists` (`details.reviewId`), `422 validation_error`, `429 review_limit`, `429 rate_limit_exceeded` |
| PATCH | `/api/reviews/:id` | session, CSRF, author | any of `rating`, `title`, `body`, `locale` | `200` review, back to `pending` | `403 not_author`, `404 review_not_found`, `422`, `429 review_limit` |
| DELETE | `/api/reviews/:id` | session, CSRF, author | | `204` | `403 not_author`, `404 review_not_found` |
| GET | `/api/users/me/reviews` | session | `cursor`, `limit` | `200 {"items": [review + product card], "nextCursor"}` | `401` |
| POST | `/api/reviews/:id/helpful` | session, CSRF | | `200 {"count": n, "byMe": true}` | `403 own_review`, `404 review_not_found` (also for a review that is not published), `429` |
| DELETE | `/api/reviews/:id/helpful` | session, CSRF | | `200 {"count": n, "byMe": false}` | `404` |
| GET | `/api/admin/reviews` | staff `admin` or `support` | `status` (default `pending`), `productId`, `flag`, `cursor`, `limit` | `200 {"items": [review + product card + flags + author's other review count], "nextCursor", "pendingCount"}` | `401`, `403` |
| POST | `/api/admin/reviews/:id/publish` | staff, CSRF | `{"version": n}` | `200` review | `409 version_conflict` (edited since the moderator opened it), `409 already_moderated` |
| POST | `/api/admin/reviews/:id/reject` | staff, CSRF | `{"version": n, "reason": "spam"\|...}` | `200` review | as publish, `422 validation_error` |

The text is plain text. The service normalises it to NFC, strips control characters except `\n`, collapses more than two blank lines, and stores it; React renders it as text, never as HTML. `flags` are set by regexes for URLs, e-mail addresses and phone numbers (`phonenumbers.PhoneNumberMatcher` with the author's country); the review is still accepted.

`locale` defaults to the viewer's resolved locale (17/03) and must be in `ENABLED_LOCALES` or be a language the catalog has translations for; the `lang` filter compares the language subtag (`locale = %s OR locale LIKE %s || '-%%'`).

Pagination is keyset on PostgreSQL (conventions section 9): `newest` → `[id]`, `helpful` → `[helpful_count, id]`, `rating_desc` / `rating_asc` → `[rating, id]`, each with `id` as the tie-breaker and a partial index above. The cursor also carries a hash of the filters; a cursor used with other filters is `400 invalid_cursor`.

The first page of the default view (`sort=newest`, no filters) is cached in `valkey-cache` as `cache:v1:reviews:<sha256(productId + lang + locale)>` for 60 s; the `mine` and `byMe` parts are added after the cache read, per viewer.

Rate limiting (12): new rule `('/api/reviews', 0, 60, 60, 'fixed')` for votes and author edits; the review list and create live under `/api/products` and use its rule. The per-user write cap (create + edit) is 10 per UTC day via `review_writes:<userId>:<YYYYMMDD>`.

## 5. Flows

### Write and moderate

```mermaid
sequenceDiagram
  autonumber
  participant B as Shopper
  participant API as api
  participant PG as PostgreSQL
  participant V as valkey-state
  participant S as Staff console
  participant P as projector
  participant N as notify (jobs)
  B->>API: POST /api/products/:id/reviews {rating 4, body}
  API->>V: INCREX review_writes:<u>:<d> EX 86400 ENX UBOUND 10
  API->>PG: INSERT reviews (pending, verified from delivered orders), outbox review.created, COMMIT
  API-->>B: 201 pending
  S->>API: POST /api/admin/reviews/:id/publish {version}
  API->>PG: lock stats row, UPDATE reviews SET status published, recompute stats, outbox rating.changed + review.published, COMMIT
  P->>V: XREADGROUP projector ... events:rating
  P->>PG: SELECT stats, seed ratings, top 10 published reviews
  P->>V: EVALSHA project_ratings KEYS product:<p> reviews_top:<p>
  N->>V: XREADGROUP notify ... events:review
  N->>PG: INSERT notifications (review.published)
  N->>V: XADD notifications:<u> ..., PUBLISH notify:<u>
```

### States

```mermaid
stateDiagram-v2
  [*] --> pending: create
  pending --> published: staff publish
  pending --> rejected: staff reject
  published --> pending: author edits
  rejected --> pending: author edits
  pending --> [*]: author deletes
  published --> [*]: author deletes / account deleted
  rejected --> [*]: author deletes
```

### Verified purchase after the fact

Consumer group `reviews` on `events:order` (projector process) handles `order.delivered`: `UPDATE shop.reviews r SET verified_purchase = true FROM shop.order_items oi WHERE oi.order_id = %s AND r.product_id = oi.product_id AND r.user_id = %s AND NOT r.verified_purchase`; for published reviews this also recomputes the product's `reviews_top` by emitting `rating.changed` (stats row touched in the same transaction). Idempotent by its `WHERE`; no dedupe key needed.

## 6. Consistency, concurrency and failure modes

| Failure or race | Behaviour |
|-----------------|-----------|
| Two moderators publish reviews of the same product at once | Stats row lock serialises them; both outbox rows carry increasing versions; the projector's version guard keeps the latest |
| Moderator publishes a review the author edited a second ago | `version` in the request no longer matches: `409 version_conflict`; the console reloads the review |
| Two requests create a review for the same product | Unique constraint: one `201`, one `409 review_exists` |
| Rating event arrives before the product document exists | `project_ratings.lua` returns `0`; the product projection reads the stats and includes ratings |
| Product and rating projections race | `project_product.lua` keeps the newer `ratingsVersion` (section 3) |
| `valkey-state` down | Votes and the write cap fail: votes `503 dependency_unavailable`; review create fails closed (`503`), because the cap can't be checked. Reading reviews works from PostgreSQL; the summary falls back to the stats row |
| PostgreSQL down | Writes `503`; the product page shows the summary from the read model and `reviews_top` items as "Top reviews", with no paging |
| Roll-up dies after `SPOP` | Those reviews keep an old `helpful_count` until they get a new vote or the nightly `--full` run |
| Duplicate `rating.changed` | Version guard returns `0` |
| Review deleted while a vote is in flight | The vote checks the review in PostgreSQL first (`404`); a vote that lands after the delete leaves a set that the delete job removes again after 60 s (`jobs:delayed`) |

## 7. Security

- Only the author edits or deletes; only staff (`admin`, `support`) moderate; `support` can't delete, nobody can edit someone else's text (moderation is publish or reject, never rewrite).
- A review of a product the user can't see (`draft`, `archived`) is `404 product_not_found`. Existing reviews of an archived product stay in PostgreSQL and are hidden.
- Plain text only; React escapes it; no Markdown, no links rendered as anchors. `body` is never logged (only its length and `flags`).
- The author's display name is first name plus an initial; no e-mail, no country, no avatar in v1.
- Abuse: daily write cap, rate-limit rule, signed-in votes only, no vote on your own review, and moderation before anything is visible. Staff see how many other reviews the author wrote in the last 24 h.
- Staff endpoints need the staff session and CSRF of feature 18; `moderated_by` records the uid.
- Privacy: export (17/08) adds `reviews` (all statuses, with `rejectReason`) and `helpfulVotes` (the review IDs in `user_review_votes:<userId>`). Account deletion deletes the user's reviews in the deletion transaction, with a stats recompute and `rating.changed` per affected product; the `privacy` consumer then runs `SMEMBERS user_review_votes:<u>`, `review_vote.lua ... remove` for each, and `DEL user_review_votes:<u>`, plus `DEL review_helpful:<r>` for each deleted review and `SADD review_votes:dirty` for the touched ones. Rejected reviews are kept 90 days for appeals, then purged by `pii-purge`.

## 8. Observability

- Metrics: `reviews_written_total{action="create|edit|delete"}`, `reviews_moderated_total{result="published|rejected",reason}`, `reviews_pending` (gauge, from `count(*) WHERE status='pending'` in the business collector of 08), `reviews_pending_oldest_seconds`, `review_votes_total{action}`, `review_rollup_runs_total{result}`, `rating_projections_total{result="written|stale|missing"}`.
- Logs: `review.created` (`reviewId`, `productId`, `rating`, `bodyLength`, `flags`), `review.moderated` (`reviewId`, `result`, `reason`, staff uid hash), `review.rollup` (`reviews`, `products`). Never the text, never the author's name.
- Traces: spans `reviews.write`, `reviews.moderate`, `reviews.stats_recompute`, `projector.ratings`.
- Alert: `reviews_pending_oldest_seconds > 172800` (a review waiting more than two days).

## 9. Test plan (TDD)

1. Unit `test_blended_ratings`: seed only; reviews only; both (`4.80 × 2183 + one 1-star` → `4.80`, count 2184); zero of both → `0`; rounding half up at the second decimal.
2. Unit `test_review_text_normalisation` and `test_flags_detect_link_email_phone` (Hypothesis: output never contains control characters other than `\n`, never longer than the input).
3. Unit `test_review_cursor_round_trip` and `test_cursor_with_other_filters_is_invalid`.
4. Migration `test_reviews_schema_constraints`: one review per user and product; `published` without `published_at` refused; `rejected` without a reason refused; histogram of length 4 refused; `rating_sum` above `5 × count` refused.
5. Integration (PG) `test_rating_stats.py`: `test_publish_recomputes_stats_and_writes_outbox`, `test_concurrent_publishes_on_one_product_give_correct_counts` (20 threads), `test_edit_of_published_review_goes_back_to_pending_and_leaves_stats`, `test_delete_published_review_updates_stats`.
6. Integration (Valkey) `test_project_ratings.py`: `test_publish_updates_product_ratings_in_read_model`, `test_stale_rating_event_is_ignored`, `test_missing_product_document_is_skipped`, `test_product_projection_keeps_newer_ratings`, `test_min_rating_filter_follows_published_reviews` (`FT.SEARCH idx:products "@rating:[4.5 +inf]"` before and after a 1-star review on a product with no seed ratings).
7. Integration `test_review_vote.py`: `test_vote_twice_counts_once`, `test_unvote`, `test_author_cannot_vote_own_review`, `test_vote_on_pending_review_is_404`, `test_rollup_writes_helpful_count_and_reorders_top`, `test_full_rollup_repairs_lost_dirty_marks`.
8. Contract `test_reviews_api.py`: every row of the API table, including `409 review_exists`, `403 not_author`, `409 version_conflict`, `429 review_limit` at the 11th write, `test_pages_cover_all_reviews_once_for_each_sort` (37 reviews, page size 10, four sorts, ties on rating and helpful count), `test_lang_filter_matches_language_subtag` (`es` matches `es` and `es-MX`, not `et`), `test_mine_is_returned_while_pending`.
9. Integration `test_verified_purchase.py`: `test_verified_only_after_delivery`, `test_delivery_after_review_sets_badge` (`order.delivered` consumed by the `reviews` group).
10. Integration (privacy) `test_export_contains_reviews`, `test_deletion_removes_reviews_and_votes_and_updates_ratings`.
11. Contract (agent) `test_get_reviews_tool_returns_summary_and_viewer_language_first`: three published reviews in `en`, `es`, `de` and an `es` viewer → the `es` review first, then by helpful count; at most 5 returned, each `body` cut to 600 characters.
12. Contract (staff) `test_support_role_can_moderate`, `test_customer_session_is_403_on_admin_reviews`.
13. Frontend `reviews.contract.test.js` (mock and API adapters), `ReviewsTab.test.jsx` (summary bars from the histogram, sort and language controls, "Load more" follows `nextCursor`, own pending review shown with a "Waiting for review" label, helpful toggle, verified badge), `ReviewForm.test.jsx` (stars required, 5000-character limit, server `422` details mapped to fields), `ReviewQueue.test.jsx` (publish and reject with reason; `409 version_conflict` reloads).

## 10. Issue breakdown

- [`22-reviews/01`](../../issues/22-reviews/01-schema-and-write-api.md) Reviews schema, write, edit, delete, verified purchase, write cap
- [`22-reviews/02`](../../issues/22-reviews/02-moderation-and-rating-projection.md) Moderation API, rating stats, `rating.changed` projection into the product read model and `reviews_top`
- [`22-reviews/03`](../../issues/22-reviews/03-review-list-and-helpful-votes.md) Review list with keyset sorts, helpful votes and the roll-up
- [`22-reviews/04`](../../issues/22-reviews/04-privacy-notifications-agent.md) Privacy hooks, author notifications and the agent's `get_reviews` tool
- [`22-reviews/05`](../../issues/22-reviews/05-product-page-reviews.md) Reviews on the product page and "My reviews"
- [`22-reviews/06`](../../issues/22-reviews/06-staff-moderation-screen.md) Staff moderation screen

## 11. Open questions

1. Should a published review stay visible while its edit waits for moderation (show the last published text)? v1 hides it, which is simpler and avoids showing text the author withdrew; it means an edit makes the review disappear for a while.
2. Should the seeded synthetic ratings be removed once real reviews exist? v1 keeps the blend so the demo catalog keeps its numbers; a real shop sets `products.rating_count = 0` at seed time.
