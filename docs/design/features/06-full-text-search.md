# 06. Full-text search

> HACKATHON.md: Challenge 6. Depends on: 00-platform (projector, clients, cache helper), 02-catalog (product read model, listing filters). Used by: 07-vector-search, 13-recommendations, 14-agentic-search.

## 1. Goal and scope

Shoppers type a query and get relevant products in under 50 ms, with typo tolerance, filters, sorting, facet counts and as-you-type suggestions in under 20 ms. This feature owns the search index `idx:products` (ADR 0007), its schema (`search/schema.py`), its `search.*` server settings, the query builder and escaping helpers `search/query.py` and the endpoints under `/api/search` except `/api/search/semantic` and `/api/search/by-image` (07).

Out of scope: synonyms (Valkey Search 1.3 has no synonym dictionary), spelling suggestions ("did you mean"), search analytics dashboards (08), sponsored results (05).

Module paths: `search/` means `backend/src/shop/features/search/` (conventions section 9 layout). Feature 07 adds `search/semantic.py` and `search/similar.py` there; features 02, 07, 13 and 14 import `search/query.py` rather than building query strings themselves.

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Index on product JSON: name, description, brand, tags, category, price | `FT.CREATE idx:products` (section 3.2), plus `ancestorIds`, `vendorId`, `color`, `material`, `rating`, `status`, `createdAt`, `embedding` | `test_index_schema_matches_ft_info` |
| Full-text with stemming | `LANGUAGE ENGLISH` (verified: `lamps` and `lamp` both return 13) | `test_stemmed_query_matches_singular` |
| Prefix matching | Autocomplete `@name:<prefix>*`, minimum 2 characters | `test_suggest_prefix` |
| Fuzzy matching | Fallback query with `%term%` / `%%term%%` by term length when the exact query finds nothing (section 3.4) | `test_typo_returns_results` |
| Ranked by BM25STD | `search.default-scorer bm25std` (default, verified), `SCORE_FIELD $.popularity`, name weighted 3x | `test_name_match_ranks_above_description_match` |
| Facets by category, brand, price range | Three `FT.AGGREGATE` calls in one GLIDE `Batch` with the same query string as the results | `test_facets_match_filtered_results` |
| Autocomplete (prefix query on the name) | `GET /api/search/suggest`, cached 300 s on `valkey-cache` | `test_suggest_prefix` |
| Sorting: relevance, price asc/desc, rating, newest | `FT.AGGREGATE ... SORTBY 4 @<field> <dir> @__key ASC MAX 1000` (stable across pages, verified) | `test_sorted_pages_are_stable` |
| `GET /api/search?q=...&category=...&minPrice=...&maxPrice=...&sort=...&page=...` | Section 4 | contract test |
| `GET /api/search/suggest?q=gal` | Section 4 | contract test |
| `GET /api/search/facets?q=phone` | Section 4 | contract test |
| Response format (`query,total,page,pageSize,results,facets`) | Section 4; `score` is the raw BM25STD score, see section 3.5 | contract test |
| Search returns relevant results within 50 ms | Measured p50 3.5 ms (text, 10,408 docs); sorted results scale with match count, section 8 | `test_search_latency_budget` (CI, 408 docs, p99 under 50 ms) |
| Typos still return useful results | `chiar` 0 exact, 10 fuzzy, first hit "Rivet Fun Contemporary Office Chair" (verified) | `test_typo_returns_results` |
| Facets accurately reflect the filtered result set | Facets use the exact query string of the results, including every filter | `test_facets_match_filtered_results` |
| Autocomplete responds within 20 ms | Measured p50 1.15 ms on 10,408 docs before the cache | `test_suggest_latency_budget` |
| Results can be sorted by multiple criteria | Five sorts, each with `@__key` as tie-breaker | `test_sorted_pages_are_stable` |

## 3. Data model

### 3.1 PostgreSQL

None directly. The indexed documents are the `product:<uuid>` read models projected from `products` (02-catalog section 3.1).

### 3.2 Valkey (`valkey-state`)

