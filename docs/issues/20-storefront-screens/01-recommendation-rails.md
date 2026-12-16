---
title: "[Screens] Recommendation rails: recommended for you, recently viewed, trending for you, similar products"
labels: [frontend, feature:storefront-screens, tdd]
milestone: "M6 Complete shop"
depends_on: ["19-storefront-api/02-catalog-and-search", "19-storefront-api/06-trending-and-e2e", "13-recommendations/03-recently-viewed-and-trending-for-you", "13-recommendations/04-personalized-feed", "13-recommendations/06-similar-products", "17-global-commerce/09-frontend-global"]
estimate: 3
start: 2027-09-01
due: 2027-09-03
---
## Context

[Feature 20](../../design/features/20-storefront-screens.md) sections 4 and 5.1, [feature 13](../../design/features/13-recommendations.md) section 4. `RecommendedOne.jsx` and `RecentlyViewedOne.jsx` show fixed slices of the static catalog. In API mode one `RecommendationRail` component reads `/api/recommendations/personalized`, `/recently-viewed`, `/trending-for-you` and `/similar/:productId`, in the viewer's currency and locale. Rails send no events: the product page's single `POST /api/events/view` (19/06) feeds them.

## Tests to write first (red)

- [ ] `adapters/recs.contract.test.js` (mock and API): `personalized({productId, categoryId, limit})`, `recentlyViewed(limit)`, `trendingForYou(window, limit)`, `similar(productId, limit)` return `{personalized, items: [{productId, name, slug, price: {amount, currency}, image, source}]}`; the mock returns `personalized: false` and an empty recently-viewed list.
- [ ] `RecommendationRail.test.jsx`: each `kind` calls its endpoint once per mount; at most 12 cards.
- [ ] `test_rail_hidden_when_degraded`: `items: []`, `degraded: true` or a `503` render nothing and no error banner.
- [ ] `test_rail_refetches_on_currency_locale_or_consent_change`.
- [ ] `test_recently_viewed_hidden_without_consent`: `personalized: false` with `items: []` renders nothing; no viewing history is written to `localStorage` or `sessionStorage`.
- [ ] `test_personalised_caption_and_consent_link`: "Based on your activity" only when `personalized` is true; otherwise a link that reopens the consent banner of 17/09.
- [ ] `test_copurchase_items_tagged_bought_together` on the product page rail.
- [ ] `test_rails_send_no_view_events`: rendering a product page with two rails sends exactly one `POST /api/events/view` and no `POST /api/recommendations/events`.
- [ ] `test_out_of_stock_recently_viewed_marked`: `inStock: false` shows "Out of stock" and no add-to-cart button.
- [ ] `test_every_new_string_has_en_and_es` covers the rail titles.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/recs.js`; `src/components/recs/RecommendationRail.jsx` reusing the existing product card.
- [ ] Home pages: replace the fixed slices in `RecommendedOne.jsx` and `RecentlyViewedOne.jsx`; add "Trending for you" under `TrendingLeaderboard`. Product page: "Similar products" in `ProductDetailsView.jsx`.
- [ ] Strings in `src/i18n/en.json` and `es.json`.

## Acceptance criteria

- [ ] With personalization accepted, viewing three chairs and reloading the home page puts chairs in "Recommended for you" within 60 s (feed cache).
- [ ] With consent rejected, no rail says "Based on your activity" and "Recently viewed" is not shown.

## Out of scope

Recommendation e-mails; the "Recommended" tabs per category in `RecommendedOne` (one rail, no tabs).
