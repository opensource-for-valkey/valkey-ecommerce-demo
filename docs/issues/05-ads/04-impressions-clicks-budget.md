---
title: "[Ads] Impression and click endpoints: frequency cap, cost per click, daily budget"
labels: [backend, feature:ads, valkey, security, tdd]
milestone: "M3 Search and discovery"
depends_on: ["05-ads/03-ad-selection", "17-global-commerce/07-consent"]
estimate: 4
start: 2027-04-08
due: 2027-04-13
---
## Context

`05-ads.md` sections 1, 3 and 6. `POST /api/ads/:adId/impression` (token at most 5 minutes old) runs `ad_impression.lua`: one impression per token, `INCREX ad_impressions ... EX 172800 ENX`, and, only when the viewer granted `personalization` (cookie read at this request; the script gets the third key only then), `INCREX ad_freq ... EX 86400 ENX UBOUND 3`. Without consent no viewer-keyed key is written; the impression still counts. `POST /api/ads/:adId/click` (token at most 30 minutes old) runs `ad_click.lua`: requires a recorded impression, one click per token, charges the token's price (minor units of the ad's currency, like the budget) with `INCREX ad_spend ... BYINT <price> UBOUND <dailyBudget> EX 172800 ENX`. For `BYINT` the second reply element is the applied increment, not 1.

## Tests to write first (red)

- [ ] `test_impression_and_click_counters`.
- [ ] `test_repeat_token_is_not_counted` (impression and click).
- [ ] `test_click_without_impression_is_409` (`impression_required`).
- [ ] `test_invalid_token_is_400`: forged, other ad, other viewer, older than the limit.
- [ ] `test_no_frequency_counter_without_consent`: without the cookie, 5 impressions are counted (`ad_impressions` is `5`), `KEYS ad_freq:*` is empty, the script replies `[1, 0]`, and selection still returns the ad.
- [ ] `test_viewer_sees_an_ad_at_most_3_times_a_day`: with `personalization` consent, after 3 recorded impressions the next `GET /api/ads` skips the ad for that viewer only; `ad_freq` TTL is 86400 after the first impression.
- [ ] `test_ad_stops_serving_when_budget_exhausted`; `test_budget_in_zero_and_three_decimal_currencies`: JPY (`bid 5`, `budget 12`) stops at spend `10`; KWD (`bid 5000`, `budget 12000`) at `10000`.
- [ ] Concurrency: `test_spend_never_exceeds_budget_under_concurrency`: 50 threads, price 5, budget 120: spend 120, 24 clicks charged, 50 clicks counted.
- [ ] `test_click_response_returns_stored_target_url` (never a request value).
- [ ] Contract: both endpoints, including `recorded: false` for repeats.

## Implementation (green)

- [ ] `platform/scripts/ad_impression.lua`, `platform/scripts/ad_click.lua` with `Script` wrappers.
- [ ] `ad_token:<nonce>` hash (30 min TTL), as in the `conventions.md` key registry.
- [ ] Routes in `features/ads/api.py`; the `/api/ads` rate-limit rule (60 anonymous, 120 authenticated per minute) is seeded by feature 12; a limited request gets `429 rate_limit_exceeded`.
- [ ] Metrics `ad_impressions_total{result}`, `ad_clicks_total{result}`, `ad_spend_amount_total{currency}`.

## Acceptance criteria

- [ ] Spend never exceeds `dailyBudget` for any ad and day in the concurrency test.

## Out of scope

- Fraud scoring, invalid-click refunds.
- Converting spend between currencies (each ad is billed in its own).