Keys: `idx:products` (index), `product:<uuid>` (indexed documents), `category:<uuid>` (facet names). On `valkey-cache`: `cache:v1:suggest:<sha256(normalised q)>` (300 s), `cache:v1:search:<sha256(normalised request)>` (30 s, hot queries only, section 3.6).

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

Verified with the 408 shipped products (projected as in 02-catalog) and one archived document: `num_docs 408`, `hash_indexing_failures 0`, `filter_rejected_keys 1`, `backfill_in_progress 0`, `state ready`. `FT.INFO` reports `punctuation ,.<>{}[]"':;!@#$%^&*()-+=~/\|?`, `min_stem_size 4`, `language english`, every TAG field `CASESENSITIVE 0`, and the stop words `a is the an and are as at be but by for if in into it no not of on or such that their then there these they this to was will with`.

A `FILTER` expression must name a field of the schema (`Field: 'status' not found in index schema` otherwise, verified), which is why `status` stays indexed although every indexed document is active.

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
| Price facet | `FT.AGGREGATE idx:products "<q>" APPLY "case(@price < 1000, 0, case(@price < 5000, 1000, case(@price < 10000, 5000, case(@price < 50000, 10000, 50000))))" AS bucket GROUPBY 1 @bucket REDUCE COUNT 0 AS count` | `[{"bucket": "5000", "count": "4"}, {"bucket": "1000", "count": "9"}]`, unordered: the service sorts by bucket |
| Facet names | `JSON.MGET category:<a> category:<b> $.name` | `["Lamps"]`, ... |
| Suggest | `FT.SEARCH idx:products "@name:floor @name:la*" RETURN 3 name $.slug AS slug LIMIT 0 8` | `[7, {key: {"name": ..., "slug": ...}}]` |

All result, total and facet commands for one request go into one non-atomic GLIDE `Batch` (one round trip, verified: `[13, {...}]`, then three lists of dicts). A `Batch(is_atomic=False)` is a pipeline, not `MULTI`, so it is safe on the shared client.

**Why not `FT.SEARCH ... SORTBY` with `LIMIT` paging.** `FT.SEARCH` sorts on one field, and ties change order between calls: paging `SORTBY price ASC` 20 at a time over 408 products returned 397 distinct products (11 duplicated, 11 missing), `SORTBY rating DESC` 357 (verified). `FT.AGGREGATE` with `@__key` as a second sort key returned all 408 in the same order as one large page, for price, rating and newest (verified). Relevance paging with `FT.SEARCH` was stable (ties in key order), but one code path for every sort is simpler.

