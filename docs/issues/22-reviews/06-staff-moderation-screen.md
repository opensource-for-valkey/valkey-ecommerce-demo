---
title: "[Staff] Review moderation queue: pending reviews with flags, publish and reject with a reason"
labels: [frontend, feature:reviews, tdd]
milestone: "M6 Complete shop"
depends_on: ["22-reviews/02-moderation-and-rating-projection", "21-staff-console/01-staff-shell"]
estimate: 2
start: 2027-10-06
due: 2027-10-07
---
## Context

[Feature 22](../../design/features/22-reviews.md) sections 4 and 7. A page `/staff/reviews` in the staff console shell, for roles `admin` and `support`.

## Tests to write first (red)

- [ ] `ReviewQueue.test.jsx`: lists pending reviews oldest first with product card, rating, text, flags (`link`, `email`, `phone` highlighted) and the author's review count in 24 h; filter by flag; "Load more" by cursor; pending count in the navigation.
- [ ] Publish sends the review's `version`; `409 version_conflict` reloads the review and shows "This review changed"; `409 already_moderated` removes it from the queue.
- [ ] Reject requires a reason from the fixed list.
- [ ] Keyboard: `p` publishes, `r` opens the reject reasons, `j`/`k` move.

## Implementation (green)

- [ ] `src/staff/pages/ReviewQueue.jsx` on the staff API client of 21-staff-console/01.

## Acceptance criteria

- [ ] A support user clears a queue of 20 reviews without a mouse.

## Out of scope

Bulk moderation and appeal handling.
