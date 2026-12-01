---
title: "[Search] Query builder: escaping, stop words, weighted terms, fuzzy and prefix clauses"
labels: [backend, feature:full-text-search, security, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["06-full-text-search/01-index-and-settings"]
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) sections 3.3 and 3.4. `search/query.py` turns request input into a Valkey Search query: words `[^\W_]+`, lower-cased, stop words from `FT.INFO` removed (a stop-word-only clause is `Invalid Query Syntax`), at most 8 terms; name weighted 3x; TAG values escaped with `escape_tag`, literal TEXT values (LLM tool input, 14) with `escape_text`, both in this module (there is no `search/escape.py`); integers formatted. Also `match_any=True` (ORed terms for 07's hybrid arm) and `knn_query(prefilter, k)` (07). Fuzzy terms: 4 to 7 characters one edit, 8 or more two edits, shorter exact.

## Tests to write first (red)

- [ ] Unit `test_escape_tag_escapes_ft_info_punctuation_and_space`, `test_escape_text_escapes_ft_info_punctuation_and_space`; hypothesis round trip.
- [ ] Unit `test_match_any_ors_terms`, `test_knn_query_forms` (`*=>[KNN 9 @embedding $v AS dist]`, `(<filter>)=>[...]`).
- [ ] Unit `test_text_terms` (punctuation, stop words, `grün`, 8-term cap); hypothesis: output terms match `[^\W_]+`.
- [ ] Unit `test_attack_strings_produce_no_operators` (`*) | @status:{archived}`, `"`, `\`, `%%%`, `=>`, `}`).
- [ ] Unit `test_fuzzy_length_rules`, `test_prefix_clause`.
- [ ] Integration `test_stop_words_match_ft_info`.
- [ ] Integration `test_attack_strings_return_nothing_unexpected` (0 rows for the attack string, no archived or draft product ever).
- [ ] Integration `test_typo_returns_results` (`chiar` 0 exact then results fuzzy; `cofee`; `necklase`), `test_short_typo_is_not_fuzzed`.

## Implementation (green)

- [ ] `search/query.py` as in the design (copy is verified against the container).

## Acceptance criteria

- [ ] No module outside `search/query.py` builds a query string (grep test).

## Out of scope

Hybrid query forms (07-vector-search/02).
