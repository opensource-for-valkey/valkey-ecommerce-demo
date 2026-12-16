---
title: "[Screens] End-to-end Playwright test of rails, ad slots, smart search, agent panel and notifications"
labels: [frontend, feature:storefront-screens, tdd, ci]
milestone: "M6 Complete shop"
depends_on: ["20-storefront-screens/01-recommendation-rails", "20-storefront-screens/02-sponsored-ad-slots", "20-storefront-screens/03-smart-search-and-more-like-this", "20-storefront-screens/04-agent-chat-panel", "20-storefront-screens/05-notification-bell", "19-storefront-api/06-trending-and-e2e"]
estimate: 2
start: 2027-10-05
due: 2027-10-06
---
## Context

[Feature 20](../../design/features/20-storefront-screens.md) section 9 item 8. Extends `e2e/shop.spec.ts` of 19/06 on the Docker Compose stack, with one seeded active ad and the mock LLM of feature 14.

## Tests to write first (red)

- [ ] `e2e/screens.spec.ts`: accept personalization → view three chairs → "Recommended for you" shows chairs.
- [ ] The seeded ad is seen and clicked once; `GET /api/ads/:adId/stats` (as admin) counts one impression and one click today.
- [ ] Smart search for `something comfy to sit on while reading` lists a chair or sofa first; "More like this" opens the neighbours page.
- [ ] Ask the agent "a desk lamp under 30 dollars", add a result to the cart, check out with the test provider; the bell shows "Order confirmed" in a second open tab without a reload.
- [ ] `npm run build` with `VITE_API_MODE=mock` hides the agent button and renders no empty ad slot.

## Implementation (green)

- [ ] Seed step for the e2e job: in the spec's `beforeAll`, an admin creates and activates one ad on the chairs category through `POST /api/ads` and `PATCH /api/ads/:adId`.

## Acceptance criteria

- [ ] The `e2e` job runs both specs on every pull request that touches `frontend/` or `backend/` and passes on `main`.

## Out of scope

Visual regression tests; load tests of the realtime process.
