---
title: "[Search] search/fold.py: accent folding and CJK character pairs for nameFolded and descriptionFolded"
labels: [backend, feature:full-text-search, i18n, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/01-backend-skeleton"]
estimate: 2
start: 2027-02-05
due: 2027-02-08
---
## Context

[06-full-text-search](../../design/features/06-full-text-search.md) section 3.3 and ADR 0016 section 7. Search 1.3 has no accent folding and no word segmentation for Chinese, Japanese or Korean (checked: `耳机` finds nothing in `无线蓝牙耳机 降噪`, `ecouteurs` finds nothing in `écouteurs`). `search/fold.py` is a pure module: `fold_text` (NFKD, drop optional accents only, recompose with NFC, casefold), `cjk_bigrams` (every CJK run becomes overlapping pairs) and `fold_for_index` (both, normalised spaces). The projector stores `fold_for_index(name)` and `fold_for_index(description)` in every search document, and the query builder (06/02) applies it to every query word, so the two must stay identical.

## Tests to write first (red)

- [ ] `test_fold_text`: `Écouteurs` to `ecouteurs`, `Straße` to `strasse`, `ＡＢＣ１２` to `abc12`, `İstanbul` to `istanbul`, `Crème Brûlée` to `creme brulee`, half-width `ｶﾞｰﾃﾞﾝ` to `ガーデン`, `ガ` unchanged, `이어폰` unchanged, `سَمَّاعَات` to `سماعات`.
- [ ] `test_cjk_bigrams`: `蓝牙耳机` gives ` 蓝牙 牙耳 耳机 `; `茶` stays one token; ASCII is unchanged.
- [ ] `test_fold_for_index`: `无线蓝牙耳机 降噪` gives `无线 线蓝 蓝牙 牙耳 耳机 降噪`; `iPhone手机壳` gives `iphone 手机 机壳`; `이어폰` gives `이어 어폰`; `イヤホン` gives `イヤ ヤホ ホン`; `Écouteurs sans fil` gives `ecouteurs sans fil`.
- [ ] `test_fold_is_idempotent` for `Écouteurs`, `Straße`, `无线蓝牙耳机 降噪`, `이어폰`, `ガーデン`, `सेब`, `İstanbul`, `ﬃ`, `① ② ㈠` and the empty string (hypothesis over Unicode text).
- [ ] `test_indic_and_kana_marks_are_kept`: Devanagari vowel signs and the nukta, and the Japanese voiced-sound marks, survive `fold_text` (only the generic combining blocks, Hebrew points and Arabic vowel signs are dropped).

## Implementation (green)

- [ ] `search/fold.py` as in the design (the code was run).
- [ ] Used by the projector (02-catalog/01) and the query builder (06/02); nothing else folds text.

## Acceptance criteria

- [ ] The tests above pass; changing the module requires `flask projections rebuild product` in the same release (documented in the module docstring and 06 section 6).

## Out of scope

Word segmentation with a dictionary, stemming, transliteration between scripts, typo tolerance for CJK.
