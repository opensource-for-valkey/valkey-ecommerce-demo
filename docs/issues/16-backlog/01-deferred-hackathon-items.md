---
title: "[Backlog] Items deferred in v1: image search, review text, ad segments, country trending, ad country targeting"
labels: [backlog, tdd]
milestone: "M5 Insights and AI"
depends_on: []
estimate: 1
---
## Context

Three HACKATHON.md items are deliberate v1 decisions, recorded here so they stay tracked:

1. `POST /api/search/by-image` returns `501 not_implemented` in v1. The v2 design (CLIP model, second vector field) is in [07-vector-search section 4.1](../../design/features/07-vector-search.md).
2. ~~The agent tool `get_reviews` has no data.~~ Done by [feature 22](../../design/features/22-reviews.md) (reviews table, moderation, `reviews_top:<productId>`).
3. Per-country trending (`trending:country:<CC>:...`): a 1,000-member bucket takes about 90 KB, roughly 4.4 MB per country across the live buckets, and events would need a country field (feature 04).
4. Ad targeting by country (`ads.target_countries`) and translated ad creatives (`ad_translations`): schema proposals are in 05-ads section 11.
5. Ad targeting by "user segments" (Challenge 5): v1 targets categories, keywords and the viewer's top affinity categories; segment definitions are not designed.

## Tests to write first (red)

- [ ] For each item picked up: a design note in its feature document, then the tests that document lists.

## Implementation (green)

- [ ] Split into one issue per item when prioritised.

## Acceptance criteria

- [ ] Each item is either designed and split into issues, or closed with a written reason.

## Out of scope

Anything else not listed in HACKATHON.md.
