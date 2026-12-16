---
title: "[Storefront] Reviews tab on the product page, review form and My reviews, on the reviews adapter"
labels: [frontend, feature:reviews, tdd]
milestone: "M6 Complete shop"
depends_on: ["22-reviews/03-review-list-and-helpful-votes", "19-storefront-api/01-api-client-and-auth", "19-storefront-api/02-catalog-and-search"]
estimate: 3
start: 2027-09-23
due: 2027-09-27
---
## Context

[Feature 22](../../design/features/22-reviews.md) section 4. `ProductDetailsView.jsx` has a `reviews` tab that says written reviews aren't part of the demo. This issue adds a `reviews` adapter (mock and API, [feature 19](../../design/features/19-storefront-api.md) pattern) and the components.

## Tests to write first (red)

- [ ] `adapters/reviews.contract.test.js` (mock and API): `list`, `create`, `update`, `remove`, `vote`, `unvote`, `mine`; `409 review_exists`, `429 review_limit` and `422` details map to the same error codes in both.
- [ ] `ReviewsTab.test.jsx`: summary bars from `histogram`, average and count; sort and language controls; "Load more" follows `nextCursor`; verified badge; own pending review labelled "Waiting for review"; helpful toggle updates the count and `byMe`.
- [ ] `ReviewForm.test.jsx`: stars required; 120 and 5000 character counters; server `422` details shown next to the fields; signed-out users are sent to `/account?next=`.
- [ ] `MyReviews.test.jsx` on the profile page: status and reject reason per review; edit and delete.
- [ ] Review text is rendered as text: a body with `<img onerror>` shows literally.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/reviews.js`, `components/ReviewsTab.jsx`, `ReviewForm.jsx`, `MyReviews.jsx`; mock adapter keeps reviews in `localStorage` and publishes immediately.

## Acceptance criteria

- [ ] On the product page a shopper reads, sorts and filters reviews, writes one, sees it as pending, and votes on others.

## Out of scope

Review photos.
