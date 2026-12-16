---
title: "[Screens] Smart search mode on /shop with /api/search/semantic, and More like this from /api/products/:id/similar"
labels: [frontend, feature:storefront-screens, tdd, search]
milestone: "M6 Complete shop"
depends_on: ["19-storefront-api/02-catalog-and-search", "07-vector-search/02-semantic-search", "07-vector-search/03-similar-products", "07-vector-search/04-by-image-501-and-latency"]
estimate: 2
start: 2027-09-09
due: 2027-09-10
---
## Context

[Feature 20](../../design/features/20-storefront-screens.md) sections 4 and 6, [feature 07](../../design/features/07-vector-search.md) section 4. The search results page of 19/02 gets a "Keyword / Smart" toggle (`/shop?q=...&mode=semantic`). Smart results are a ranked shortlist (no paging, no total). Each result has "More like this", which opens `/shop?similarTo=product:<uuid>` backed by `GET /api/products/:id/similar?sameCategory=false`. Search by image returns `501` in v1, so there is no camera button.

## Tests to write first (red)

- [ ] `adapters/semantic.contract.test.js` (mock and API): `search({q, category, minPrice, maxPrice, limit})` returns `{mode, results}`; `similar(productId, {limit, sameCategory})` returns `{items}`; the mock returns keyword matches with `mode: "keyword"`.
- [ ] `SemanticResults.test.jsx`: the toggle keeps `q`, category and price filters (prices in the viewer's minor units); no "next page" control in smart mode.
- [ ] `test_semantic_503_falls_back_to_keyword`: `503 embedding_unavailable` shows the keyword results for the same query and the notice.
- [ ] `test_more_like_this_lists_neighbours`: the page title names the source product; the source is not in the list.
- [ ] `test_query_under_two_characters_stays_keyword`: `q` of one character never calls `/api/search/semantic`.
- [ ] `test_no_ui_calls_by_image`: no rendered element or adapter calls `/api/search/by-image`.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/semantic.js`; toggle and `SemanticResults.jsx` in `ShopSection.jsx`; "More like this" link on result cards.

## Acceptance criteria

- [ ] Smart search for `something comfy to sit on while reading` lists chairs or sofas first against the seeded catalog.

## Out of scope

Search by image (07 section 4.1); semantic suggestions in the header box.
