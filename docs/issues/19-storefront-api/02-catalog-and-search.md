---
title: "[Storefront] Catalog, category pages and header search from /api/products, /api/categories and /api/search"
labels: [frontend, feature:storefront, tdd, search]
milestone: "M3 Search and discovery"
depends_on: ["19-storefront-api/01-api-client-and-auth", "02-catalog/02-catalog-read-api", "02-catalog/03-listings-with-cursors", "06-full-text-search/03-search-endpoint", "06-full-text-search/05-suggest"]
estimate: 2
start: 2027-04-08
due: 2027-04-09
---
## Context

[Feature 19](../../design/features/19-storefront-api.md). `helper/catalog.js` loads `public/data/catalog/*.json`; the header search box does nothing. API mode reads products and categories from feature 02 and searches with feature 06; mock mode keeps the static files.

## Tests to write first (red)

- [ ] `adapters/catalog.contract.test.js` (mock and API): `listProducts({categoryId, sort, cursor})` returns cards with `{amount, currency}` prices and a `nextCursor`; `getProduct(id)`; `categories()` with breadcrumbs deepest first.
- [ ] `ShopSection.test.jsx`: paging follows `nextCursor`; sort by price keeps every product exactly once (no lost ties).
- [ ] `HeaderSearch.test.jsx`: typing calls `/api/search/suggest` after 200 ms debounce; Enter navigates to `/shop?q=`; results show facets from `/api/search/facets`.
- [ ] `test_static_fallback_when_api_down`: the catalog shows the static JSON and a banner.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/catalog.js`; `useCatalogProducts` and `useCatalogCategories` read through the adapter.
- [ ] Header search box and suggestions in `HeaderOne`, `HeaderTwo`, `HeaderThree`.

## Acceptance criteria

- [ ] Searching `chair` in API mode lists the same top results as `GET /api/search?q=chair`.

## Out of scope

Semantic search UI and agentic search UI (feature 20).
