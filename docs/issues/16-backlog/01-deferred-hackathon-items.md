---
title: "[Backlog] HACKATHON items deferred in v1: image search, review text, ad user segments"
labels: [backlog, tdd]
milestone: "M5 Insights and AI"
depends_on: []
---
## Context

Three HACKATHON.md items are deliberate v1 decisions, recorded here so they stay tracked:

1. `POST /api/search/by-image` returns `501 not_implemented` in v1. The v2 design (CLIP model, second vector field) is in [07-vector-search section 4.1](../../design/features/07-vector-search.md).
2. The agent tool `get_reviews` (Challenge 14) has no data: the schema has ratings but no review text. Needs a `reviews` table, moderation and a projection.
3. Ad targeting by "user segments" (Challenge 5): v1 targets categories, keywords and the viewer's top affinity categories; segment definitions are not designed.

## Tests to write first (red)

- [ ] For each item picked up: a design note in its feature document, then the tests that document lists.

## Implementation (green)

- [ ] Split into one issue per item when prioritised.

## Acceptance criteria

- [ ] Each item is either designed and split into issues, or closed with a written reason.

## Out of scope

Anything else not listed in HACKATHON.md.
