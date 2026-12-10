---
title: "[Ads] GET /api/ads: context-based selection by relevance then bid, with signed tokens"
labels: [backend, feature:ads, valkey, security, tdd]
milestone: "M3 Search and discovery"
depends_on: ["05-ads/02-ad-projection-and-targeting-sets", "04-trending/01-interaction-events-api", "13-recommendations/01-history-and-affinity-consumer", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/07-consent", "06-full-text-search/02-query-builder"]
estimate: 5
start: 2027-04-01
due: 2027-04-07
---
## Context

`05-ads.md` sections 3 and 4. Contexts `category`, `product`, `search`, `home` map to targeting sets. Candidates come from `ZRANGE <set> +inf -inf BYSCORE REV LIMIT 0 20 WITHSCORES`, ranked by relevance (sets matched), then the bid in micro-EUR with fresh `fx:rates` (`bid_micro_eur`, so 5 USD beats 500 JPY). Ads that are inactive, outside their schedule, at the frequency cap (`ad_freq` >= 3, **only for viewers with `personalization` consent**; without it there is no per-viewer counter and no cap) or out of budget (`spend + bid > dailyBudget`, both in the ad's currency) are skipped. Selection writes nothing and, without consent, touches no key that holds a viewer ID. Each served ad carries an HMAC token (ad, viewer, price, nonce, time) signed with `ADS_TOKEN_SECRET`. Uses `platform/viewer.py` from `04-trending/01` and, for `context=home` with consent, `user_affinity:<userId>` from `13-recommendations/01`; `home` without consent uses the categories of the top 10 globally trending products. Search text is folded with `fold_text` (feature 06): letters, digits and CJK bigrams, up to 8 words.

## Tests to write first (red)

- [ ] Unit: `sign_ad_token` / `verify_ad_token`: valid; expired; other ad; other viewer; tampered MAC; malformed string.
- [ ] Unit: ranking by relevance, then bid, then ad ID. `test_bid_ranking_compares_currencies`: with the `reference-data.sql` rates USD `10` (92115 micro-EUR) beats INR `500` (49530) and JPY `5` (28544); raw-number order would be the reverse for USD and INR; a currency with no rate drops the ad (`reason=no_rate`).
- [ ] `test_category_context_selects_category_ads` (leaf and parent sets).
- [ ] `test_product_context_uses_product_category`.
- [ ] `test_search_context_selects_keyword_ads`; a query with only punctuation returns `[]`; `ecouteurs` finds an ad with keyword `Écouteurs`, and `蓝牙耳机` finds an ad with keyword `耳机`.
- [ ] `test_home_context_uses_top_affinity_categories`: signed in with `personalization` consent.
- [ ] `test_home_context_without_consent_uses_trending_categories`: a guest, and a signed-in user without consent, get ads for the 2 most frequent categories of the global 24 h top 10 (the same for both); no `user_affinity` key is read.
- [ ] `test_selection_without_consent_reads_no_viewer_keys`: no command in the selection touches a key containing the viewer ID (`ad_freq`, `user_affinity`).
- [ ] `test_frequency_cap_applies_only_with_consent`.
- [ ] `test_more_relevant_ad_wins_then_higher_bid`.
- [ ] `test_selection_writes_nothing`: no `ad_freq`, `ad_spend`, `ad_impressions` or `ad_token` keys after selection.
- [ ] `test_capped_and_out_of_budget_ads_are_skipped` (capped only for a consenting viewer); `test_ads_outside_schedule_are_not_served`.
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
- Country targeting and per-locale titles (proposals, `05-ads.md` section 11).
- The consent cookie and `consent_events` (17-global-commerce/07-consent).
