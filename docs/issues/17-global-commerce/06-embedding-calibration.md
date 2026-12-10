---
title: "[Global] Multilingual embedding model switch and calibration harness"
labels: [backend, feature:global, tdd, valkey]
milestone: "M3 Search and discovery"
depends_on: ["07-vector-search/01-embedding-pipeline", "17-global-commerce/01-reference-data-and-config"]
estimate: 4
start: 2027-03-30
due: 2027-04-02
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.6, ADR 0016 section 7. The English model `all-MiniLM-L6-v2` cannot serve a global catalog. Measured on 8 products in 7 languages (56 queries, 408-product catalog): English model R@5 is 0.00 for ar, ja and zh and at most 0.38 elsewhere outside English; `paraphrase-multilingual-MiniLM-L12-v2` gets 0.38 to 0.75, but R@1 in English falls from 0.88 to 0.38; `paraphrase-multilingual-mpnet-base-v2` (768 dimensions) reaches English R@1 0.75, R@5 1.00 at 3.4 times the query latency. Relevant and nearest-wrong distances overlap, so no distance threshold from the English model is valid. This issue ships the harness, the committed calibration set and the model switch, and makes the team record its gates. Search code (fold, query builder) is feature 06.

## Tests to write first (red)

- [ ] The calibration set includes the 98-query, 7-language set that `07-vector-search.md` measured (P@5 floors per language are asserted by 07's tests; this issue owns the file and the harness).

- [ ] `test_calibration_set_is_valid`: every line of `backend/tests/calibration/queries.jsonl` has `id`, `lang`, `query`, `relevant` (IDs that exist in the seed catalog); at least 8 queries for each language in `SEARCH_LANGUAGES` plus `en`; no query equals a product name.
- [ ] `test_evaluate_computes_recall_and_percentiles` (pure unit test on tiny hand-made vectors): recall at 1 and 5, `cat@1`, relevant and nearest-wrong percentiles per language.
- [ ] `test_product_text_strips_brand_and_adds_category` (same function as 07/01).
- [ ] `test_embed_model_setting_changes_index_name_and_re_embeds`: changing `EMBED_MODEL` changes `emb:<model>:` cache keys and `products.embedding_model`, enqueues `jobs:embed` for every product, and keeps the old index serving until the new one is `ready` (versioned index name, ADR 0007).
- [ ] `test_no_hardcoded_distance_thresholds`: `SEMCACHE_MAX_DISTANCE`, the similar-products cut-off and any `VECTOR_RANGE` radius come from settings; a grep test fails on a literal radius in `src/`.
- [ ] Integration (nightly, model cached): the harness runs on the committed set and prints the table of section 5.6; the test asserts only that every language has `n >= 8`.

- [ ] `tests/eval/test_semcache_calibration.py` (nightly, model cached): over a committed set of paraphrase pairs and different-intent pairs in several languages (feature 14 measured on the multilingual model: radius `0.08` hit 10 of 19 different-intent pairs, `0.01` hit 0 of 19 and 9 of 18 same-intent pairs; "niece" against "nephew" is `0.123`, the Arabic pair `0.014`), it prints hit rates per radius per language and asserts the configured `SEMCACHE_MAX_DISTANCE` gives 0 hits on different-intent pairs.

## Implementation (green)

- [ ] `backend/scripts/calibrate_embeddings.py` (code in section 5.6), `backend/tests/calibration/queries.jsonl` (start from the 56 lines of the design set, then have a native speaker review each language).
- [ ] Set `EMBED_MODEL` default to the multilingual model; migrate the index name; re-embed through the existing job queue.
- [ ] Product-to-product part of the harness: for each calibration product, distance to its same-category neighbours and to other categories, in each language of the translated text, so the similar-products cut-off can be set from data.
- [ ] `tests/eval/semcache_pairs.jsonl` (`{"a", "b", "lang", "same_intent"}`) and the eval test above; the radius is a setting, and a language where no radius separates the pairs falls back to exact-match caching.
- [ ] Record the decision (model, thresholds, date, set size, table) in ADR 0007 or a new ADR; if the team chooses mpnet, change `DIM` to 768 and the index name in the same PR.

## Acceptance criteria

- [ ] The harness output for the chosen model is committed in the PR description and ADR.
- [ ] `SEMCACHE_MAX_DISTANCE` and the similar-products cut-off are set from a measurement with the new model, not copied.
- [ ] The team states its gates (for example R@5 per language) and the build fails below them.

## Out of scope

A real benchmark of translation quality, translating the catalog (content work), changing the search code (feature 06), fine-tuning a model.
