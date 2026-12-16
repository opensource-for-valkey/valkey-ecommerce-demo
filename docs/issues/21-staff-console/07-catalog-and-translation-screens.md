---
title: "[Staff] Catalog screens: product list with drafts, create and edit with If-Match, images by presigned upload, translation approval queue"
labels: [frontend, feature:staff-console, feature:catalog, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/01-staff-shell", "21-staff-console/04-staff-list-endpoints", "02-catalog/05-product-images", "17-global-commerce/12-launch-configuration"]
estimate: 4
start: 2027-09-13
due: 2027-09-16
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 4.2 and 4.3. Staff edit products through the existing `POST` and `PATCH /api/products` (02) as admin, so `vendorId` is required on create and `If-Match` is sent on every edit. Prices are entered in major units and sent as minor units of the catalog currency (exponent from `GET /api/config`); per-currency overrides and translations for `ENABLED_LOCALES` use the `prices` and `translations` maps (`null` deletes). Images use the presigned upload of 02/05 (`PUT` straight to the bucket, then confirm). The translation queue lists machine-translated text next to the source and approves it (`POST /api/admin/translations/<productId>/<locale>/approve`) or edits it.

## Tests to write first (red)

- [ ] `ProductList.test.jsx`: filters (status, vendor, category, SKU prefix) map to `GET /api/staff/products`; cursor "Load more".
- [ ] `ProductForm.test.jsx`: major-to-minor conversion for INR (2), JPY (0) and KWD (3) exponents; `compareAt <= amount` blocked before submit and server `400 validation_error` details shown per field; `vendorId` required on create; `409 version_conflict` shows the server's version and lets the user reload.
- [ ] `ProductForm.translations.test.jsx`: only `ENABLED_LOCALES` other than `defaultLocale` are offered; clearing a translation sends `null`.
- [ ] `ImageUpload.test.jsx`: refuses files over 5 MB and other types before requesting a URL; sends the returned `Content-Type` header on `PUT`; confirm errors `upload_mismatch` and `upload_missing` shown.
- [ ] `TranslationQueue.test.jsx`: approve removes the row; edit sends `PATCH /api/products/:id` with `translations`; hidden actions without `catalog.write`.

## Implementation (green)

- [ ] `src/staff/screens/catalog/*`, `src/staff/screens/translations/*`; money input component using the currency exponent.
- [ ] Register routes with `catalog.read` and `catalog.write`.

## Acceptance criteria

- [ ] A merchandiser creates a draft product with an image, activates it, and it appears in the shop and in search within 2 s.

## Out of scope

Stock editing, vendor and category management, bulk import.