**Why not `FT.SEARCH ... WITHCURSOR`.** GLIDE 2.6.0 cannot decode its reply (02-catalog section 3.2). Search results use `page`/`LIMIT` (HACKATHON's API has `page`); listings use cursors.

**Price buckets.** Both `APPLY "floor(@price / 5000) * 5000"` and nested `case()` work (verified). The design uses fixed `case()` buckets (`0-999`, `1000-4999`, `5000-9999`, `10000-49999`, `50000+`), because equal-width buckets are useless across 99 to 85,699 rupees. Verified over the whole catalog: 97, 163, 60, 81, 7, equal to a Python count over `products.json`.

### 3.3 Query builder (`search/query.py`)

User text never reaches the query string as typed. Words are extracted with `[^\W_]+` (letters and digits, Unicode-aware), lower-cased, stop words removed, at most 8 kept; filter values are escaped TAG values or integers. This module was run against the index (`test_query.py`, results in the comments of section 7):

```python
"""search/query.py: builds Valkey Search query strings from validated input (API requests, LLM tool calls).
No outside text reaches the query string except as escaped TAG or TEXT values or as word terms made of letters
and digits only. Every other module (02 listings, 07, 13, 14) builds its queries with these functions."""
import re
from dataclasses import dataclass, field

# FT.INFO idx:products stop_words (verified on Search 1.3.0). A query made only of stop words, or a
# field-scoped stop word, is a syntax error, so they are dropped before the query is built.
STOP_WORDS = frozenset(
    "a is the an and are as at be but by for if in into it no not of on or such that their then there "
    "these they this to was will with".split()
)
_TAG_SPECIAL = frozenset(",.<>{}[]\"':;!@#$%^&*()-+=~/\\|? ")
_WORD = re.compile(r"[^\W_]+")
MAX_TERMS = 8


def escape_tag(value: str) -> str:
    return "".join("\\" + ch if ch in _TAG_SPECIAL else ch for ch in value)


def escape_text(value: str) -> str:
    """One TEXT term taken as a literal word (for example from an LLM tool call). Same character list as
    escape_tag; prefer text_terms(), which drops punctuation and stop words instead."""
    return "".join("\\" + ch if ch in _TAG_SPECIAL else ch for ch in value)


def text_terms(q: str) -> list[str]:
    terms = [t.lower() for t in _WORD.findall(q)]
    return [t for t in terms if t not in STOP_WORDS][:MAX_TERMS]


def _fuzzy(term: str) -> str:
    # %t% = 1 edit, %%t%% = 2 edits. Short terms stay exact: distance 1 on 3 letters matches too much.
    if len(term) >= 8:
        return f"%%{term}%%"
    if len(term) >= 4:
        return f"%{term}%"
    return term


def text_clause(terms: list[str], fuzzy: bool = False, match_any: bool = False) -> str:
    """Terms are ANDed (/api/search) or, with match_any, ORed (the SEARCH arm of 07's FT.HYBRID)."""
    parts = []
    for t in terms:
        t = _fuzzy(t) if fuzzy else t
        parts.append(f"((@name:{t})=>{{$weight: 3.0}} | @description:{t})")
    if match_any and len(parts) > 1:
        return "(" + " | ".join(parts) + ")"
    return " ".join(parts)


def prefix_clause(terms: list[str]) -> str:
    """Autocomplete: every complete word must match, the last one is a prefix (at least 2 characters)."""
    *done, last = terms
    return " ".join([f"@name:{t}" for t in done] + [f"@name:{last}*"])


@dataclass
class Filters:
    category_id: str | None = None      # 'category:<uuid>'; matches the category and every descendant
    vendor_id: str | None = None
    brands: list[str] = field(default_factory=list)
    colors: list[str] = field(default_factory=list)
    materials: list[str] = field(default_factory=list)
    min_price: int | None = None
    max_price: int | None = None
    min_rating: float | None = None


def _any_of(alias: str, values: list[str]) -> str:
    return f"@{alias}:{{{' | '.join(escape_tag(v) for v in values)}}}"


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
        lo = "-inf" if f.min_price is None else str(int(f.min_price))
        hi = "+inf" if f.max_price is None else str(int(f.max_price))
        parts.append(f"@price:[{lo} {hi}]")
    if f.min_rating is not None:
        parts.append(f"@rating:[{float(f.min_rating)} +inf]")
    return " ".join(parts)


def build(q: str, f: Filters, fuzzy: bool = False, match_any: bool = False) -> str:
    query = " ".join(p for p in (text_clause(text_terms(q), fuzzy, match_any), filter_clause(f)) if p)
    return query or "*"


def knn_query(prefilter: str, k: int) -> str:
    """KNN over the embedding field (07): '(<prefilter>)=>[KNN k ...]', or '*=>[...]' without a filter.
    The vector is always a PARAMS value named v, never part of the string."""
    head = f"({prefilter})" if prefilter else "*"
    return f"{head}=>[KNN {int(k)} @embedding $v AS dist]"
```

Example output (verified, 1 result):

```
((@name:office)=>{$weight: 3.0} | @description:office) ((@name:chairs)=>{$weight: 3.0} | @description:chairs) @ancestorIds:{category\:018cc251\-f400\-794c\-aa0c\-5c9f6fe6990c} @brand:{Rivet | Stone\ \&\ Beam} @price:[1000 20000]
```

Notes:

- Words in a query are ANDed (Valkey Search default). `floor lamp` gives 7 results, `lamp` 13.
- Stop words break queries: `the` alone, `(the | lamp)` and `@name:the` all fail with `Invalid Query Syntax`, while `the lamp` works (verified). `test_stop_words_match_ft_info` compares `STOP_WORDS` with `FT.INFO`.
- When no term is left (`q = "the"`), `/api/search` returns `total: 0` without querying; `build()` returning `*` is only used by listings without text.
- Tokenisation of the index splits on the same punctuation the builder drops, so `women's` becomes the terms `women`, `s`, as the index stores it.
- `escape_tag` and `escape_text` live here and nowhere else (conventions section 8). There is no `search/escape.py`.
- `match_any=True` gives `(t1 | t2)` for 07's hybrid `SEARCH` arm; `knn_query()` gives the KNN form 07 uses for semantic search without terms and for similar products.

### 3.4 Typo tolerance

`search.fuzzy-max-distance` is 3 (verified default). Distance 3 on a short word matches most of the catalog (`%%%lmpa%%%` matched 315 of 408), distance 2 is noisy for 5-letter words (`%%chiar%%` 66), distance 1 is useful (`%chiar%` 10, first result an office chair; transpositions count as one edit). Rule:

1. Run the exact query (stemmed terms).
2. If `total == 0` and the query has text terms, run it again with `fuzzy=True`: terms of 4 to 7 characters get one edit, 8 or more two edits, shorter terms stay exact.
3. The response sets `"fuzzy": true` so the frontend can say "showing results for similar words".

Verified: `cofee` 0 then 21, `sandls` 0 then 4, `necklase` (two edits) 7. Fuzzy terms keep their filters (`%chiar%` with `@price:[1000 20000]` returned 6).

### 3.5 Scores

`score` in the response is the BM25STD score multiplied by `popularity` and the `$weight` boosts, as returned by `ADDSCORES` (for example 17.08 for the top `lamp` result, 35.92 for `floor lamp`). It is unbounded and only comparable within one response; HACKATHON's example value `0.95` suggests a 0 to 1 range that Search 1.3 does not produce. Sorted (non-relevance) results return `score: null`.

### 3.6 Caching

- Suggestions: `SET cache:v1:suggest:<sha256(normalised q)> <json> EX 300` on `valkey-cache`. The normalised key is the joined `text_terms(q)`. Hot prefixes (`ga`, `lam`) come from the cache; misses cost about 1 ms of Valkey time. New products show up in suggestions within 300 s.
- Search: only the first page of an unfiltered or category-filtered query is cached, `EX 30`, because those repeat (home page, menus). Pages past the first and queries with price ranges are not cached. Losing `valkey-cache` changes latency only.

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

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/search` | none | `q` (1 to 200 characters, required), `category`, `vendor`, `brand` (repeatable), `attr.color`, `attr.material`, `minPrice`, `maxPrice`, `minRating`, `sort` (`relevance` default, `price_asc`, `price_desc`, `rating`, `newest`), `page` (1 based, default 1), `pageSize` (1 to 50, default 20), `facets` (`true` default) | `200 {"query","total","page","pageSize","fuzzy","results":[{id,name,slug,brand,price,ratings,image,score}],"facets":{"brands":[{name,count}],"priceRanges":[{range,min,max,count}],"categories":[{id,name,count}]}}` | `400 validation_error` (missing `q`, `pageSize` > 50), `400 page_out_of_range` (`page * pageSize > 1000`), `400 invalid_id`, `400 invalid_filter`, `400 unsupported_filter`, `503 dependency_unavailable` |
| GET | `/api/search/suggest` | none | `q` (2 to 100 characters) | `200 {"query":"gal","suggestions":[{id,name,slug}]}` (up to 8) | `400 validation_error` (shorter than 2 characters after removing punctuation) |
| GET | `/api/search/facets` | none | as `/api/search` without `sort`, `page`, `pageSize` | `200 {"query","total","facets":{...}}` | as `/api/search` |

`priceRanges[].range` keeps HACKATHON's string form (`"1000-4999"`, `"50000+"`) and adds numeric `min` and `max` (`max` null for the last bucket). `categories` lists leaf categories with their names from `category:<uuid>`; a parent row is not added, because a product counts once.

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
  B->>API: GET /api/search?q=office chiar&category=...&sort=relevance&page=1
  API->>API: validate, text_terms, Filters, build(q, f)
  API->>C: GET cache:v1:search:hash (first page only)
  C-->>API: miss
  API->>V: Batch: FT.SEARCH q LIMIT 0 0, FT.AGGREGATE q ADDSCORES ... LIMIT 0 20, 3 facet FT.AGGREGATE
  V-->>API: total 0
  API->>API: build(q, f, fuzzy=True)
  API->>V: same Batch with the fuzzy query
  V-->>API: total, rows, facets
  API->>V: JSON.MGET keys card selector, JSON.MGET category keys $.name
  API->>C: SET cache:v1:search:hash json EX 30
  API-->>B: 200 results, facets, fuzzy true
```

### 5.2 Query building

```mermaid
flowchart TD
  Q["q from the request"] --> W["extract letter and digit words, lower-case"]
  W --> S["drop stop words, keep 8"]
  S --> E{"any term left?"}
  E -->|no| Z["return total 0, no Valkey call"]
  E -->|yes| T["per term: name with weight 3 OR description"]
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
  B->>API: GET /api/search/suggest?q=floor la
  API->>API: terms floor, la then prefix_clause
  API->>C: GET cache:v1:suggest:hash
  alt hit
    C-->>API: json
  else miss
    API->>V: FT.SEARCH idx:products "@name:floor @name:la*" RETURN 3 name $.slug AS slug LIMIT 0 8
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

1. `search/schema.py` holds the `FT.CREATE` arguments and reads the index name from `settings.search_index` (env `SEARCH_INDEX`, default `idx:products`). Every search command uses `settings.search_index`; there is no index-name constant in code. A schema change edits `search/schema.py` and sets `SEARCH_INDEX=idx:products_v2` in the deploy configuration in the same PR.
2. A pre-deploy Kubernetes Job (as `ops`) runs `flask search ensure-index`: `FT.CREATE` the configured name if `FT._LIST` lacks it, then waits for `state ready` and `backfill_in_progress 0`.
3. The rolling deploy switches pods to the new name; old pods keep using the old index until they stop.
4. The next release's Job drops every `idx:products*` index not equal to `settings.search_index`.

Two indexes over `product:` double index memory during the switch (408 products: small; budget it at 100,000).

## 7. Security

- Injection: verified on the index that the attack `*) | @status:{archived}` sent raw is a syntax error (`Unexpected character at position 2`) and that `lamp | @status:{archived}` sent raw is accepted as an OR with a field clause (13 rows): raw text lets a user add operators and field clauses. Only `FILTER` keeps archived products out in that case. Through `build()` it becomes the terms `status` and `archived` and returns 0. TAG values are escaped: `brand=x} | @status:{archived}` with `category=category:x}*` returns 0. Archived products are also absent from the index because of `FILTER`, which limits the damage of any future bug.
- Every parameter is validated before building: IDs with `parse_id`, prices integers 0 to 10,000,000, `minRating` 0 to 5, `q` up to 200 characters, at most 10 values per repeatable filter.
- Valkey ACL: covered by the `app-api` role in 00-platform section 7 (the only role definition); this feature needs keys `product:*` and `category:*` (read) with `FT.SEARCH`, `FT.AGGREGATE`, `FT.CURSOR` and `FT.INFO` on `valkey-state`, keys `cache:v1:suggest:*` and `cache:v1:search:*` on `valkey-cache`, and no channels. Index management (`FT.CREATE`, `FT.DROPINDEX`) runs only as `ops` (`flask search ensure-index`). Those two commands are in `@write @fast @search`, not `@dangerous` or `@admin`, so `+@all -@dangerous -@admin` alone lets an app user drop `idx:products` (verified, `OK`); the 00-platform role line excludes them by name, and `test_api_role_cannot_manage_indexes` checks it.
- Responses contain only active products' public fields.
- Rate limits (12): suggestions per IP, search per IP and per user.

## 8. Observability

- Metrics: `search_requests_total{endpoint,sort,fuzzy}`, `search_seconds{endpoint}` histogram, `search_zero_results_total` (after fuzzy), `search_cache_hits_total{kind}`, `search_index_docs` and `search_index_failures` from `FT.INFO`, `search_open_cursors` from `INFO search`.
- Logs: `search.query` with term count, filter names (not values), total, fuzzy flag and duration. The raw `q` is not logged (it can contain personal data); a sha256 of the normalised terms is.
- Traces: span `search.request` with children `valkey.batch` and `valkey.json.mget`.

Measured latency (Valkey time from the client, `glide_sync`, single node on the development host, 10,408 documents including 10,000 synthetic ones with random vectors, 20 runs):

| Query | p50 | p99 |
|-------|-----|-----|
| Text, relevance, `LIMIT 0 20` | 3.50 ms | 3.97 ms |
| Fuzzy `%lmap%` | 1.81 ms | 2.34 ms |
| Suggest prefix | 1.15 ms | 1.51 ms |
| Text + price filter, `SORTBY price` over 4,321 matches | 107.5 ms | 108.3 ms |
| Brand facet over 7,846 matches | 184.7 ms | 185.4 ms |

Sorting and grouping cost about 22 microseconds per matching document, because the module fetches each matching JSON document, and the 384-number `embedding` array makes a document about 6 times larger (17 KB against 2.7 KB). The same 10,408 documents without `embedding` sorted in 36 ms instead of 226 ms. On the shipped catalog (408 products) a sorted query over every product takes 10.5 ms. Consequences:

- The 50 ms target holds while a query matches up to about 2,000 products. The synthetic test terms matched 75% of the documents, far more than real queries.
- When the catalog passes 5,000 products, move vectors to HASH documents (ADR 0007 "Alternatives", Search 1.3 shared vector memory), keeping text and filters in the JSON documents.

## 9. Test plan (TDD)

1. Unit: `escape_tag` and `escape_text` escape every character of the `FT.INFO` punctuation list and space; property: unescaping the output gives the input. `text_clause(["lamp", "desk"], match_any=True)` is one parenthesised OR; `knn_query("", 9) == "*=>[KNN 9 @embedding $v AS dist]"`.
2. Unit: `text_terms` drops punctuation and stop words, keeps Unicode letters (`grün`), caps at 8 terms. Property (hypothesis): no output term contains a character outside `[^\W_]`.
3. Unit: `build()` for the attack strings (`*) | @status:{archived}`, `"`, `\`, `%%%`, `=>`) contains no `|`, `(`, `)`, `%`, `{`, `}` outside the clauses it generates itself.
4. Unit: `_fuzzy` length rules; `prefix_clause(["floor", "la"]) == "@name:floor @name:la*"`.
5. Unit: price bucket mapping matches the `case()` expression for 0, 999, 1000, 4999, 5000, 49999, 50000.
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
18. Contract: `/api/search`, `/api/search/suggest`, `/api/search/facets` response models, including `page_out_of_range`.

## 10. Issue breakdown

See [`docs/issues/06-full-text-search/`](../../issues/06-full-text-search/):

1. [01-index-and-settings](../../issues/06-full-text-search/01-index-and-settings.md): `idx:products` schema, `SEARCH_INDEX` setting, `ensure-index` with versioned names, `search.*` settings, ACL check.
2. [02-query-builder](../../issues/06-full-text-search/02-query-builder.md): `search/query.py` with `escape_tag`/`escape_text`, stop words, fuzzy, prefix, OR and KNN clauses.
3. [03-search-endpoint](../../issues/06-full-text-search/03-search-endpoint.md): `/api/search` with sorting, paging, fuzzy fallback.
4. [04-facets](../../issues/06-full-text-search/04-facets.md): facets in `/api/search` and `/api/search/facets`.
5. [05-suggest](../../issues/06-full-text-search/05-suggest.md): `/api/search/suggest` with caching and latency test.

## 11. Open questions

- Facets use every filter, including their own dimension (selecting brand "Rivet" leaves one brand in the brand facet). Many shops show the other brands instead (disjunctive facets, one extra `FT.AGGREGATE` per selected dimension). v1 follows the HACKATHON wording "facets reflect the filtered result set".
