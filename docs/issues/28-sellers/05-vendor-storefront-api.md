---
title: "[Sellers] Public vendor pages on the API: GET /api/vendors, /api/vendors/:id, vendor pages off the static JSON"
labels: [backend, frontend, feature:sellers, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["28-sellers/02-approval-and-vendor-creation", "02-catalog/02-catalog-read-api", "19-storefront-api/02-catalog-and-search"]
estimate: 3
start: 2027-10-01
due: 2027-10-05
---
## Context

[Feature 28](../../design/features/28-sellers.md) section 4. `VendorPage.jsx`, `VendorTwoPage.jsx`, `VendorDetailsPage.jsx` and `VendorTwoDetailsPage.jsx` read `public/data/catalog/vendors.json`. In API mode they use `GET /api/vendors` (PostgreSQL keyset on `name, id`, active vendors, cached 60 s in `cache:v1:vendors:<hash>`), `GET /api/vendors/:id` (`vendor:<uuid>` read model, by ID or slug) and the existing `GET /api/vendors/:id/products`.

## Tests to write first (red)

- [ ] Integration `test_vendor_list_shows_active_vendors_only` (suspended and archived hidden), filter `?country=`, keyset cursor stable.
- [ ] Integration `test_vendor_detail_by_slug_and_id`; suspended → `404`.
- [ ] Contract `test_vendor_detail_has_no_email_or_phone`.
- [ ] Integration `test_vendor_list_is_cached_60s`; losing `valkey-cache` only costs latency.
- [ ] Frontend `adapters/vendors.contract.test.js` against the mock and API adapters; `VendorPage.test.jsx` renders the list and pagination from the adapter.

## Implementation (green)

- [ ] `features/catalog/vendors_api.py` (list, detail); slug lookup through `vendors.slug` then `vendor:<uuid>`.
- [ ] `src/api/adapters/{mock,api}/vendors.js`; vendor pages use the adapter; `VITE_API_MODE=mock` keeps the JSON.

## Acceptance criteria

- [ ] A newly approved vendor appears on `/vendor` within a minute and its page lists its active products.

## Out of scope

Vendor reviews and ratings input (feature 22 owns product reviews).
