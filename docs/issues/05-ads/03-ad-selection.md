---
title: "[Ads] GET /api/ads: context-based selection by relevance then bid, with signed tokens"
labels: [backend, feature:ads, valkey, security, tdd]
milestone: "M3 Search and discovery"
depends_on: ["05-ads/02-ad-projection-and-targeting-sets", "04-trending/01-interaction-events-api", "13-recommendations/01-history-and-affinity-consumer"]
---
## Context

`05-ads.md` sections 3 and 4. Contexts `category`, `product`, `search`, `home` map to targeting sets. Candidates come from `ZRANGE <set> +inf -inf BYSCORE REV LIMIT 0 20 WITHSCORES`, ranked by relevance (sets matched), then bid. Ads that are inactive, outside their schedule, at the frequency cap (`ad_freq` >= 3) or out of budget (`spend + bid > dailyBudget`) are skipped. Selection writes nothing. Each served ad carries an HMAC token (ad, viewer, price, nonce, time) signed with `ADS_TOKEN_SECRET`. Uses `platform/viewer.py` from `04-trending/01` and, for `context=home`, `user_affinity:<userId>` from `13-recommendations/01`.

## Tests to write first (red)

- [ ] Unit: `sign_ad_token` / `verify_ad_token`: valid; expired; other ad; other viewer; tampered MAC; malformed string.
- [ ] Unit: ranking by relevance, then bid, then ad ID.
- [ ] `test_category_context_selects_category_ads` (leaf and parent sets).
- [ ] `test_product_context_uses_product_category`.
- [ ] `test_search_context_selects_keyword_ads`; a query with only punctuation returns `[]`.
- [ ] `test_home_context_uses_top_affinity_categories`; a guest gets `[]`.
- [ ] `test_more_relevant_ad_wins_then_higher_bid`.
- [ ] `test_selection_writes_nothing`: no `ad_freq`, `ad_spend`, `ad_impressions` or `ad_token` keys after selection.
- [ ] `test_capped_and_out_of_budget_ads_are_skipped`; `test_ads_outside_schedule_are_not_served`.
- [ ] `test_valkey_down_returns_empty_list` (`200 {"ads": []}`).
- [ ] Contract: `GET /api/ads` response and `400 invalid_context`, `400 invalid_id`, `400 invalid_value`.

## Implementation (green)

- [ ] `features/ads/selection.py`, `features/ads/tokens.py`, route in `features/ads/api.py`.
- [ ] `ADS_TOKEN_SECRET` in settings, `.env.example` placeholder.
- [ ] Metrics `ad_selections_total`, `ad_candidates_dropped_total{reason}`.

## Acceptance criteria

- [ ] p99 of `GET /api/ads` under 5 ms with 1,000 active ads in the integration test.

## Out of scope

- Counting impressions and clicks (issue 04).
