---
title: "[Screens] Sponsored ad slots: GET /api/ads per page context, impression when seen, single-use click"
labels: [frontend, feature:storefront-screens, tdd, security]
milestone: "M6 Complete shop"
depends_on: ["19-storefront-api/02-catalog-and-search", "05-ads/03-ad-selection", "05-ads/04-impressions-clicks-budget", "17-global-commerce/09-frontend-global"]
estimate: 3
start: 2027-09-01
due: 2027-09-03
---
## Context

[Feature 20](../../design/features/20-storefront-screens.md) sections 5.2 and 7, [feature 05](../../design/features/05-ads.md) sections 4 and 5. An `AdSlot` asks `GET /api/ads?context=home|category|product|search&value=...` for each page view, reports one impression per token when the slot has been at least 50% visible for 1 s, and on click calls `POST /api/ads/:adId/click` and follows the returned `targetUrl` only if it is a same-site path. Caps and budgets are the server's; the client never reuses ads across page views.

## Tests to write first (red)

- [ ] `adapters/ads.contract.test.js` (mock and API): `select(context, value, slots)`, `impression(adId, token)`, `click(adId, token)`; the mock selects nothing and never reports.
- [ ] `AdSlot.test.jsx` with a fake `IntersectionObserver` and fake timers:
  - [ ] `test_impression_sent_once_after_one_second_half_visible`: none at 40% or after 900 ms; exactly one after 1 s at 50%, even if the slot scrolls out and back in.
  - [ ] `test_click_waits_for_impression`: a click during the impression request sends the click after it resolves.
  - [ ] `test_click_after_impression_and_same_site_only`: `targetUrl` `/shop?sale=chairs` navigates; `//evil.example/x` and `/\evil.example` do not.
  - [ ] `test_impression_required_navigates_without_second_click`: `409 impression_required` follows the selection's `targetUrl` and sends no further call.
  - [ ] `test_invalid_token_drops_ad_without_retry`: `400 invalid_ad_token` removes the ad; a network error retries once after 2 s.
  - [ ] `test_slot_refetches_on_navigation` and `test_empty_slot_has_no_height`.
  - [ ] `test_slot_is_labelled_sponsored` in `en` and `es`.
- [ ] `test_ad_token_never_stored`: no token in `localStorage`, `sessionStorage` or the URL.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/ads.js`; `src/components/ads/AdSlot.jsx` with `useSeenOnce(ref, {threshold: 0.5, ms: 1000})`.
- [ ] Slots: home (`context=home`, one in `PromotionalOne`), category listing (`context=category&value=<categoryId>`), search results (`context=search&value=<q>`), product page (`context=product&value=<productId>`), `slots=1` each.

## Acceptance criteria

- [ ] Against the dev stack with one seeded active ad, seeing and clicking it once shows one impression and one click in `GET /api/ads/:adId/stats` for today.

## Out of scope

Ad creation and stats screens (vendor UI); house ads in mock mode (feature 20 open question 2).
