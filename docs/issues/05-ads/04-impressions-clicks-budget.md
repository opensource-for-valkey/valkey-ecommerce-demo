---
title: "[Ads] Impression and click endpoints: frequency cap, cost per click, daily budget"
labels: [backend, feature:ads, valkey, security, tdd]
milestone: "M3 Search and discovery"
depends_on: ["05-ads/03-ad-selection"]
---
## Context

`05-ads.md` sections 1, 3 and 6. `POST /api/ads/:adId/impression` (token at most 5 minutes old) runs `ad_impression.lua`: one impression per token, `INCREX ad_freq ... EX 86400 ENX UBOUND 3`, `INCREX ad_impressions ... EX 172800 ENX`. `POST /api/ads/:adId/click` (token at most 30 minutes old) runs `ad_click.lua`: requires a recorded impression, one click per token, charges the token's price with `INCREX ad_spend ... BYINT <price> UBOUND <dailyBudget> EX 172800 ENX`. For `BYINT` the second reply element is the applied increment, not 1.

## Tests to write first (red)

- [ ] `test_impression_and_click_counters`.
- [ ] `test_repeat_token_is_not_counted` (impression and click).
- [ ] `test_click_without_impression_is_409` (`impression_required`).
- [ ] `test_invalid_token_is_400`: forged, other ad, other viewer, older than the limit.
- [ ] `test_viewer_sees_an_ad_at_most_3_times_a_day`: after 3 recorded impressions the next `GET /api/ads` skips the ad for that viewer only; `ad_freq` TTL is 86400 after the first impression.
- [ ] `test_ad_stops_serving_when_budget_exhausted`.
- [ ] Concurrency: `test_spend_never_exceeds_budget_under_concurrency`: 50 threads, price 5, budget 120: spend 120, 24 clicks charged, 50 clicks counted.
- [ ] `test_click_response_returns_stored_target_url` (never a request value).
- [ ] Contract: both endpoints, including `recorded: false` for repeats.

## Implementation (green)

- [ ] `platform/scripts/ad_impression.lua`, `platform/scripts/ad_click.lua` with `Script` wrappers.
- [ ] `ad_token:<nonce>` hash (30 min TTL), as in the `conventions.md` key registry.
- [ ] Routes in `features/ads/api.py`; the `/api/ads` rate-limit rule (60 anonymous, 120 authenticated per minute) is seeded by feature 12; a limited request gets `429 rate_limit_exceeded`.
- [ ] Metrics `ad_impressions_total{result}`, `ad_clicks_total{result}`, `ad_spend_amount_total`.

## Acceptance criteria

- [ ] Spend never exceeds `dailyBudget` for any ad and day in the concurrency test.

## Out of scope

- Fraud scoring, invalid-click refunds.
