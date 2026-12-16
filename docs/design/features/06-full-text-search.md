# 06. Full-text search

> HACKATHON.md: Challenge 6. Depends on: 00-platform (projector, clients, cache helper), 02-catalog (product read model, listing filters, `cards()`), 17-global-commerce (viewer context 17/03, money 17/02, reference data 17/01; [ADR 0016](../adr/0016-global-commerce.md) section 7). Used by: 07-vector-search, 13-recommendations, 14-agentic-search.

## 1. Goal and scope

Shoppers type a query and get relevant products in under 50 ms, with typo tolerance, filters, sorting, facet counts and as-you-type suggestions in under 20 ms. This feature owns the search index `idx:products` (ADR 0007) and one text index per extra search language (`idx:products_<lang>`), their schema (`search/schema.py`), their `search.*` server settings, the text folding `search/fold.py`, the query builder and escaping helpers `search/query.py` and the endpoints under `/api/search` except `/api/search/semantic` and `/api/search/by-image` (07).

The shop serves shoppers in many languages and scripts, and Valkey Search 1.3 does not handle every script out of the box (section 3.3 lists what was measured). This feature adds the text folding and the per-language indexes that make Latin text with accents, Chinese, Japanese, Korean, Arabic and Hindi findable, and states what remains unsupported (section 3.8).

Out of scope: synonyms (Valkey Search 1.3 has no synonym dictionary), spelling suggestions ("did you mean"), search analytics dashboards (08), sponsored results (05), language detection of the query (the viewer's locale chooses the index), queries that mix languages, and word segmentation of Chinese, Japanese and Korean beyond character pairs (no dictionary).

Module paths: `search/` means `backend/src/shop/features/search/` (conventions section 9 layout). Feature 07 adds `search/semantic.py` and `search/similar.py` there; features 02, 07, 13 and 14 import `search/query.py` rather than building query strings themselves.

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Index on product JSON: name, description, brand, tags, category, price | `FT.CREATE idx:products` (section 3.2), plus `nameFolded`, `descriptionFolded`, `ancestorIds`, `vendorId`, `color`, `material`, `rating`, `status`, `createdAt`, `embedding`. `price` is the base price in catalog-currency minor units | `test_index_schema_matches_ft_info` |
| Full-text with stemming | `LANGUAGE ENGLISH` (verified: `lamps` and `lamp` both return 13); one index per extra language with its own stemmer and stop words (section 3.2) | `test_stemmed_query_matches_singular`, `test_language_index_stems_and_drops_stop_words` |
| (global) Accent-insensitive matching | `nameFolded` / `descriptionFolded` hold NFKD-folded text; the query searches native and folded fields (section 3.3). Verified: `ecouteurs` finds `Écouteurs`, `kopfhorer` finds `Kopfhörer` | `test_accent_insensitive_match` |
| (global) Chinese, Japanese and Korean text | The same fields turn every CJK run into overlapping character pairs. Verified: `耳机`, `蓝牙耳机`, `イヤホン`, `이어폰` | `test_cjk_queries_find_documents` |
| Prefix matching | Autocomplete `@nameFolded:<prefix>*`, minimum 2 characters (1 for a CJK character, section 3.9) | `test_suggest_prefix`, `test_suggest_non_english` |
| Fuzzy matching | Fallback query with `%term%` / `%%term%%` by term length when the exact query finds nothing (section 3.4) | `test_typo_returns_results` |
| Ranked by BM25STD | `search.default-scorer bm25std` (default, verified), `SCORE_FIELD $.popularity`, name weighted 3x | `test_name_match_ranks_above_description_match` |
| Facets by category, brand, price range | Three `FT.AGGREGATE` calls in one GLIDE `Batch` with the same query string as the results. Price ranges are in the viewer's currency (section 3.2) | `test_facets_match_filtered_results`, `test_price_buckets_in_viewer_currency` |
| Autocomplete (prefix query on the name) | `GET /api/search/suggest`, cached 300 s on `valkey-cache` | `test_suggest_prefix` |
| Sorting: relevance, price asc/desc, rating, newest | `FT.AGGREGATE ... SORTBY 4 @<field> <dir> @__key ASC MAX 1000` (stable across pages, verified) | `test_sorted_pages_are_stable` |
| `GET /api/search?q=...&category=...&minPrice=...&maxPrice=...&sort=...&page=...` | Section 4 | contract test |
| `GET /api/search/suggest?q=gal` | Section 4 | contract test |
| `GET /api/search/facets?q=phone` | Section 4 | contract test |
| Response format (`query,total,page,pageSize,results,facets`) | Section 4; `score` is the raw BM25STD score, see section 3.5 | contract test |
| Search returns relevant results within 50 ms | Measured p50 0.61 ms (text, 10,409 docs, 320 matches); sorted results scale with match count (about 32 microseconds per match), section 8 | `test_search_latency_budget` (CI, 408 docs, p99 under 50 ms) |
| Typos still return useful results | `chiar` 0 exact, 10 fuzzy, first hit "Rivet Fun Contemporary Office Chair" (verified) | `test_typo_returns_results` |
| Facets accurately reflect the filtered result set | Facets use the exact query string of the results, including every filter | `test_facets_match_filtered_results` |
| Autocomplete responds within 20 ms | Measured p50 0.69 ms on 10,409 docs before the cache | `test_suggest_latency_budget` |
| Results can be sorted by multiple criteria | Five sorts, each with `@__key` as tie-breaker | `test_sorted_pages_are_stable` |

## 3. Data model

### 3.1 PostgreSQL

None directly. The indexed documents are the `product:<uuid>` read models projected from `products` (02-catalog section 3.1).

### 3.2 Valkey (`valkey-state`)

Keys: `idx:products` (index), `product:<uuid>` (indexed documents), `idx:products_<lang>` and `product_<lang>:<uuid>` (one index and document set per extra search language, section 3.2 "Language indexes"), `category:<uuid>` and `category_i18n:<uuid>` (facet names), `fx:rates` (read, for price buckets). On `valkey-cache`: `cache:v1:suggest:<sha256(index + normalised q)>` (300 s), `cache:v1:search:<sha256(normalised request + currency + locale + country)>` (30 s, hot queries only, section 3.6).

#### Index definition (as in ADR 0007)

`search/schema.py` holds these arguments and takes the index name from `settings.search_index` (env `SEARCH_INDEX`, default `idx:products`, section 6). Created by the `ops` user (an `api` user gets `The user does not have permission to access the key prefix`, verified):

```
FT.CREATE idx:products ON JSON PREFIX 1 product:
  FILTER "@status == 'active'"
  SCORE_FIELD $.popularity
  LANGUAGE ENGLISH
  SCHEMA
    $.name AS name TEXT
    $.description AS description TEXT
    $.nameFolded AS nameFolded TEXT
    $.descriptionFolded AS descriptionFolded TEXT
    $.brand AS brand TAG SORTABLE
    $.searchTags AS tags TAG SEPARATOR ","
    $.categoryId AS categoryId TAG
    $.ancestorIds AS ancestorIds TAG SEPARATOR ","
    $.vendorId AS vendorId TAG
    $.filterAttrs.color AS color TAG SEPARATOR ","
    $.filterAttrs.material AS material TAG SEPARATOR ","
    $.price.amount AS price NUMERIC SORTABLE
    $.ratings.average AS rating NUMERIC SORTABLE
    $.status AS status TAG
    $.createdAtTs AS createdAt NUMERIC SORTABLE
    $.embedding AS embedding VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE
```

`price` is `$.price.amount` of the base price: minor units of the catalog currency (`99900` is ₹999.00). Search sorts on it, and filters and facets convert the viewer's currency into it (sections 3.2 and 3.3). The `nameFolded` and `descriptionFolded` fields are the fold of `name` and `description` (section 3.3); the projector writes them with every document.

Verified (this version of the schema) with the 408 shipped products (projected as in 02-catalog, with `nameFolded`, `descriptionFolded`, `defaultLocale`, `priceOverrides` and the minor-unit prices) and one archived document: `num_docs 408`, `hash_indexing_failures 0`, `filter_rejected_keys 1`, `backfill_in_progress 0`, `state ready`. The two folded fields add 256 bytes to a 16,120-byte document and double the term occurrences in the index: `total_term_occurrences` 48,404 against 24,208, `num_records` 6,137 against 5,321 (+15%), `num_terms` 3,988 against 3,985. **An empty string in a TAG field counts as a `hash_indexing_failure`** (the document is still indexed; verified: one failure per empty value, none for an absent field), so the projector omits `filterAttrs.color`, `filterAttrs.material` and `searchTags` when they are empty instead of writing `""`. `FT.INFO` reports `punctuation ,.<>{}[]"':;!@#$%^&*()-+=~/\|?`, `min_stem_size 4`, `language english`, every TAG field `CASESENSITIVE 0`, and the stop words `a is the an and are as at be but by for if in into it no not of on or such that their then there these they this to was will with`.

A `FILTER` expression must name a field of the schema (`Field: 'status' not found in index schema` otherwise, verified), which is why `status` stays indexed although every indexed document is active.

#### Language indexes (`SEARCH_LANGUAGES`)

`idx:products` is the text index of the default locale's language (`LANGUAGE ENGLISH` while `DEFAULT_LOCALE` is `en`) and the only index with the vector field. Each other language in the setting `SEARCH_LANGUAGES` (comma list of language codes, default `en`) gets its own index, because `LANGUAGE`, the stemmer and the stop words belong to the index, not to the field:

```
FT.CREATE idx:products_de ON JSON PREFIX 1 product_de:
  FILTER "@status == 'active'" SCORE_FIELD $.popularity LANGUAGE GERMAN
  SCHEMA <the same fields as idx:products, without $.embedding>
```

`search/schema.py` builds both from one field list; `flask search init` creates every index of `SEARCH_LANGUAGES` as `ops`, so a deploy never has a language without its index (section 6). The documents `product_<lang>:<uuid>` are written by the projector (02-catalog section 3.2): the same fields as `product:<uuid>` with `name`, `description`, `nameFolded` and `descriptionFolded` taken from the product's translation for that language (the translation `<lang>`, else the first `<lang>-*` translation, else the product's own text, so every active product is in every index), and no `embedding`. Without the vector a document is small: `MEMORY USAGE` 1,960 bytes for a product document with its `embedding` removed (16,464 bytes with it), 1,480 to 1,540 bytes for the short German and Chinese fixtures. A language index therefore costs about the text and filter part of the catalog once more; the vector stays in one place.

