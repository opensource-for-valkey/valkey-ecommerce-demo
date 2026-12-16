---
title: "[Storefront] Trending leaderboard from /api/trending with view events, and the end-to-end Playwright test"
labels: [frontend, feature:storefront, tdd, ci]
milestone: "M4 Checkout and delivery"
depends_on: ["19-storefront-api/02-catalog-and-search", "19-storefront-api/05-delivery-tracking-sse", "04-trending/03-trending-read-api", "04-trending/01-interaction-events-api", "15-ci-cd/01-ci-workflow"]
estimate: 2
start: 2027-05-20
due: 2027-05-21
---
## Context

[Feature 19](../../design/features/19-storefront-api.md). `helper/leaderboard.js` simulates the 5-minute bucket sorted sets in memory. In API mode the leaderboard polls `GET /api/trending?window=1h|6h|24h` every 10 s and product pages send `POST /api/events/view`. The end-to-end test proves the whole storefront works against the real stack.

## Tests to write first (red)

- [ ] `adapters/trending.contract.test.js` (mock and API): `top(window, n)` returns `[{productId, score, product}]` sorted by score.
- [ ] `TrendingLeaderboard.test.jsx`: windows switch the request; "Live traffic" is hidden in API mode; the Valkey panel shows the commands from the API response's `debug` block only when it is present.
- [ ] `ProductDetailsView.test.jsx`: one `POST /api/events/view` per product page view, not per re-render.
- [ ] Playwright `e2e/shop.spec.ts` (CI job with the compose stack): register → search `chair` → add to cart → checkout with the test payment provider → order in history → tracking marker moves → sign out.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/trending.js`; view events from `ProductDetailsView`.
- [ ] CI job `e2e` in `ci.yml` (`docker compose up --wait`, seed, `npx playwright test`).

## Acceptance criteria

- [ ] Viewing a product five times moves it up the 1 h leaderboard within 10 s.
- [ ] The e2e job passes on `main` and runs on every pull request that touches `frontend/` or `backend/`.

## Out of scope

Visual regression tests.
