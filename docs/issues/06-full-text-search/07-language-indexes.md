---
title: "[Search] Per-language search documents, search_index_for(locale), stop words from FT.INFO and non-English end-to-end tests"
labels: [backend, feature:full-text-search, i18n, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["06-full-text-search/01-index-and-settings", "06-full-text-search/02-query-builder", "02-catalog/01-product-read-model", "17-global-commerce/01-reference-data-and-config"]
estimate: 3
start: 2027-03-16
due: 2027-03-18
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) sections 3.2 ("Language indexes"), 3.8 and 3.9, and ADR 0016 section 7. For every language in `SEARCH_LANGUAGES` the projector writes `product_<lang>:<uuid>` (the fields of `product:<uuid>` without `embedding`, with `name`, `description`, `nameFolded` and `descriptionFolded` from the translation `<lang>`, else the first `<lang>-*` translation, else the product's own text, so every active product is in every index). `search_index_for(locale)` returns `idx:products_<lang>` for the language of the viewer's locale when it is in `SEARCH_LANGUAGES`, else `idx:products`. `search/stopwords.py: for_index(index)` reads the stop words from `FT.INFO` once per process.

## Tests to write first (red)

- [ ] Unit `test_search_index_for`: `pt-BR` with `pt` configured gives `idx:products_pt`; `zh-Hans` without `zh` configured gives `idx:products`; the versioned name gives `idx:products_v2_de`.
- [ ] Integration (fixtures of 02-catalog section 5.7, three real products and one headphone product in `de`, `fr`, `zh`, `ja`, `ko`, `ar`, `hi`) `test_cjk_queries_find_documents`: `耳机`, `蓝牙耳机`, `降噪`, `落地灯`, `办公椅`, `咖啡胶囊`, `イヤホン`, `フロアランプ`, `チェア`, `이어폰`, `블루투스`, `사무용` find their document; `机` returns no query; `花园`, `ガーデン`, `정원` find nothing; `耳机` finds nothing in `idx:products`.
- [ ] Integration `test_accent_insensitive_match`: `ecouteurs`, `Écouteurs`, `écouteur`, `kopfhorer`, `Kopfhörer`, `kopfhoerer`, `bürostuhl`, `burostuhl`, `Buerostuhl` find their document.
- [ ] Integration `test_arabic_vowel_marks_are_folded` (`سَمَّاعَات` finds `سماعات`) and `test_hindi_words_stay_whole` (`हेडफ़ोन`, `लैंप`, `फ्लोर` match).
- [ ] Integration `test_language_index_stems_and_drops_stop_words`: German `Kaffeekapsel` finds `Kaffeekapseln`, `Kopfhörer und` drops `und`, `für` alone gives no query; for every index `for_index()` equals the `FT.INFO` list; `ja` and `hi` have no stop words and `NO_STEM`.
- [ ] Integration `test_known_limits` (documented behaviour, so a Search upgrade shows up as a failing test to review): `stuhl` does not find `Bürostuhl`, `سماعة` does not find `سماعات`, `हेडफोन` does not find `हेडफ़ोन`.
- [ ] Integration `test_every_language_index_has_the_same_documents` (equal `num_docs`, 0 `hash_indexing_failures`) and `test_missing_translation_falls_back_to_default_text`.
- [ ] Integration `test_adding_a_language`: add `de` to `SEARCH_LANGUAGES`, run `flask search init` and `flask projections rebuild product`, the index fills and `search_index_for("de")` switches to it.

## Implementation (green)

- [ ] Projector: `product_<lang>` writer behind the version guard; `search/stopwords.py`; `settings.search_index_for`.
- [ ] Metric `search_requests_total{language}`.

## Acceptance criteria

- [ ] The table of verified queries in 06 section 3.2 passes as tests on the fixtures.

## Out of scope

Language detection of the query, mixed-language queries, stemming for languages outside the 12, a language-specific vector index.