Which languages Search 1.3 can stem (verified with `FT.CREATE ... LANGUAGE <name>` on the bundle image): accepted `english`, `french`, `german`, `spanish`, `portuguese`, `italian`, `russian`, `dutch`, `swedish`, `turkish`, `arabic`, `indonesian` (the 12). Refused with `Bad arguments for LANGUAGE: Unknown argument`: `norwegian`, `danish`, `finnish`, `hungarian`, `romanian`, `greek`, `polish`, `czech`, `hindi`, `korean`, `thai`, `hebrew`, `chinese`, `japanese` and `none`. For a language outside the 12 the index is created `LANGUAGE ENGLISH STOPWORDS 0` and every TEXT field gets `NOSTEM` (verified: `FT.INFO` shows no stop words and `NO_STEM 1`). Those languages have no stemming, no stop words and no typo tolerance for CJK, but the folded fields still match accents and CJK character pairs (section 3.3). `search/schema.py` keeps the table of the 12; a code outside it is the no-stemming form.

**Choosing the index.** `search_index_for(locale)` takes the language of the viewer's locale (`pt-BR` → `pt`, `zh-Hans` → `zh`) and returns `idx:products_<lang>` when the language is in `SEARCH_LANGUAGES`, else `idx:products`. A shopper whose language has no index searches the default-language text with folded matching and still gets semantic search (07), which does not depend on the text language.

**Stop words per index** are read once per process from `FT.INFO <index>` (`stop_words`) by `search/stopwords.py: for_index(index) -> frozenset[str]`, not hard-coded. Verified: `idx:products` 33 words (English), German 231 (`aber alle allem ... für ...`), French 154, Arabic 119, the `STOPWORDS 0` indexes none. A field-scoped stop word is a syntax error, so the builder must drop them. The lists contain accented words, so `text_terms` compares a word as typed and in its folded form. `test_stop_words_match_ft_info` runs for every index.

Verified on the container with fixtures (three real catalog products and one synthetic headphone product, each translated into `de`, `fr`, `zh`, `ja`, `ko`, `ar`, `hi`; every index reports `num_docs` 4, `hash_indexing_failures` 0, `state ready`), query text as a shopper would type it, results through `build()` (section 3.3):

| Index | Query | Matches | What it shows |
|-------|-------|---------|---------------|
| `idx:products_zh` | `耳机`, `蓝牙耳机`, `降噪`, `落地`, `落地灯`, `办公椅`, `咖啡胶囊` | 1 each (`无线蓝牙耳机 降噪`, `铁艺笼式落地灯...`) | Chinese text without word breaks, found by substring pairs |
| `idx:products_zh` | `机` | no query (one character is dropped) | a CJK query needs 2 characters or more |
| `idx:products_zh` | `花园` (garden) | 0 | no false hit |
| `idx:products_ja` | `イヤホン`, `ワイヤレス`, `フロアランプ`, `ランプ`, `チェア`, `ホン` | 1 each | katakana words and parts of words |
| `idx:products_ko` | `이어폰`, `블루투스`, `이어`, `사무용`, `의자` | 1 each | Hangul syllable pairs (the fold recomposes Hangul after NFKD) |
| `idx:products_fr` | `ecouteurs`, `Écouteurs`, `écouteur`, `capsules cafe`, `lampadaires` | 1 each | missing accents, capitals, singular for plural (French stemmer) |
| `idx:products_de` | `kopfhorer`, `Kopfhörer`, `kopfhoerer`, `bürostuhl`, `burostuhl`, `Buerostuhl`, `kaffeekapseln`, `Kaffeekapsel` | 1 each | umlauts typed three ways; the German stemmer handles `kaffeekapsel` / `kaffeekapseln` |
| `idx:products_de` | `stuhl` (chair) | 0 | German compound words are not split: `bürostuhl` does not contain the word `stuhl` for Search |
| `idx:products_ar` | `سماعات`, `سَمَّاعَات` (with vowel marks), `بلوتوث`, `مصباح` | 1 each | Arabic vowel marks are folded away |
| `idx:products_ar` | `سماعة` (singular of headphones) | 0 | the Arabic stemmer does not relate it to `سماعات` |
| `idx:products_hi` | `लैंप`, `फ्लोर`, `हेडफ़ोन` | 1 each | Hindi words stay whole (combining marks are kept) |
| `idx:products_hi` | `हेडफोन` (no nukta) | 0 | the nukta is meaningful and is not folded |
| `idx:products` | `headphones`, `headphone`, `wireless noise cancelling`, `lamp` | 1, 1, 1, 13 | English unchanged |
| `idx:products` | `耳机` | 0 | CJK terms do not match English documents |

#### Server settings (`valkey-state.conf`)

```
search.emulate-release 1.3.0
search.cursor-max-idle-ms 300000
search.enable-partial-results no
```

Both lines go after the `loadmodule` lines. Verified three ways on the bundle image: in a config file passed to `valkey-server`, as `valkey-server --search.emulate-release 1.3.0`, and through `VALKEY_EXTRA_FLAGS` (the entrypoint appends it after the module arguments). `CONFIG SET` also works at runtime but is not used, because the `api` role has no `CONFIG`.

**Decision: `search.emulate-release 1.3.0`.** The project has no data or clients that depend on 1.0.0 behaviour, and three of the compatibility fixes change results this design relies on. Measured on the same index under both settings:

| Behaviour | `1.0.0` (default) | `1.3.0` | Matters for |
|-----------|-------------------|---------|-------------|
| `FT.AGGREGATE ... SORTBY 2 @count DESC LIMIT 0 12` | 10 groups | 12 groups | Brand facet (61 brands) and any sorted page past row 10 |
| Group key name for `GROUPBY 1 @brand` on JSON | `$.brand` | `brand` | Facet parsing |
| Reducer without `AS` | `COUNT()` | `__generated_aliascount` | Always use `AS` |
| Unescaped `'` in `FT.SEARCH` | ordinary character | delimits a phrase (release notes; not observed with `women's`: 34 under both, `women\'s` 42 under both) | The query builder never emits `'` |
| Malformed NUMERIC/TAG value | field skipped, key indexed | key dropped from the index | Projector validates documents (02-catalog section 6) |
| `LOAD @x AS y` | not honoured | honoured | Not used |

`INFO search` reports `search_compatibility_usage`, a count per legacy behaviour used (for example `aggregate_json_field_names=4,sortby_max_follows_limit=2` during the 1.0.0 runs). A test asserts the setting is `1.3.0`. The 1.3.0 behaviour is also what HACKATHON.md's examples need to work past 10 rows.

`MAX` is still required on `FT.AGGREGATE ... SORTBY` without `LIMIT` (cursor queries): 10 rows otherwise, under both settings (verified, 02-catalog section 3.2).

#### Commands (verified; GLIDE replies)

