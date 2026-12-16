---
title: "[Staff] Dashboard and observability screens: live KPIs, revenue per currency, health, top errors, log search, trace waterfall"
labels: [frontend, feature:staff-console, observability, tdd]
milestone: "M6 Complete shop"
depends_on: ["21-staff-console/01-staff-shell", "08-analytics/04-orders-index-and-analytics-api", "09-observability/05-admin-endpoints-and-health", "04-trending/04-sales-leaderboards"]
estimate: 3
start: 2027-09-20
due: 2027-09-22
---
## Context

[Feature 21](../../design/features/21-staff-console.md) section 4.3. `/staff` shows `GET /api/analytics/dashboard` (polled every 2 s while the tab is visible, feature 08's "< 5 s" requirement), revenue per hour in `REPORTING_CURRENCY` with a currency picker (`?currency=`; amounts of different currencies are never added), orders per minute, active users (labelled approximate), cart abandonment, and the vendor leaderboard. `/staff/observability` shows health, stream backlog (`lag + pending`), hot keys, top errors, log search (admins) and a trace waterfall. Charts are small inline SVG components; no chart library is added.

## Tests to write first (red)

- [ ] `Dashboard.test.jsx`: renders KPIs from a recorded response; polls every 2 s; stops polling when `document.visibilityState` is `hidden` and on unmount; a failed poll keeps the last values with a "stale since" label.
- [ ] `RevenueChart.test.jsx`: switching currency refetches with `?currency=`; amounts formatted with `formatMoney` (17/09); `range_too_large` shows the allowed range.
- [ ] `Health.test.jsx`: `degraded` and `down` states; backlog shown as `lag + pending` per group.
- [ ] `TopErrors.test.jsx`: "Open trace" links to `/staff/observability/traces/<lastTraceId>`; `details: "unavailable"` shows that stacks are missing.
- [ ] `LogSearch.test.jsx`: hidden without `observability.logs`; `source: "buffer"` shows the fallback notice; filters map to query params.
- [ ] `TraceWaterfall.test.jsx`: spans nested by parent and positioned by start and duration; `404 trace_not_found` explains the 1 h retention.

## Implementation (green)

- [ ] `src/staff/screens/dashboard/*`, `src/staff/screens/observability/*`, `src/staff/components/{Sparkline,BarSeries,Waterfall}.jsx`.
- [ ] Register routes with permissions `analytics.read`, `observability.read`, `observability.logs`.

## Acceptance criteria

- [ ] A confirmed order appears on the open dashboard within 5 s.

## Out of scope

Grafana embedding, alert management.
