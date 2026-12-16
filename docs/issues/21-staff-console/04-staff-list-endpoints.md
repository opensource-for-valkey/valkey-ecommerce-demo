---
title: "[Staff] Staff lists: products with drafts, translation queue, ads, orders on idx:orders with PostgreSQL fallback, deliveries and online agents"
labels: [backend, feature:staff-console, valkey, search, postgres, api, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/02-staff-authz-and-audit", "02-catalog/04-product-writes", "17-global-commerce/12-launch-configuration", "05-ads/02-ad-projection-and-targeting-sets", "08-analytics/04-orders-index-and-analytics-api", "11-delivery/04-status-changes-and-read-model"]
estimate: 4
start: 2027-07-23
due: 2027-07-28
---
## Context

[Feature 21](../../design/features/21-staff-console.md) sections 3 (Valkey) and 4.1. The shopper APIs can't list what staff need: drafts and archived products are not in `idx:products`, the machine-translated queue has no endpoint, `GET /api/ads` is the ad server, and there is no order or delivery search. Orders come from `idx:orders` (feature 08) with `FT.AGGREGATE ... WITHCURSOR COUNT 50 MAXIDLE 60000` (GLIDE can't decode `FT.SEARCH ... WITHCURSOR`, conventions section 7) and the key as a tie-breaker; agents from `HGETALL agents:online` (field TTL 30 s) and `GEOPOS geo:agents`.

## Tests to write first (red)

- [ ] Contract `test_staff_products_lists_drafts_and_archived` with `status`, `vendorId`, `categoryId`, `q` (SKU or name prefix, `ILIKE` with escaped `%` and `_`), keyset cursor.
- [ ] Contract `test_staff_translations_queue`: `state=machine` lists `machine_translated = true` rows with the source name; `unsupported_locale` for a locale not in `ENABLED_LOCALES`.
- [ ] Contract `test_staff_ads_lists_all_vendors` with today's counters from `ad_impressions:<adId>:<YYYYMMDD>` (missing counter → 0).
- [ ] Integration `test_staff_orders_filters_and_cursor`: status, country, currency, `userId` (parsed with `parse_id`, escaped with `escape_tag`), time range; 120 orders paged by 50 without loss or duplicates when `createdAt` ties.
- [ ] Integration `test_staff_orders_cursor_expired_uses_offset_fallback` (cursor older than `MAXIDLE`).
- [ ] Integration `test_staff_orders_falls_back_to_postgres` (index dropped → `"source": "postgres"`, same items).
- [ ] Contract `test_staff_orders_list_has_no_pii` (no address, name, email or phone in any item).
- [ ] Contract `test_staff_deliveries_lists_stuck_first` (`created` with `stuckSeconds`, then active).
- [ ] Integration `test_agents_online_follows_field_ttl`: an agent whose `agents:online` field expired is `online: false` with no `lat`/`lng`.
- [ ] Contract: permission per route (`catalog.read`, `ads.read`, `orders.read`, `deliveries.read`) through the matrix test of issue 02.

## Implementation (green)

- [ ] `features/staff/lists.py`: PostgreSQL keyset queries (products, translations, ads, deliveries); `orders_search` with the search cursor format of conventions section 9 and the PostgreSQL fallback.
- [ ] `features/staff/agents.py`: agents from PostgreSQL joined with `agents:online` and `geo:agents` in one GLIDE batch (non-atomic).

## Acceptance criteria

- [ ] Every list answers within 300 ms for the seeded data (408 products, 1,000 orders).

## Out of scope

Exports to CSV, free-text order search by customer name or email (would put PII in an index).
