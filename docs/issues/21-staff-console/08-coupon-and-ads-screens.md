---
title: "[Staff] Coupon and ads screens: coupon list, create and edit with frozen terms, all-vendor ads with status changes and stats chart"
labels: [frontend, feature:staff-console, feature:cart-coupons, feature:ads, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/01-staff-shell", "21-staff-console/03-coupon-admin-api", "21-staff-console/04-staff-list-endpoints", "05-ads/05-rollup-and-stats"]
estimate: 3
start: 2027-08-18
due: 2027-08-20
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 4.1 and 4.3. Coupons use `/api/staff/coupons` (issue 03); fields frozen by `409 coupon_in_use` are shown read-only with the reason ("used 12 times"). Ads use `GET /api/staff/ads`, the existing `PATCH /api/ads/:adId` status transitions and `GET /api/ads/:adId/stats` (05), shown as a daily chart of impressions, clicks, CTR and spend in the ad's currency.

## Tests to write first (red)

- [ ] `CouponList.test.jsx`: `active` filter and code prefix search; `usesNow` and `usedCount` both shown, `usesNow: null` shows "live count unavailable".
- [ ] `CouponForm.test.jsx`: code upper-cased as typed; `percentage` limits 1 to 100; money inputs in the coupon currency; leaf-category picker; `If-Match` sent; `409 coupon_in_use` turns the frozen fields read-only with `details.usedCount`; `409 usage_limit_below_used` shown on the field.
- [ ] `AdsList.test.jsx`: allowed transitions only (`draft → active`, `active ↔ paused`, any → `archived`); `409 invalid_transition` shown; hidden actions without `ads.manage`.
- [ ] `AdStats.test.jsx`: range at most 90 days; CTR formatted as a percent; spend with `formatMoney` in the ad currency.

## Implementation (green)

- [ ] `src/staff/screens/coupons/*`, `src/staff/screens/ads/*`.
- [ ] Register routes with `coupons.read`, `coupons.write`, `ads.read`, `ads.manage`.

## Acceptance criteria

- [ ] A merchandiser creates a coupon, a shopper applies it, and after deactivation the shopper's next apply is refused.

## Out of scope

Creating ads on behalf of a vendor from the console (the API allows it; the screen is a later issue).
