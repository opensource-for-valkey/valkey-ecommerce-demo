---
title: "[Agent] Agent tools over 06/07/10/11 services: search_products, semantic_search, get_product_details, check_availability, find_similar"
labels: [backend, feature:agentic-search, tdd, valkey, search]
milestone: "M5 Insights and AI"
depends_on: ["14-agentic-search/01-agent-loop", "06-full-text-search/03-search-endpoint", "07-vector-search/02-semantic-search", "07-vector-search/03-similar-products", "10-checkout/01-stock-gate-and-reconciler", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/06-embedding-calibration"]
estimate: 4
start: 2027-05-28
due: 2027-06-02
---
## Context

Feature doc `14-agentic-search.md` section 3 ("Search tools"). The tools are thin adapters and send no search command of their own: `search_products` and `semantic_search` call 07's `features/search/semantic.py: semantic_search(q, Filters(...), limit)` (FT.HYBRID with the filter in both arms and `WINDOW`, KNN when the query has no terms); `find_similar` calls 07's `features/search/similar.py: similar(product_id, limit)`; the `Budget` fallback calls 06's search service. The index is `search/schema.py` (ADR 0007), name from `settings.search_index`; this issue creates no index and test fixtures use the same `search/schema.py`. Query vectors come from `clients/embed.py: query_vector(q)`. Query strings are built only by `features/search/query.py` (feature 06: `text_terms`, `escape_tag`, `escape_text`). `search_products` arguments map to 06's `Filters` (`category` → `category_id`, `minPrice`, `maxPrice`, `minRating`); `minPrice` and `maxPrice` are `{amount, currency}` in the viewer's currency and 06 converts them into the catalog currency (lower bound rounded down, upper bound rounded up, ADR 0016 section 3); `tags` are appended to the query words. Query vectors use the multilingual model (17-global-commerce/06), so a question in any language reaches the same product. Every product in a tool result carries `name` and `description` in the viewer's locale (`product_i18n`), `price` (`{amount, currency}` in the viewer's currency: explicit price, else converted, feature 03's `quote()`) and `priceText` formatted by the server with Babel; the model never formats money.

Also depends on the delivery serviceability service (11-delivery) for `check_availability`'s `deliverable`; until it exists, `deliverable` is `null`.

## Tests to write first (red)

- [ ] Integration `test_hybrid_search_respects_price_filter_on_both_sides`: products at `9900`, `49900`, `79900`, `249900`, `399900`, `599900` INR minor units (multilingual embeddings, index from `search/schema.py`); a USD 5.00 to 50.00 budget (`46494` to `464946` in the catalog currency) returns only `49900`, `79900`, `249900`, `399900`.
- [ ] Integration `test_price_bounds_round_outward`: a product priced at exactly the converted upper bound is included; one minor unit above is not.
- [ ] Integration `test_german_question_finds_english_product`: `Experimentierkasten Wissenschaft für Kinder` with a EUR 5.00 to 40.00 budget (`50474` to `403796`) returns the science kits (`79900`, `249900`, `399900`) and not the mug at `49900`.
- [ ] Contract `test_prices_in_answer_come_from_read_model_in_viewer_currency`: a EUR viewer gets `price {amount, currency: "EUR"}` and `priceText` in `de_DE` format (`891,53 €` for 89153); a JPY viewer gets whole yen with no decimals; the INR phone `8999900` is `96784` in USD cents; an explicit price in the viewer's currency beats the converted one.
- [ ] Unit `test_product_text_uses_viewer_locale`: exact locale, then language, then the default locale (`product_i18n`).
- [ ] Unit `test_search_products_maps_arguments_to_filters`: `category`, `minPrice`, `maxPrice`, `minRating` become `Filters(...)`; `tags` are added to the query text; `semantic_search` is called once (spy).
- [ ] Integration: `semantic_search` tool returns at most `limit` results from 07's service.
- [ ] Integration: `find_similar` returns 07's `similar()` result, without the source product.
- [ ] Integration: `get_product_details` returns name and short description in the viewer's locale, price (`{amount, currency}` and `priceText`), `ratings.average`, `ratings.count` from the read model.
- [ ] Integration: `check_availability` → `inStock` from `stock:<productId>` (missing gate seeded through `features/checkout/stock.py`); `deliverable` from the feature 11 service, `null` when it can't answer; `country` defaults to the viewer's; a country that is not enabled (`US` in the seed) → `deliverable: false` with `country_not_supported`; the postal code is validated against `countries.postal_code_regex` (`10115` for `DE`, `SW1A 1AA` for `GB`, `100-0001` for `JP`).
- [ ] Unit: a tag `a|b}` is rejected by the argument model; a query `x) | @price:[0 +inf]` reaches the search only as the words `x`, `price`, `0`, `inf` (`text_terms`).
- [ ] Security: injection fixture products are returned as data only.

## Implementation (green)

- [ ] `features/agent/tools.py`: one function per tool returning `{"products": [...]}`-shaped JSON, calling the 06/07/10/11 services listed above; no `FT.*` command in `features/agent/`.

## Acceptance criteria

- [ ] All six HACKATHON tools available (filter_by_price = price bounds, get_reviews = rating summary, get_similar = find_similar).
- [ ] `grep -r "FT\." backend/src/shop/features/agent` finds only the `idx:semcache` commands of issue 04.

## Out of scope

Review text (no table in schema); the search services themselves (features 06 and 07).