| Purpose | Command | GLIDE 2.6.0 reply |
|---------|---------|-------------------|
| Results, relevance | `FT.AGGREGATE idx:products "<q>" ADDSCORES LOAD 1 @__key SORTBY 4 @__score DESC @__key ASC MAX 1000 LIMIT <offset> <n>` | `[{"__key": ..., "__score": "17.08..."}, ...]` (same score as `FT.SEARCH ... WITHSCORES`) |
| Results, other sorts | `FT.AGGREGATE idx:products "<q>" LOAD 1 @__key SORTBY 4 @price ASC @__key ASC MAX 1000 LIMIT <offset> <n>` (`@price DESC`, `@rating DESC`, `@createdAt DESC`) | `[{"__key": ..., "price": "1199"}, ...]` |
| Total | `FT.SEARCH idx:products "<q>" LIMIT 0 0` | `[13]` |
| Card fields | `JSON.MGET <keys> '$["id","name","slug","brand","price","ratings","images","status"]'` | One JSON array per key |
| Brand facet | `FT.AGGREGATE idx:products "<q>" GROUPBY 1 @brand REDUCE COUNT 0 AS count SORTBY 2 @count DESC LIMIT 0 20` | `[{"brand": "Ravenna Home", "count": "7"}, ...]` |
| Category facet | `FT.AGGREGATE idx:products "<q>" GROUPBY 1 @categoryId REDUCE COUNT 0 AS count SORTBY 2 @count DESC LIMIT 0 20` | `[{"categoryId": "category:...", "count": "12"}, ...]` |
| Price facet (viewer in USD) | `FT.AGGREGATE idx:products "<q>" APPLY "case(@price < 92943, 0, case(@price < 464900, 1, case(@price < 929845, 2, case(@price < 4649411, 3, 4))))" AS bucket GROUPBY 1 @bucket REDUCE COUNT 0 AS count` | `[{"bucket": "3", "count": "89"}, {"bucket": "1", "count": "169"}, ...]`, unordered: the service sorts by bucket index and labels the buckets from the viewer-currency edges (below) |
| Facet names | `JSON.MGET category_i18n:<a> category_i18n:<b> '$["de"].name'` (then the language, as in 02-catalog section 3.2), falling back to `category:<id> $.name` | `[b'["Lampen"]', b'[]']` |
| Suggest | `FT.SEARCH idx:products_de "(@nameFolded:kaffee*)" RETURN 3 name $.slug AS slug LIMIT 0 8` (the index of the viewer's language; the default index for English) | `[1, {key: {"name": ..., "slug": ...}}]` |

All result, total and facet commands for one request go into one non-atomic GLIDE `Batch` (one round trip, verified: `[13, {...}]`, then three lists of dicts). A `Batch(is_atomic=False)` is a pipeline, not `MULTI`, so it is safe on the shared client.

**Why not `FT.SEARCH ... SORTBY` with `LIMIT` paging.** `FT.SEARCH` sorts on one field, and ties change order between calls: paging `SORTBY price ASC` 20 at a time over 408 products returned 397 distinct products (11 duplicated, 11 missing), `SORTBY rating DESC` 357 (verified). `FT.AGGREGATE` with `@__key` as a second sort key returned all 408 in the same order as one large page, for price, rating and newest (verified). Relevance paging with `FT.SEARCH` was stable (ties in key order), but one code path for every sort is simpler.

**Why not `FT.SEARCH ... WITHCURSOR`.** GLIDE 2.6.0 cannot decode its reply (02-catalog section 3.2). Search results use `page`/`LIMIT` (HACKATHON's API has `page`); listings use cursors.

**Price buckets.** Both `APPLY "floor(@price / 5000) * 5000"` and nested `case()` work (verified). The design uses five fixed buckets with `case()`, because equal-width buckets are useless across ₹99 to ₹85,699. In the catalog currency the edges are ₹1,000, ₹5,000, ₹10,000 and ₹50,000 (`0-999`, `1000-4999`, `5000-9999`, `10000-49999`, `50000+` rupees). **In another currency the edges are the same four prices converted and rounded to the nearest value of the 1-2-5 series** (so `$10, $50, $100, $500`, `¥2,000, ¥10,000, ¥20,000, ¥100,000`, `£10, £50, £100, £500`), and the counts use `case(@price < edge)` with each edge converted back into catalog units so that a product is at or above an edge exactly when its displayed price is (`shop/money.py`, 17/02, run):

```python
def nice(x: float) -> int:
    """Nearest value of the 1-2-5 series in log space: 8675 -> 10000, 54 -> 50."""
    e = math.floor(math.log10(x))
    best = min((m * 10**e for m in (1, 2, 5, 10)), key=lambda v: abs(math.log(v / x)))
    return max(int(best), 1)


def price_edges(viewer: str, catalog: str, exp: dict[str, int], per_pivot: dict[str, Decimal]) -> list[int]:
    """Bucket edges in the viewer's minor units. The catalog currency keeps ₹1,000 / 5,000 / 10,000 / 50,000."""
    edges = (1000, 5000, 10000, 50000)                       # whole units of the catalog currency
    if viewer == catalog:
        return [e * 10 ** exp[catalog] for e in edges]
    return [nice(float(convert(e * 10 ** exp[catalog], catalog, viewer, per_pivot, exp)) / 10 ** exp[viewer]) * 10 ** exp[viewer]
            for e in edges]


def facet_edge(e: int, viewer: str, catalog: str, exp, per_pivot) -> int:
    """Catalog-unit edge for `@price < edge`: displayed price >= e  <=>  converted price >= e - 1/2."""
    if viewer == catalog:
        return e
    return int(raw_convert(Decimal(e) - Decimal("0.5"), viewer, catalog, per_pivot, exp).to_integral_value(rounding=ROUND_CEILING))
```

Verified on the 408 seeded products with the ECB rates of `reference-data.sql`: the index counts equal a Python count over the displayed prices in all five currencies (`raw_convert` is `convert` without the final rounding). INR `[97, 163, 60, 81, 7]` (the old whole-rupee counts), USD (edges 92,943 / 464,900 / 929,845 / 4,649,411 catalog units) `[83, 169, 60, 89, 7]`, EUR `[97, 163, 60, 81, 7]`, GBP `[111, 167, 57, 66, 7]`, JPY `[104, 169, 58, 70, 7]`. The same check on 10,409 documents (10,000 synthetic prices) matched in USD, EUR, GBP and JPY. A shopper who clicks a bucket sends its viewer-currency bounds as `minPrice` and `maxPrice`, which 02-catalog section 3.2 converts with half-unit widening; the count shown on the bucket can differ by a product on the boundary in that case, which the "prices approximate" note of the filtered listing covers.

### 3.3 Text folding and the query builder

#### What Search 1.3 does not do (measured on 1.3.0)

| Text | What happens | Why |
|------|--------------|-----|
| `无线蓝牙耳机 降噪` in a document, query `耳机` | 0 results | No word segmentation: the run `无线蓝牙耳机` is one token |
| `écouteurs` in a document, query `ecouteurs` | 0 results, in an English index and in a French index (`écouteur` matches, `ecouteurs` does not) | No accent folding in any language |
| `Kopfhörer`, query `kopfhorer` | 0 results | the same |

(ADR 0016 section 7 has the decision. The fix is to index a second, folded copy of the text and to apply the same transform to the query.)

#### `search/fold.py`

```python
"""search/fold.py: text folding for the Search documents and for queries (ADR 0007, ADR 0016 section 7).
Search 1.3 has no accent folding and no word segmentation for Chinese, Japanese or Korean, so documents carry
`nameFolded` and `descriptionFolded` and the query builder applies the same transform to the user's words."""
import re
import unicodedata

# Han, Hiragana, Katakana, Hangul syllables, and the CJK extension A block.
_CJK = r"\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af"
_CJK_RUN = re.compile(f"[{_CJK}]+")
_HAS_CJK = re.compile(f"[{_CJK}]")
# Marks that are optional accents: the generic combining blocks (Latin, Greek, Cyrillic), Hebrew points and
# Arabic vowel signs. Indic and Thai marks, and the Japanese voiced-sound marks, carry meaning and stay.
_STRIP = ((0x0300, 0x036F), (0x0483, 0x0489), (0x0591, 0x05C7), (0x064B, 0x065F), (0x0670, 0x0670),
          (0x1AB0, 0x1AFF), (0x1DC0, 0x1DFF), (0x20D0, 0x20FF), (0xFE20, 0xFE2F))


def _is_accent(ch: str) -> bool:
    cp = ord(ch)
    return unicodedata.category(ch) == "Mn" and any(lo <= cp <= hi for lo, hi in _STRIP)


def fold_text(text: str) -> str:
    """NFKD, drop optional accents, recompose (NFC, so Hangul and kana come back whole), case-fold.
    'Écouteurs' -> 'ecouteurs', 'Straße' -> 'strasse', full-width 'ＡＢＣ' -> 'abc'."""
    decomposed = unicodedata.normalize("NFKD", text)
    kept = "".join(ch for ch in decomposed if not _is_accent(ch))
    return unicodedata.normalize("NFC", kept).casefold()


def has_cjk(text: str) -> bool:
    return _HAS_CJK.search(text) is not None


def cjk_bigrams(text: str) -> str:
    """Every run of CJK characters becomes overlapping character pairs, separated by spaces, with spaces
    around the run: '蓝牙耳机' -> ' 蓝牙 牙耳 耳机 '. A run of one character stays as it is."""
    def pairs(m: re.Match) -> str:
        run = m.group(0)
        return " " + " ".join(run[i:i + 2] for i in range(max(len(run) - 1, 1))) + " "
    return _CJK_RUN.sub(pairs, text)


def fold_for_index(text: str) -> str:
    """The value stored in nameFolded / descriptionFolded, and the transform applied to each query word."""
    return " ".join(cjk_bigrams(fold_text(text)).split())
```

How it works, and what each choice avoids:

- `fold_text` runs NFKD, drops only optional accents, recomposes with NFC and case-folds. Dropping every combining mark would damage Indic scripts (the virama and vowel signs are marks) and Japanese (the voiced-sound marks `゛` and `゜` separate `カ` from `ガ`), so only the generic combining blocks (Latin, Greek, Cyrillic accents), Hebrew points and Arabic vowel signs are removed. NFC after the strip puts Hangul and kana back together; without it Hangul stays decomposed into jamo, and the CJK ranges (syllables) do not match them. `casefold` maps `ß` to `ss`, so `Straße` and `strasse` meet. Full-width forms fold too (`ＬＡＭＰ` → `lamp`, half-width `ｶﾞｰﾃﾞﾝ` → `ガーデン`).
- `cjk_bigrams` turns each run of Han, kana, Hangul or CJK Extension A characters into overlapping pairs: `蓝牙耳机` → `蓝牙 牙耳 耳机`. A document word of one character stays one token, and a query of one character therefore matches only those rare documents, so the query side drops it (`text_terms`). A query for `蓝牙耳机` is the AND of its three pairs, which also matches the three pairs in any other places of the text (false positives are possible; the reverse order `耳机蓝牙` needs the pair `机蓝` and finds nothing, verified).
- `fold_for_index` is what the projector stores in `nameFolded` and `descriptionFolded` and what the query builder applies to every query word. It is idempotent (tested on 10 strings), because the builder folds words that were already folded once.

Examples (all run): `fold_for_index("无线蓝牙耳机 降噪") == "无线 线蓝 蓝牙 牙耳 耳机 降噪"`, `("iPhone手机壳") == "iphone 手机 机壳"`, `("이어폰") == "이어 어폰"`, `("イヤホン") == "イヤ ヤホ ホン"`, `("Écouteurs sans fil") == "ecouteurs sans fil"`, `fold_text("İstanbul") == "istanbul"`, `fold_text("سَمَّاعَات") == "سماعات"`.

#### `search/query.py`

User text never reaches the query string as typed. The query is NFKC-normalised, split into words (letters, digits and combining marks; every other character, including CJK and Arabic punctuation, separates words), lower-cased, stripped of the stop words of the target index, capped at 8 words of 64 characters; every word is then escaped. Filter values are escaped TAG values or integers. This module was run against the indexes of section 3.2 (the tests of section 9 are the ones listed there):

```python
"""search/query.py: builds Valkey Search query strings from validated input (API requests, LLM tool calls).
No outside text reaches the query string except as escaped TAG or TEXT values or as word terms made of
letters, digits and combining marks only. Every other module (02 listings, 07, 13, 14) builds its queries
with these functions."""
import unicodedata
from dataclasses import dataclass, field

from shop.money import catalog_range
from shop.search.fold import fold_for_index, fold_text, has_cjk
from shop.settings import settings

_TAG_SPECIAL = frozenset(",.<>{}[]\"':;!@#$%^&*()-+=~/\\|? ")
MAX_TERMS = 8
MAX_TERM_LEN = 64


def escape_tag(value: str) -> str:
    return "".join("\\" + ch if ch in _TAG_SPECIAL else ch for ch in value)


def escape_text(value: str) -> str:
    """One TEXT term taken as a literal word. Same character list as escape_tag; prefer text_terms(), which
    drops punctuation and stop words instead."""
    return escape_tag(value)


def _words(q: str) -> list[str]:
    """Letters, digits and combining marks (Hindi, Thai) make a word; everything else separates words.
    str.isalnum() is True for CJK ideographs, kana and Hangul, so those stay in the word."""
    words, cur = [], []
    for ch in q:
        if ch.isalnum() or unicodedata.category(ch)[0] == "M":
            cur.append(ch)
        elif cur:
            words.append("".join(cur))
            cur = []
    if cur:
        words.append("".join(cur))
    return words


def text_terms(q: str, stop_words: frozenset[str]) -> list[str]:
    """Lower-cased words of the query (accents kept: the native fields need them), minus the stop words of
    the target index (compared as typed and folded: German 'für' is listed, 'fur' is its folded form) and
    minus single CJK characters (the folded fields hold only two-character CJK tokens, so one character
    matches nothing). At most MAX_TERMS terms of at most MAX_TERM_LEN characters."""
    terms = []
    for word in _words(unicodedata.normalize("NFKC", q)):
        word = word.lower()
        if word in stop_words or fold_text(word) in stop_words:
            continue
        if has_cjk(word) and len(fold_text(word)) < 2:
            continue
        terms.append(word[:MAX_TERM_LEN])
    return terms[:MAX_TERMS]


def _fuzzy(term: str) -> str:
    """%t% = 1 edit, %%t%% = 2 edits, applied to an already escaped term. A short term stays exact (distance 1
    on 3 letters matches too much) and so does a CJK term (a token is two characters)."""
    if has_cjk(term):
        return term
    if len(term) >= 8:
        return f"%%{term}%%"
    if len(term) >= 4:
        return f"%{term}%"
    return term


def _tok(term: str, fuzzy: bool) -> str:
    return _fuzzy(escape_text(term)) if fuzzy else escape_text(term)


def _term_clause(term: str, fuzzy: bool) -> str:
    """One word: the native fields (stemmed, accents kept, name weighted 3) OR the folded fields (accents
    removed, CJK as character pairs, name weighted 2). The folded tokens of one word are ANDed:
    '蓝牙耳机' needs 蓝牙, 牙耳 and 耳机."""
    parts = [f"((@name:{_tok(term, fuzzy)})=>{{$weight: 3.0}})", f"@description:{_tok(term, fuzzy)}"]
    folded = fold_for_index(term).split()
    if folded:
        name = " ".join(f"@nameFolded:{_tok(x, fuzzy)}" for x in folded)
        desc = " ".join(f"@descriptionFolded:{_tok(x, fuzzy)}" for x in folded)
        parts += [f"(({name})=>{{$weight: 2.0}})", f"({desc})"]
    return "(" + " | ".join(parts) + ")"


def text_clause(terms: list[str], fuzzy: bool = False, match_any: bool = False) -> str:
    """Terms are ANDed (/api/search) or, with match_any, ORed (the SEARCH arm of 07's FT.HYBRID)."""
    parts = [_term_clause(t, fuzzy) for t in terms]
    return "(" + " | ".join(parts) + ")" if match_any and len(parts) > 1 else " ".join(parts)


def prefix_clause(terms: list[str]) -> str:
    """Autocomplete on the folded name: every complete word must match, the last one is a prefix."""
    def one(term: str, is_last: bool) -> str:
        tokens = [escape_text(x) for x in fold_for_index(term).split()]
        return "(" + " ".join(f"@nameFolded:{t}" + ("*" if is_last and i == len(tokens) - 1 else "")
                              for i, t in enumerate(tokens)) + ")"
    *done, last = terms
    return " ".join([one(t, False) for t in done] + [one(last, True)])


@dataclass(frozen=True)
class Money:
    amount: int          # minor units
    currency: str


@dataclass
class Filters:
    category_id: str | None = None      # 'category:<uuid>'; matches the category and every descendant
    vendor_id: str | None = None
    brands: list[str] = field(default_factory=list)
    colors: list[str] = field(default_factory=list)
    materials: list[str] = field(default_factory=list)
    min_price: Money | None = None      # {amount, currency}: normally in the viewer's currency
    max_price: Money | None = None
    min_rating: float | None = None


def _any_of(alias: str, values: list[str]) -> str:
    return f"@{alias}:{{{' | '.join(escape_tag(v) for v in values)}}}"


def _bound(m: Money | None, lower: bool) -> int | None:
    """One bound in catalog-currency minor units: unchanged when already in the catalog currency, else
    widened by half a unit and rounded down (lower) or up (upper), 02-catalog section 3.2."""
    if m is None or m.currency == settings.catalog_currency:
        return None if m is None else m.amount
    lo, hi = catalog_range(m.amount if lower else None, None if lower else m.amount, m.currency, settings.catalog_currency)
    return lo if lower else hi


def filter_clause(f: Filters) -> str:
    parts = []
    if f.category_id:
        parts.append(_any_of("ancestorIds", [f.category_id]))
    if f.vendor_id:
        parts.append(_any_of("vendorId", [f.vendor_id]))
    for alias, values in (("brand", f.brands), ("color", f.colors), ("material", f.materials)):
        if values:
            parts.append(_any_of(alias, values))
    if f.min_price is not None or f.max_price is not None:
        lo, hi = _bound(f.min_price, lower=True), _bound(f.max_price, lower=False)
        parts.append(f"@price:[{'-inf' if lo is None else int(lo)} {'+inf' if hi is None else int(hi)}]")
    if f.min_rating is not None:
        parts.append(f"@rating:[{float(f.min_rating)} +inf]")
    return " ".join(parts)


def build(q: str, f: Filters, stop_words: frozenset[str], fuzzy: bool = False, match_any: bool = False) -> str:
    query = " ".join(p for p in (text_clause(text_terms(q, stop_words), fuzzy, match_any), filter_clause(f)) if p)
    return query or "*"


def knn_query(prefilter: str, k: int) -> str:
    """KNN over the embedding field (07): '(<prefilter>)=>[KNN k ...]', or '*=>[...]' without a filter.
    The vector is always a PARAMS value named v, never part of the string."""
    head = f"({prefilter})" if prefilter else "*"
    return f"{head}=>[KNN {int(k)} @embedding $v AS dist]"
```

Example output (verified against the 408-product index, where it returns the headphones and the lamp):

```
((@name:lamp)=>{$weight: 3.0} | @description:lamp | ((@nameFolded:lamp)=>{$weight: 2.0}) | (@descriptionFolded:lamp))
(((@name:耳机)=>{$weight: 3.0}) | @description:耳机 | ((@nameFolded:耳机)=>{$weight: 2.0}) | (@descriptionFolded:耳机))
```

(The second line is the clause for the word `耳机` in `idx:products_zh`; `蓝牙耳机` gives `@nameFolded:蓝牙 @nameFolded:牙耳 @nameFolded:耳机` inside the same shape.)

Notes:

- Words in a query are ANDed (Valkey Search default). `floor lamp` gives 171 results among 10,409 documents, `lamp` 320 (13 and 7 on the 408 products). Each word may match the native fields, the folded fields, or both; the clause for English is no slower than the native-only clause (0.61 ms against 0.56 ms, section 8).
- Stop words break queries: `the` alone, `(the | lamp)` and `@name:the` all fail with `Invalid Query Syntax`, while `the lamp` works (verified). `test_stop_words_match_ft_info` compares the set read from `FT.INFO` with the index language. A word is dropped when it, or its folded form, is on the list (`für` and `fur` for a German index; `où` for French; verified: a query of only stop words has no terms, and the endpoint answers `total: 0` without querying).
- A word that was a stop word in the query would otherwise be a syntax error in the native clause, because the stop word list of the index applies to `@name:für` as well.
- The folded clause is searched in addition to the native clause, not instead of it: the native fields keep accents (an exact `écouteurs` ranks with the name weight 3 and the stemmer of the language), the folded fields add the matches the native ones miss. Verified: `@name:écouteurs` 1 match, `@name:ecouteurs` 0, `@nameFolded:ecouteurs` 1, `@nameFolded:écouteurs` 0, `@name:Écouteurs` 1 (the index lower-cases non-ASCII letters).
- `escape_tag` and `escape_text` live here and nowhere else (conventions section 8). There is no `search/escape.py`. Every word, folded or native, passes through `escape_text`, as a second line of defence after the word splitter: NFKD turns some compatibility characters into operators (`㈠` into `(一)`, a full-width `｝` into `}`), and the query is NFKC-normalised and split before that happens (section 7).
- Tokenisation of the index splits on the punctuation of `FT.INFO` (`,.<>{}[]"':;!@#$%^&*()-+=~/\|?`), so `women's` is the words `women` and `s`. The splitter treats the same characters, and also every other non-letter, as separators.
- `match_any=True` gives `(t1 | t2)` for 07's hybrid `SEARCH` arm; `knn_query()` gives the KNN form 07 uses for semantic search without terms and for similar products.
- `Filters.min_price` and `max_price` are `Money(amount, currency)` values, normally in the viewer's currency, and `filter_clause` converts each into catalog-currency minor units (lower bound widened by half a unit and rounded down, upper bound up; 02-catalog section 3.2). Callers such as 14's tools pass the values through unchanged. A viewer in USD with `minPrice=1000` and `maxPrice=20000` gives `@price:[92942 1859830]` (run); a bound already in the catalog currency is unchanged.

### 3.4 Typo tolerance

`search.fuzzy-max-distance` is 3 (verified default). Distance 3 on a short word matches most of the catalog (`%%%lmpa%%%` matched 315 of 408), distance 2 is noisy for 5-letter words (`%%chiar%%` 66), distance 1 is useful (`%chiar%` 10, first result an office chair; transpositions count as one edit). Rule:

1. Run the exact query (stemmed terms).
2. If `total == 0` and the query has text terms, run it again with `fuzzy=True`: terms of 4 to 7 characters get one edit, 8 or more two edits, shorter terms stay exact.
3. The response sets `"fuzzy": true` so the frontend can say "showing results for similar words".

Verified (re-run on the folded schema, name or description fields, 408 products): `%%%lmpa%%%` 315 and 316 with the folded fields, `%%chiar%%` 66, `%chiar%` 10. `cofee` 0 then 21, `sandls` 0 then 4, `necklase` (two edits) 7, `cof` stays 0 (3 letters, exact). Fuzzy terms keep their filters: `%chiar%` with `@price:[100000 2000000]` (₹1,000.00 to ₹20,000.00) returned 6, with the USD filter `@price:[92942 1859830]` ($10.00 to $200.00) 5.

**Other languages.** The fuzzy clause applies to the native and the folded fields of the language index, so typos in accented, Arabic and Hindi words are tolerated: French `ecouters` 0 exact, 1 fuzzy (`Écouteurs sans fil`); German `bürostuel` and `kopfhorrer` 0, then 1 each; Arabic `سماعت` (a letter missing) 0, then 1; Hindi `लेंप` for `लैंप` 0, then 1. **Chinese, Japanese and Korean get no typo tolerance**: a folded token is two characters, so one edit would match about half the vocabulary, and `_fuzzy` leaves it exact (verified: `耳几`, `イヤホム`, `이어펀` 0 exact and 0 fuzzy). A CJK query that finds nothing says so; the suggest endpoint (section 3.9) and semantic search (07) are the fallback.

### 3.5 Scores

`score` in the response is the BM25STD score multiplied by `popularity` and the `$weight` boosts, as returned by `ADDSCORES` (for example 17.08 for the top `lamp` result, 35.92 for `floor lamp`). It is unbounded and only comparable within one response; HACKATHON's example value `0.95` suggests a 0 to 1 range that Search 1.3 does not produce. Sorted (non-relevance) results return `score: null`.

### 3.6 Caching

- Suggestions: `SET cache:v1:suggest:<sha256(index name + normalised q)> <json> EX 300` on `valkey-cache`. The normalised key is the index name plus the joined `text_terms(q)` (the language index changes the answer; the viewer's currency does not, so suggestions have no currency in the key, and the names are the index's own language). Hot prefixes (`ga`, `lam`) come from the cache; misses cost about 1 ms of Valkey time. New products show up in suggestions within 300 s.
- Search: only the first page of an unfiltered or category-filtered query is cached, `EX 30`, because those repeat (home page, menus). The key is `cache:v1:search:<sha256(normalised request + currency + locale + country)>` (conventions section 6): the response holds prices in the viewer's currency and text in the viewer's language. Pages past the first and queries with price ranges are not cached. Losing `valkey-cache` changes latency only.

### 3.7 HACKATHON.md examples this design does not copy

| HACKATHON.md (Challenge 6) | Problem | This design |
|----------------------------|---------|-------------|
| `FT.SEARCH idx:products "galaxy phone"` with the user's text | Raw text is query syntax: `lamp \| @status:{archived}` sent raw runs as an OR with a field clause (13 rows) instead of a search for three words (0 rows); a query of only stop words (`the`) is `Invalid Query Syntax` | `search/query.py` (section 3.3) |
| `%%glxy%%` and "up to `search.fuzzy-max-distance` (default 3)" | Distance 2 and 3 on short words match most of the catalog (`%%%lmpa%%%` 315 of 408) | Fuzzy only as a fallback, distance by term length (section 3.4) |
| `FT.AGGREGATE ... GROUPBY 1 @brand ... SORTBY 2 @count DESC` | Under the default `search.emulate-release 1.0.0` it returns 10 groups at most and names the key `$.brand` | `search.emulate-release 1.3.0` plus `LIMIT 0 20` |
| `FT.SEARCH ... SORTBY price ASC LIMIT 0 20` for paged sorted results | Ties reorder between pages: 11 of 408 products lost and 11 duplicated when paging by 20 | `FT.AGGREGATE ... SORTBY 4 @price ASC @__key ASC MAX 1000 LIMIT` |
| `FT.SEARCH idx:products "phone" WITHCURSOR COUNT 20 ...` | GLIDE 2.6.0 cannot decode `FT.SEARCH` cursor replies | Search uses `page`/`LIMIT`; listings use `FT.AGGREGATE` cursors (02) |
| Response `"score": 0.95` | BM25STD scores are unbounded (17.08, 35.92 in tests) | `score` documented as relative (section 3.5) |
| Brand facet next to a brand filter | TAG filters are case-insensitive but `GROUPBY` keys are not: in `products.json`, `Whole Foods Market` (6) and `WHOLE FOODS MARKET` (1) would be two facet rows while the filter for either returns 7 | `brands_name_lower_key` (`schema.sql`) merges case variants in the seed: 61 brands, one spelling each, so `Whole Foods Market` is one facet row of 7 |
| `facets.categories` with `name` | `GROUPBY @categoryId` returns IDs only | Names from `JSON.MGET category:<id> $.name` |

### 3.8 Known limits of non-English search

| Limit | Effect | What to do |
|-------|--------|------------|
| Languages outside the 12 get no stemming and no stop words | `chairs` finds `chair` in English, but Polish or Hindi inflections do not meet | Accepted; the folded fields still match accents and exact words, semantic search covers meaning |
| No word segmentation for CJK | Substring matching with character pairs: `耳机` also matches `无线蓝牙耳机`, and a pair can match across a word boundary, so a few false hits occur | Accepted; ranking prefers the name field (weight 3 native, 2 folded) |
| A CJK query needs 2 or more characters | `机` alone returns nothing | The suggest endpoint accepts one CJK character (section 3.9) |
| German compounds are not split | `stuhl` does not find `Bürostuhl` | Accepted; semantic search finds it by meaning |
| Arabic singular and plural are not related by the stemmer | `سماعة` does not find `سماعات` | Accepted; known gap of the Search 1.3 Arabic stemmer |
| Indic nukta and similar marks are not folded | `हेडफोन` does not find `हेडफ़ोन` | Accepted; folding them would conflate distinct Hindi letters |
| One language per query | A query mixing languages is stemmed and stop-worded for the index of the viewer's language only; foreign words match as exact folded tokens | Accepted (ADR 0016 section 7) |
| Documents without a translation appear in every language index with their default-locale text | A German shopper can get an English hit | Intended: better than hiding the product |
| `idx:products` text is the default locale's language | A shopper in a language without an index searches English text | Intended; add the language to `SEARCH_LANGUAGES` and `ENABLED_LOCALES` |

### 3.9 Autocomplete in other languages

Suggestions run on `nameFolded` of the viewer's language index with the prefix clause of section 3.3, so they are accent-insensitive and work for CJK. Every complete word must match, the last word is a prefix; stop words of the index are dropped from the complete words. Verified (index of the language, fixtures): `ecou` and `écou` find `Écouteurs sans fil Bluetooth`; `capsules caf` finds `Capsules de café mélange maison`; `kopfh` finds `Kabellose Bluetooth-Kopfhörer ...`; `büro` finds `Moderner Bürostuhl, grau`; `der kaffee` (German `der` is a stop word) matches on `kaffee*` alone; Arabic `سما` finds `سماعات ...`; Hindi `हेड` finds `वायरलेस ब्लूटूथ हेडफ़ोन ...`; Japanese `イヤ` finds 2 products (`ワイヤー...` and `ワイヤレス... イヤホン ...`, because `ワイヤ` contains the pair `イヤ`); Korean `이어` finds the earphones; English `floor la` 7, `gal` 3. **One CJK character works as a prefix** (`耳` finds `无线蓝牙耳机 降噪`: the clause `@nameFolded:耳*` matches the pairs that start with `耳`; Korean `이` found 2 products), so the minimum length of the suggest query is 2 characters, or 1 when the character is CJK. Rate limits stay per IP.

## 4. API

The viewer context (17/03) decides the language index and the currency: locale from `?locale=` or `Accept-Language`, currency from `?currency=` or `X-Currency`. Responses carry `Content-Language` and `Vary: Accept-Language, X-Currency`.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/search` | none | `q` (1 to 200 characters, required), `category`, `vendor`, `brand` (repeatable), `attr.color`, `attr.material`, `minPrice`, `maxPrice` (minor units of the viewer's currency), `minRating`, `sort` (`relevance` default, `price_asc`, `price_desc`, `rating`, `newest`), `page` (1 based, default 1), `pageSize` (1 to 50, default 20), `facets` (`true` default) | `200 {"query","total","page","pageSize","fuzzy","language","currency","results":[{id,name,slug,brand,price,priceBase,priceSource,ratings,image,score}],"facets":{"brands":[{name,count}],"priceRanges":[{range,min,max,count}],"categories":[{id,name,count}]}}`; `language` is the language of the index searched, `currency` the currency of `price` and of the price ranges | `400 validation_error` (missing `q`, `pageSize` > 50), `400 page_out_of_range` (`page * pageSize > 1000`), `400 invalid_id`, `400 invalid_filter`, `400 unsupported_filter`, `503 dependency_unavailable` |
| GET | `/api/search/suggest` | none | `q` (2 to 100 characters) | `200 {"query":"gal","language":"en","suggestions":[{id,name,slug}]}` (up to 8) | `400 validation_error` (shorter than 2 characters after removing punctuation, or 1 character that is not CJK) |
| GET | `/api/search/facets` | none | as `/api/search` without `sort`, `page`, `pageSize` | `200 {"query","total","facets":{...}}` | as `/api/search` |

`priceRanges[].range` keeps HACKATHON's string form (`"1000-4999"`, `"50000+"`) in whole units of the viewer's currency (for JPY `"2000-9999"`), and adds numeric `min` and `max` in minor units (`max` null for the last bucket); the edges are those of section 3.2 for the viewer's currency. `categories` lists leaf categories with their names from `category_i18n:<uuid>` in the viewer's locale (fallback `category:<uuid>`); a parent row is not added, because a product counts once. Results are cards built by `cards()` (02-catalog section 3.2): name in the language of the index and price in the viewer's currency. `score` and the ranking come from the index of the viewer's language. Sorting by price uses the base price (02-catalog section 3.2), so `price_asc` is in the order of converted prices.

A query with no usable term (only stop words, or a single CJK character) returns `total: 0` with no Valkey call.

The `X-RateLimit-*` headers come from Challenge 12; suggestions are rate-limited per IP more loosely than search (they fire on each keystroke).

## 5. Flows

### 5.1 Search request

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant C as valkey-cache
  participant V as valkey-state
  B->>API: GET /api/search?q=office chiar&category=...&sort=relevance&page=1 with Accept-Language de and X-Currency USD
  API->>API: viewer context, index = idx:products_de, validate, text_terms, Filters with Money bounds in USD, build(q, f)
  API->>C: GET cache:v1:search:hash (first page only)
  C-->>API: miss
  API->>V: Batch: FT.SEARCH q LIMIT 0 0, FT.AGGREGATE q ADDSCORES ... LIMIT 0 20, 3 facet FT.AGGREGATE
  V-->>API: total 0
  API->>API: build(q, f, fuzzy=True)
  API->>V: same Batch with the fuzzy query
  V-->>API: total, rows, facets
  API->>V: cards() batch: JSON.MGET keys card selector, JSON.MGET i18n names, HGETALL fx:rates
  API->>V: JSON.MGET category_i18n keys $[de].name
  API->>C: SET cache:v1:search:hash json EX 30
  API-->>B: 200 results, facets, fuzzy true
```

### 5.2 Query building

```mermaid
flowchart TD
  Q["q from the request"] --> N["NFKC, split into words of letters, digits and marks, lower-case"]
  N --> W["drop words of one CJK character"]
  W --> S["drop stop words of the index as typed or folded, keep 8"]
  S --> E{"any term left?"}
  E -->|no| Z["return total 0, no Valkey call"]
  E -->|yes| T["per term: native name weight 3 OR description OR folded name weight 2 OR folded description"]
  F["filters"] --> X["escape TAG values, format integers"]
  T --> J["join text clauses and filter clauses"]
  X --> J
  J --> R["FT.AGGREGATE and FT.SEARCH"]
  R --> N{"total is 0?"}
  N -->|yes, first try| FZ["rebuild with fuzzy terms"]
  FZ --> R
  N -->|no| OUT["results"]
```

### 5.3 Suggestions

```mermaid
sequenceDiagram
  participant B as Browser
  participant API as api
  participant C as valkey-cache
  participant V as valkey-state
  B->>API: GET /api/search/suggest?q=floor la with Accept-Language en
  API->>API: viewer context, terms floor, la then prefix_clause on nameFolded
  API->>C: GET cache:v1:suggest:hash
  alt hit
    C-->>API: json
  else miss
    API->>V: FT.SEARCH idx:products "(@nameFolded:floor) (@nameFolded:la*)" RETURN 3 name $.slug AS slug LIMIT 0 8
    V-->>API: 7, rows
    API->>C: SET cache:v1:suggest:hash json EX 300
  end
  API-->>B: suggestions
```

The browser debounces input by 150 ms and cancels the previous request.

## 6. Consistency, concurrency and failure modes

| Case | Effect | Handling |
|------|--------|----------|
| Projector lag | A product edited a moment ago shows old text in results | Accepted (target under 1 s); the detail page reads the current read model |
| Total and page computed by separate commands | A write between them can make `total` differ from the rows by one | Accepted; both run in one pipeline, so the window is a few milliseconds |
| `valkey-state` restart | Index is rebuilt from the AOF; until `state ready` and `backfill_in_progress 0`, results are incomplete | Readiness probe waits on `FT.INFO` (ADR 0007) |
| `valkey-cache` down | Suggestions and hot first pages hit `valkey-state` | Treated as misses after 100 ms |
| Query timeout | `search.default-timeout-ms` is 50000 | The service passes `TIMEOUT 200` on search commands (accepted by `FT.SEARCH` and `FT.AGGREGATE`; the range is 1 to 60000, verified) and maps a timeout error to `503 search_timeout`. `search.enable-partial-results` defaults to `yes`; `valkey-state.conf` sets it to `no` so a slow query fails instead of returning a partial page. A timeout was not reproduced in testing |
| Expensive queries | A 2-character prefix expands to many terms (`search.max-term-expansions 200`); `@name:l*` matched 112 of 408 | Suggest requires 2 characters; search terms are words, never wildcards from the user |
| Schema change | `FT.ALTER` and `FT.ALIASADD` do not exist in Search 1.3 (verified with `COMMAND LIST FILTERBY PATTERN FT.*`: `FT.AGGREGATE FT.CREATE FT.CURSOR FT.DROPINDEX FT.HYBRID FT.INFO FT.INTERNAL_UPDATE FT.SEARCH FT._DEBUG FT._LIST`) | Versioned index names, below |

**Index versions** (ADR 0007, versioned names):

1. `search/schema.py` holds the `FT.CREATE` arguments and reads the index name from `settings.search_index` (env `SEARCH_INDEX`, default `idx:products`). The index of a language is `settings.search_index_for(lang)`: `<search_index>_<lang>` (`idx:products_de`; with `SEARCH_INDEX=idx:products_v2` it is `idx:products_v2_de`), and the default-language index is `settings.search_index` itself. Every search command uses these two functions; there is no index-name constant in code. A schema change edits `search/schema.py` and sets `SEARCH_INDEX=idx:products_v2` in the deploy configuration in the same PR.
2. The pre-deploy Kubernetes Job (as `ops`) runs `flask search init` (the command of 00-platform section 5 and ci-cd): for the default index and each language of `SEARCH_LANGUAGES`, `FT.CREATE` the configured name if `FT._LIST` lacks it, then waits for `state ready` and `backfill_in_progress 0` on every one.
3. The rolling deploy switches pods to the new names; old pods keep using the old indexes until they stop.
4. The next release's Job drops every `idx:products*` index that is not one of the configured names.

Two sets of indexes over `product:` and `product_<lang>:` double index memory during the switch (408 products: small; budget it at 100,000). **Adding a language** is: add it to `ENABLED_LOCALES` and `SEARCH_LANGUAGES`, deploy (the Job creates `idx:products_<lang>`), then `flask projections rebuild product` writes the `product_<lang>:` documents and the index fills as they appear; until then the language falls back to the default index (`search_index_for` checks `FT._LIST` once per process start and when the Job is known to have finished: a missing index is a deploy error, `/healthz/read` reports it). **Changing `fold.py`** changes the stored `nameFolded` text, so it needs `flask projections rebuild product` in the same release (the queries and the documents must use the same transform); the query builder and the documents must use the same transform.

## 7. Security

- Injection: verified on the index that the attack `*) | @status:{archived}` sent raw is a syntax error (`Unexpected character at position 2`) and that `lamp | @status:{archived}` sent raw is accepted as an OR with a field clause (13 rows): raw text lets a user add operators and field clauses. Only `FILTER` keeps archived products out in that case. Through `build()` it becomes the terms `status` and `archived` and returns 0. TAG values are escaped: `brand=x} | @status:{archived}` with `category=category:x}*` returns 0. Archived products are also absent from the index because of `FILTER`, which limits the damage of any future bug.
- Every parameter is validated before building: IDs with `parse_id`, prices integers 0 to 10^11 (minor units) with an enabled currency, `minRating` 0 to 5, `q` up to 200 characters, at most 10 values per repeatable filter.
- Folded fields and attack strings (run on `idx:products` and `idx:products_zh`): `耳机} | @nameFolded:*` gives the words `耳机` and `namefolded`, 0 results; the full-width `耳机｝｜＠ｓｔａｔｕｓ：｛archived｝` is NFKC-normalised to `耳机}|@status:{archived}` and then split into `耳机`, `status`, `archived`, 0 results (no archived product returned); `㈠㈡ lamp` becomes `lamp` (13 results); `écouteurs) | (@price:[0 +inf]` gives the words `ecouteurs`, `price`, `0`, `inf`, 0 results; `$weight: 100` gives the words `weight` and `100`, so it cannot set a field weight; a 300-character word is cut to 64; `\u200f` and `\u202e` (direction marks) separate words. No query raised an error. Even if one word survived with an operator character, `escape_text` escapes it.
- Valkey ACL: covered by the `app-api` role in 00-platform section 7 (the only role definition); this feature needs keys `product:*` and `category:*` (read) with `FT.SEARCH`, `FT.AGGREGATE`, `FT.CURSOR` and `FT.INFO` on `valkey-state`, keys `cache:v1:suggest:*` and `cache:v1:search:*` on `valkey-cache`, and no channels. Index management (`FT.CREATE`, `FT.DROPINDEX`) runs only as `ops` (`flask search init`). Those two commands are in `@write @fast @search`, not `@dangerous` or `@admin`, so `+@all -@dangerous -@admin` alone lets an app user drop `idx:products` (verified, `OK`); the 00-platform role line excludes them by name, and `test_api_role_cannot_manage_indexes` checks it.
- Responses contain only active products' public fields.
- Rate limits (12): suggestions per IP, search per IP and per user.

## 8. Observability

- Metrics: `search_requests_total{endpoint,sort,fuzzy}`, `search_seconds{endpoint}` histogram, `search_zero_results_total` (after fuzzy), `search_cache_hits_total{kind}`, `search_index_docs` and `search_index_failures` from `FT.INFO`, `search_open_cursors` from `INFO search`.
- Logs: `search.query` with term count, filter names (not values), total, fuzzy flag and duration. The raw `q` is not logged (it can contain personal data); a sha256 of the normalised terms is.
- Traces: span `search.request` with children `valkey.batch` and `valkey.json.mget`.

Measured latency (Valkey time from the client, `glide_sync`, single node on the development host, 10,409 documents: the 408 seeded products, one fixture product and 10,000 synthetic documents made from reshuffled seed text with random vectors, 20 runs, the folded schema of section 3.2):

| Query | Matches | p50 | p99 |
|-------|---------|-----|-----|
| Text, relevance, `lamp`, native fields only (the old clause) | 320 | 0.56 ms | 0.64 ms |
| Text, relevance, `lamp`, native + folded | 320 | 0.61 ms | 0.64 ms |
| Text, relevance, `floor lamp`, native + folded | 171 | 0.67 ms | 0.75 ms |
| Fuzzy `%lmap%` | | 0.91 ms | 0.98 ms |
| Suggest prefix `floor la` | 171 | 0.69 ms | 0.77 ms |
| Text `modern` + price filter, `SORTBY price` | 1,430 | 46.00 ms | 46.76 ms |
| Text `set` + price filter, `SORTBY price` | 1,405 | 44.25 ms | 45.18 ms |
| Brand facet, `modern` | 1,430 | 46.31 ms | 47.50 ms |
| Brand facet, `set` | 1,405 | 44.77 ms | 45.66 ms |

The folded clause adds about 0.05 ms to a text query. Sorting and grouping cost about 32 microseconds per matching document (46 ms for 1,430), because the module fetches each matching JSON document, and the 384-number `embedding` array makes a document about 8 times larger (16.5 KB against 2 KB). (The earlier measurement on the English-model schema gave 22 microseconds per match; documents are larger now, with the folded fields and the new vector values. The comparison without `embedding` was not repeated.) Consequences:

- The 50 ms target holds while a sorted or grouped query matches up to about 1,500 products. Real queries match far fewer: `lamp` 320, `chair` 268 of 10,409.
- When the catalog passes 5,000 products, move vectors to HASH documents (ADR 0007 "Alternatives", Search 1.3 shared vector memory), keeping text and filters in the JSON documents.
- The language indexes (`product_<lang>:`, no vector) are small, so sorting and facets on them are the cheap path: about 1.5 KB per document.

## 9. Test plan (TDD)

1. Unit: `escape_tag` and `escape_text` escape every character of the `FT.INFO` punctuation list and space; property: unescaping the output gives the input. `text_clause(["lamp", "desk"], match_any=True)` is one parenthesised OR; `knn_query("", 9) == "*=>[KNN 9 @embedding $v AS dist]"`.
2. Unit: `text_terms(q, stop_words)` drops punctuation and stop words (as typed or folded: `für` with the German list), keeps Unicode letters and marks (`grün`, `हेडफ़ोन`), drops single CJK characters, caps at 8 terms of 64 characters. Property (hypothesis): every output term consists of letters, digits and combining marks only.
3. Unit: `build()` for the attack strings (`*) | @status:{archived}`, `"`, `\`, `%%%`, `=>`) contains no `|`, `(`, `)`, `%`, `{`, `}` outside the clauses it generates itself.
4. Unit: `_fuzzy` length rules; `prefix_clause(["floor", "la"]) == "@name:floor @name:la*"`.
5. Unit: `price_edges` for INR, USD, EUR, GBP, JPY (`[1000, 5000, 10000, 50000]` USD cents, `[2000, 10000, 20000, 100000]` JPY) and `nice(8675) == 10000`, `nice(54) == 50`; bucket mapping matches the `case()` expression at each edge minus 1 and at the edge.
6. Integration: `test_index_schema_matches_ft_info` (fields, types, separators, `FILTER`, `SCORE_FIELD`, language).
7. Integration: `test_stop_words_match_ft_info`.
8. Integration: `test_emulate_release_is_1_3_0` (`CONFIG GET` as `ops`) and `test_brand_facet_returns_more_than_10_groups`.
9. Integration: `test_stemmed_query_matches_singular`, `test_name_match_ranks_above_description_match`.
10. Integration: `test_attack_strings_return_nothing_unexpected`: archived and draft products never appear.
11. Integration: `test_typo_returns_results` (`chiar`, `cofee`, `necklase`), `test_short_typo_is_not_fuzzed` (`cof` stays exact).
12. Integration: `test_sorted_pages_are_stable` for all five sorts over the seed (union of 20-row pages equals one 408-row page).
13. Integration: `test_facets_match_filtered_results`: for 20 random filter combinations, brand, category and price facet counts equal counts over the returned full result set.
14. Integration: `test_suggest_prefix`, `test_suggest_uses_cache` (second call does not reach `valkey-state`: `INFO commandstats` `FT.SEARCH` calls unchanged).
15. Integration: `test_api_role_cannot_manage_indexes` (the 00-platform `app-api` role: `NOPERM` for `FT.CREATE`, `FT.DROPINDEX`, `FT._DEBUG`).
16. Integration: `test_ensure_index_creates_new_version_and_drops_old` (`SEARCH_INDEX=idx:products_v2`).
17. Integration (latency, seed): `test_search_latency_budget` p99 under 50 ms and `test_suggest_latency_budget` p99 under 20 ms over 200 requests through the Flask test client.
18. Contract: `/api/search`, `/api/search/suggest`, `/api/search/facets` response models, including `page_out_of_range`, `language`, `currency` and `Content-Language`.
19. Unit (global, `search/fold.py`): `test_fold_text` (`Écouteurs` → `ecouteurs`, `Straße` → `strasse`, `ＡＢＣ１２` → `abc12`, `İstanbul` → `istanbul`, `Crème Brûlée` → `creme brulee`, half-width `ｶﾞｰﾃﾞﾝ` → `ガーデン`, `ガ` unchanged, `이어폰` unchanged, `سَمَّاعَات` → `سماعات`); `test_cjk_bigrams` (`蓝牙耳机` → ` 蓝牙 牙耳 耳机 `, `茶` stays, ASCII unchanged); `test_fold_for_index` (`无线蓝牙耳机 降噪` → `无线 线蓝 蓝牙 牙耳 耳机 降噪`, `iPhone手机壳` → `iphone 手机 机壳`, `이어폰` → `이어 어폰`, `イヤホン` → `イヤ ヤホ ホン`); `test_fold_is_idempotent` for 10 strings including `ﬃ`, `① ② ㈠` and the empty string. (All run.)
20. Unit (global, query builder): `test_single_cjk_character_is_dropped`, `test_prefix_clause_cjk` (`蓝牙耳` → `(@nameFolded:蓝牙 @nameFolded:牙耳*)`), `test_fuzzy_leaves_cjk_exact`, `test_money_bounds_convert` (`Money(1000, "USD")`, `Money(20000, "USD")` → `@price:[92942 1859830]`; a catalog-currency bound is unchanged), `test_attack_strings_with_compatibility_characters` (`㈠`, full-width operators, direction marks produce no operator character outside the generated clauses).
21. Integration (global, per language, fixtures of 02-catalog section 5.7): `test_cjk_queries_find_documents` (`耳机`, `蓝牙耳机`, `イヤホン`, `이어폰` find their document; `机`, `花园`, `ガーデン` do not), `test_accent_insensitive_match` (`ecouteurs`, `Écouteurs`, `kopfhorer`, `Buerostuhl` and `burostuhl` find their documents), `test_arabic_vowel_marks_are_folded`, `test_hindi_words_stay_whole`, `test_language_index_stems_and_drops_stop_words` (German `Kaffeekapsel` finds `Kaffeekapseln`; `Kopfhörer für` drops `für`; every index's stop words equal `FT.INFO`), `test_language_without_stemmer_index_has_no_stop_words` (`ja`, `hi`: empty list, `NO_STEM`), `test_known_limits` (`stuhl` does not find `Bürostuhl`, `سماعة` does not find `سماعات`, `हेडफोन` does not find `हेडफ़ोन`).
22. Integration (global): `test_every_language_index_has_the_same_documents` (equal `num_docs`, 0 indexing failures), `test_missing_translation_falls_back_to_default_text`, `test_empty_tag_values_are_omitted` (`hash_indexing_failures` 0 for products without colour, material or tags), `test_price_filter_in_viewer_currency` and `test_price_buckets_in_viewer_currency` (index counts equal Python counts over displayed prices for USD, EUR, GBP, JPY on the 408 products), `test_suggest_non_english` (`ecou`, `capsules caf`, `büro`, `der kaffee`, `سما`, `耳`, `이어`).

## 10. Issue breakdown

See [`docs/issues/06-full-text-search/`](../../issues/06-full-text-search/):

1. [01-index-and-settings](../../issues/06-full-text-search/01-index-and-settings.md): `idx:products` and per-language index schema, `SEARCH_INDEX` and `SEARCH_LANGUAGES` settings, `flask search init` with versioned names, `search.*` settings, ACL check.
2. [02-query-builder](../../issues/06-full-text-search/02-query-builder.md): `search/query.py` (uses `fold.py`) with `escape_tag`/`escape_text`, stop words, folded clauses, fuzzy, prefix, OR and KNN clauses, `Money` price bounds.
3. [03-search-endpoint](../../issues/06-full-text-search/03-search-endpoint.md): `/api/search` with sorting, paging, fuzzy fallback.
4. [04-facets](../../issues/06-full-text-search/04-facets.md): facets in `/api/search` and `/api/search/facets`.
5. [05-suggest](../../issues/06-full-text-search/05-suggest.md): `/api/search/suggest` with caching and latency test.
6. [06-text-folding](../../issues/06-full-text-search/06-text-folding.md): `search/fold.py` (`fold_text`, `cjk_bigrams`, `fold_for_index`) with tests; the projector's `nameFolded` and `descriptionFolded` use it.
7. [07-language-indexes](../../issues/06-full-text-search/07-language-indexes.md): `product_<lang>` documents, `search_index_for(locale)`, stop words from `FT.INFO`, end-to-end CJK, accent, Arabic and Hindi tests.

## 11. Open questions

- Should a language without an index use the default-language index (v1) or the nearest supported language (Norwegian → Swedish, Catalan → Spanish)? v1 takes the default index: a wrong stemmer is worse than none.
- Search 1.3 may add CJK segmentation in a later release; when it does, `fold.py` can drop the pairs for that language and `nameFolded` keeps only the accent folding. Not planned.
- Facets use every filter, including their own dimension (selecting brand "Rivet" leaves one brand in the brand facet). Many shops show the other brands instead (disjunctive facets, one extra `FT.AGGREGATE` per selected dimension). v1 follows the HACKATHON wording "facets reflect the filtered result set".
