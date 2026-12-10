---
title: "[Search] Query builder: escaping, stop words, native and folded terms, fuzzy and prefix clauses, Money price bounds"
labels: [backend, feature:full-text-search, security, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["06-full-text-search/01-index-and-settings", "06-full-text-search/06-text-folding", "17-global-commerce/02-money-and-fx"]
estimate: 4
start: 2027-02-24
due: 2027-03-01
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) sections 3.3 and 3.4. `search/query.py` turns request input into a Valkey Search query: NFKC-normalised, split into words of letters, digits and combining marks, lower-cased, stop words of the target index removed as typed or folded (read from `FT.INFO` by `search/stopwords.py`; a stop-word-only clause is `Invalid Query Syntax`), single CJK characters dropped, at most 8 terms of 64 characters; each term is a native clause (name weighted 3, description) OR a folded clause (`nameFolded` weighted 2, `descriptionFolded`) so `ecouteurs` finds `Écouteurs` and `耳机` finds `无线蓝牙耳机`; every emitted word passes `escape_text`; TAG values escaped with `escape_tag`, literal TEXT values (LLM tool input, 14) with `escape_text`, both in this module (there is no `search/escape.py`); integers formatted. Also `match_any=True` (ORed terms for 07's hybrid arm) and `knn_query(prefilter, k)` (07). Fuzzy terms: 4 to 7 characters one edit, 8 or more two edits, shorter exact, CJK never fuzzy. `Filters.min_price` and `max_price` are `Money(amount, currency)` in the viewer's currency, converted into catalog units by `catalog_range` (02-catalog section 3.2); callers such as 14's tools pass them through unchanged.

## Tests to write first (red)

- [ ] Unit `test_escape_tag_escapes_ft_info_punctuation_and_space`, `test_escape_text_escapes_ft_info_punctuation_and_space`; hypothesis round trip.
- [ ] Unit `test_match_any_ors_terms`, `test_knn_query_forms` (`*=>[KNN 9 @embedding $v AS dist]`, `(<filter>)=>[...]`).
- [ ] Unit `test_text_terms` (punctuation, stop words as typed and folded: `für` with the German list, `grün`, `हेडफ़ोन`, single CJK characters dropped, 8-term and 64-character caps); hypothesis: every term consists of letters, digits and combining marks.
- [ ] Unit `test_single_cjk_character_is_dropped`, `test_prefix_clause_cjk` (`蓝牙耳` gives `(@nameFolded:蓝牙 @nameFolded:牙耳*)`), `test_fuzzy_leaves_cjk_exact`.
- [ ] Unit `test_money_bounds_convert` (`Money(1000, "USD")` and `Money(20000, "USD")` give `@price:[92942 1859830]`; a catalog-currency bound is unchanged).
- [ ] Unit `test_attack_strings_produce_no_operators` (`*) | @status:{archived}`, `"`, `\`, `%%%`, `=>`, `}`, full-width `｝｜＠`, `㈠`, direction marks, `耳机} | @nameFolded:*`).
- [ ] Unit `test_fuzzy_length_rules`, `test_prefix_clause`.
- [ ] Integration `test_stop_words_match_ft_info` for the default and every language index (33 English, 231 German, 154 French, 119 Arabic, none for `ja` and `hi` on the seed fixtures).
- [ ] Integration `test_native_and_folded_fields_both_searched`: `@name:écouteurs` 1, `@name:ecouteurs` 0, `@nameFolded:ecouteurs` 1.
- [ ] Integration `test_attack_strings_return_nothing_unexpected` (0 rows for the attack string, no archived or draft product ever).
- [ ] Integration `test_typo_returns_results` (`chiar` 0 exact then results fuzzy; `cofee`; `necklase`), `test_short_typo_is_not_fuzzed`.

## Implementation (green)

- [ ] `search/query.py` and `search/stopwords.py` as in the design (the code was run against the container).

## Acceptance criteria

- [ ] No module outside `search/query.py` builds a query string (grep test).

## Out of scope

Hybrid query forms (07-vector-search/02), the fold function itself (06/06), the per-language documents (06/07).
