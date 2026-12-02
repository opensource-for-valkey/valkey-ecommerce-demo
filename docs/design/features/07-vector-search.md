# 07. Vector similarity search

> HACKATHON.md: Challenge 7. Depends on: 00-platform (job queue `jobs:embed`, projector), 02-catalog (product writes and read model, `cards()`), 06-full-text-search (`idx:products`, query builder), 17-global-commerce (viewer context 17/03, money 17/02, calibration 17/06; [ADR 0016](../adr/0016-global-commerce.md) section 7). Used by: 13-recommendations, 14-agentic-search.

## 1. Goal and scope

Shoppers search by meaning ("something to keep my coffee warm") and see similar products on a product page. Each product gets a 384-dimension text embedding from `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (fastembed 0.9.1, 0.22 GB, about 50 languages), so a shopper can search in German, Chinese or French and find a product whose own text is English. The model before this change, `all-MiniLM-L6-v2`, is English only: on the same 14 queries in 7 languages it found the right category for 0.89 of the English queries and 0.03 to 0.41 of the others (section 3.1), so it cannot serve a global catalog. PostgreSQL stores it (`products.embedding`, float16 bytes); the projector copies it into the read model; the `embedding` field of the shared index `idx:products` (06) indexes it as `FLOAT16` HNSW with cosine distance. Semantic search fuses keyword and vector rankings with `FT.HYBRID`.

Two services are the only way other features run vector queries (paths under `backend/src/shop/`, 06 section 1):

- `features/search/semantic.py: semantic_search(q, filters, limit, *, locale=None)`: `FT.HYBRID` with the filter in both arms and `WINDOW` when the viewer reads the catalog's default language, filtered KNN when `q` has no terms or the viewer's language differs (section 3.3). `filters` is the `Filters` of 06 and carries price bounds as `Money(amount, currency)` in the viewer's currency; `locale` is the viewer's. Called by `GET /api/search/semantic` and by 14's `search_products` and `semantic_search` tools.
- `features/search/similar.py: similar(product_id, limit, same_category=True)`: same-category KNN, self removed, distance cut-off `SIMILAR_MAX_DISTANCE` (section 3.4). It returns keys and distances and takes no locale or currency: the caller builds cards with `cards()` (02-catalog) in the viewer's language and currency. Called by `GET /api/products/:id/similar`, by 13's similar-items fallback and by 14's `find_similar` tool.

Both return product keys with scores; callers fetch cards with `cards()` (02-catalog), which applies the viewer's language and currency.

Out of scope for v1:

- `POST /api/search/by-image` returns `501 not_implemented` (section 4.1 explains the decision and the v2 design).
- Re-ranking with a cross-encoder, personalised vectors (13), embedding the translations (the model puts every language in one space, so product text is embedded once, in the default locale), query language detection.

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Embeddings from a pre-trained model | fastembed 0.9.1 `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, 384 dimensions. Its output is **not** unit length (norm 3 to 7 measured), so `unit()` scales it before float16 conversion; Valkey's `COSINE` metric gave identical distances for a raw and a scaled query (section 3.2) | `test_model_dimension_and_unit_norm` |
| Index as `FLOAT16` | `$.embedding AS embedding VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE` in `idx:products` | `test_index_has_float16_vector_field` |
| HNSW or FLAT index | HNSW (06 section 3.2) | as above |
| Hybrid search: vector similarity with filters (category, price) | `FT.HYBRID` with the same filter in the `SEARCH` arm and in the `VSIM ... FILTER` arm (section 3.3); KNN with a filter clause when there is no text | `test_hybrid_applies_filters_to_both_arms` |
| Fuse keyword and semantic rankings with `FT.HYBRID` | `COMBINE RRF 6 CONSTANT 60 WINDOW <K> YIELD_SCORE_AS rrf` | `test_hybrid_ranks_both_arm_matches_first` |
| Similar products | `GET /api/products/:id/similar`: KNN on the product's own vector, same top-level category, self removed, distance cut-off | `test_similar_excludes_self_and_respects_cutoff` |
| `GET /api/search/semantic?q=...` | Section 4 | contract test |
| `GET /api/products/:id/similar` | Section 4 | contract test |
| `POST /api/search/by-image` | `501 not_implemented` in v1 (section 4.1) | `test_by_image_returns_501` |
| Semantic queries return relevant results without keyword matches | "something to keep my coffee warm" has 0 keyword matches (AND of terms) and returns 4 coffee products and a kitchenware item in the top 5 through the vector arm (verified); the same request in German, Chinese, French and Spanish returns 5 of 5 coffee products (vector mode, section 3.3) | `test_semantic_query_without_keyword_match`, `test_cross_language_queries_find_english_products` |
| Vector search within 100 ms for 10K+ products | 10,409 documents: KNN 20 p50 0.66 ms, p99 0.80 ms; filtered KNN p99 0.98 ms; `FT.HYBRID` p99 2.96 ms; query embedding p50 2.46 ms, p99 10.77 ms with the larger multilingual model (section 8) | `test_vector_latency_10k` (nightly) |
| Similar products endpoint returns related items | Same-category filter, brand-stripped embedding text and a distance cut-off measured for this model (sections 3.1 and 3.4) | `test_similar_for_seed_products` (fixtures listed in section 9) |
| Hybrid search applies filters on top of vector results | Without `VSIM ... FILTER`, the vector arm returned a product of ₹23,199 for a maximum of $15.00 (`@price:[-inf 139531]` in catalog units); with it, the dearest row was ₹1,299 (verified, viewer in USD) | `test_hybrid_applies_filters_to_both_arms` |
| `FT.HYBRID` ranks products matching keywords and meaning above products matching one | With `WINDOW` equal to `K`, the 2 products in both arms' top 50 for `coffee` ranked first and every one-arm row after them (verified); without `WINDOW`, a product in both top-50 lists scored like a one-arm match (measured with the first model, not repeated) | `test_hybrid_ranks_both_arm_matches_first` |

## 3. Data model

### 3.1 PostgreSQL

From [`schema.sql`](../schema.sql):

```sql
  embedding            bytea,                                            -- float16 little-endian, 384 x 2 bytes
  embedding_model      text,
  ...
  CHECK (embedding IS NULL OR octet_length(embedding) = 768),
  CHECK ((embedding IS NULL) = (embedding_model IS NULL))
```

Verified: a 768-byte float16 vector round-trips exactly through `bytea`; a 10-byte value is rejected by the check constraint.

**Embedding text.** `product_text(name, brand, category_name, description)` = the product's **default-locale** name without the leading brand, then `Category: <leaf category name in the default locale>`, then the default-locale description. Translations are not embedded: the model maps all its languages into one space, so one vector per product serves every language, and a translation edit never re-embeds (02-catalog section 3.1). The model reads at most 128 tokens (`max_length 128` in its tokenizer settings), so a long description is cut after the first lines; the name and category come first for that reason.

Three text forms measured with the multilingual model over the 408 products (14 category queries in `en`, `de`, `fr`, `es`, `zh`, `ja`, `ar`, 98 queries; P@5 = the share of the top 5 in the right leaf category; "neighbours" = same-leaf share of each product's 5 nearest products):

| Embedding text | Nearest to "365 Everyday Value, House Blend Coffee Capsules" (distance, category) | P@5, all languages | Neighbours in the same leaf |
|----------------|-----------------------------------------------------------------------------------|--------------------|-----------------------------|
| name + description, brand kept | 0.216 coffee, 0.234 pantry, 0.296 personal care, 0.304 vitamins, 0.337 coffee | 0.633 | 0.599 |
| brand removed | 0.272 coffee, 0.297 coffee, 0.330 coffee, 0.350 spices, 0.374 coffee | 0.653 | 0.615 |
| brand removed + category (used) | 0.283, 0.324, 0.350, 0.378 coffee, then 0.395 kitchenware, 0.396 spices | 0.724 | 0.748 |

The brand is dropped because products of one brand otherwise cluster together; the category line adds 0.07 to P@5 and 0.13 to the neighbour precision. A change of name, description or category re-embeds the product. P@5 per query language for the used form against the English-only model on the same texts (`all-MiniLM-L6-v2`):

| Query language | `en` | `de` | `fr` | `es` | `zh` | `ja` | `ar` |
|----------------|------|------|------|------|------|------|------|
| `paraphrase-multilingual-MiniLM-L12-v2` | 0.89 | 0.64 | 0.74 | 0.84 | 0.81 | 0.54 | 0.60 |
| `all-MiniLM-L6-v2` | 0.89 | 0.20 | 0.41 | 0.33 | 0.11 | 0.06 | 0.03 |

(Chance is about 0.03: 34 leaf categories.) The multilingual model is as good in English and works in every tested language; Japanese and Arabic are weakest. Rare words fail: the German `Stehlampe` (floor lamp) returns earrings and stools, while `Stehleuchte` and `Lampe` return lamps (section 3.3). The calibration set of 17/06 repeats this measurement as a test, so a model change can be judged on numbers.

Statements (run against `postgres:18` with SQLAlchemy 2.1.9 + psycopg 3.3.9):

```sql
-- the embed job loads the current text
SELECT p.id, p.version, p.name, p.description, b.name AS brand_name, c.name AS category_name, p.embedding_model
FROM shop.products p JOIN shop.brands b ON b.id = p.brand_id JOIN shop.categories c ON c.id = p.category_id
WHERE p.id = :id;

-- and stores the vector only if the row did not change meanwhile
UPDATE shop.products
SET embedding = :embedding, embedding_model = :model
WHERE id = :id AND version = :version
RETURNING version;

-- backfill and model change: products without a current embedding
SELECT id FROM shop.products
WHERE status <> 'archived' AND (embedding IS NULL OR embedding_model IS DISTINCT FROM :model)
ORDER BY id
LIMIT 500;
```

The `UPDATE` with a stale `:version` returned no row; with the current one it returned the new version (verified). The job inserts an outbox row `product.embedding_updated` with `{"changed": ["embedding"]}` in the same transaction.

### 3.2 Valkey

Keys: `product:<uuid>` (`$.embedding`, an array of 384 numbers), `idx:products` (field `embedding`, index name from `settings.search_index`, 06 section 6), `jobs:embed` (00-platform queue). On `valkey-cache`: `emb:<model>:<sha256(text)>` (float16 bytes, `EX 86400`), with `<model>` the full model ID `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (`EMBED_MODEL`), so a model change never reads a vector of the old model. The key is built only by `emb_key()` below, which 07 and 14 share.

`clients/embed.py` (run on the container; the checks are listed in section 9):

```python
"""clients/embed.py: text embeddings for products and queries (fastembed 0.9.1, multilingual model)."""
import hashlib
import re
import unicodedata

import numpy as np
from fastembed import TextEmbedding
from glide_sync import ExpirySet, ExpiryType

from shop.clients import valkey
from shop.settings import settings

MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"   # settings.embed_model (EMBED_MODEL) defaults to this
DIM = 384
QUERY_TTL = 86400
_model: TextEmbedding | None = None


def model() -> TextEmbedding:
    global _model
    if _model is None:  # loaded lazily after fork, like the Valkey clients
        _model = TextEmbedding(settings.embed_model)
    return _model


def product_text(name: str, brand: str, category_name: str, description: str) -> str:
    """Default-locale text only: name without the leading brand, the leaf category's default-locale name,
    description. Translations are not embedded: the model maps every language to the same space."""
    for prefix in (brand + ", ", brand + " "):
        if name.lower().startswith(prefix.lower()):
            name = name[len(prefix):]
            break
    return f"{name}. Category: {category_name}. {description}"


def unit(vec) -> np.ndarray:
    """The multilingual model does not return unit vectors (norm 3 to 7 measured). Scale to length 1 so that
    float16 keeps its precision and 1 - dot product is the cosine distance. Valkey's COSINE metric normalises
    too: the distances of a raw and a scaled query were identical to four digits (verified)."""
    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm == 0.0:
        raise ValueError("zero vector")
    return arr / norm


def to_f16_bytes(vec) -> bytes:
    """Little-endian float16, 768 bytes: products.embedding and the query vector for idx:products."""
    arr = np.asarray(vec, dtype="<f2")
    if arr.shape != (DIM,):
        raise ValueError(f"expected {DIM} dimensions, got {arr.shape}")
    return arr.tobytes()


def from_f16_bytes(blob: bytes) -> list[float]:
    """products.embedding -> JSON numbers for the read model (exact: every float16 is a float64)."""
    return np.frombuffer(blob, dtype="<f2").astype(float).tolist()


def embed_texts(texts: list[str]) -> list[bytes]:
    return [to_f16_bytes(unit(v)) for v in model().embed(texts, batch_size=64)]


def embed_query(text: str) -> bytes:
    return embed_texts([text])[0]


def normalise_query(q: str) -> str:
    """NFKC, trim, casefold, collapsed whitespace: ' Lamp ', 'LAMP' and full-width 'ＬＡＭＰ' share one cache entry."""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", q)).strip().casefold()


def emb_key(text: str) -> str:
    """valkey-cache key of a query vector: emb:<full model id>:<sha256(text)>. The only place the key is built."""
    return f"emb:{settings.embed_model}:{hashlib.sha256(text.encode()).hexdigest()}"


def query_vector(q: str) -> bytes:
    """Cached query embedding (07 semantic search, 14 tools). Normalises once so both features share entries."""
    text = normalise_query(q)
    key = emb_key(text)
    try:
        cached = valkey.cache().get(key)
    except Exception:          # cache errors are misses (conventions section 9)
        cached = None
    if cached is not None and len(cached) == DIM * 2:
        return cached
    vec = embed_query(text)
    try:
        valkey.cache().set(key, vec, expiry=ExpirySet(ExpiryType.SEC, QUERY_TTL))
    except Exception:
        pass
    return vec
```

The model does not return unit vectors: the norm was about 3 to 4 for the first product texts and 4.4 to 6.5 for short queries (the 4.98 that feature 14 measured is inside that range). `unit()` scales every vector to length 1 before the float16 conversion, so stored vectors are comparable and `1 - dot product` is the cosine distance. Valkey's `COSINE` metric normalises as well: a raw query (norm 4.36) and its scaled copy returned the same three nearest products with the same distances (0.2384, 0.4419, 0.4813). The query normalisation (NFKC, trim, casefold, collapsed whitespace) makes `' Lamp '`, `'LAMP'` and the full-width `'ＬＡＭＰ'` one cache entry: five spellings gave 1 key, 1 model call, TTL 86400 and a 768-byte value. The model files (`size_in_GB 0.22` in fastembed's model list; 0.09 for the old model; fastembed fetches a quantised ONNX build) are downloaded at image build time into `FASTEMBED_CACHE_PATH`, so pods do not download at start-up. Loading the model plus the test process took 642 MB of resident memory; budget 0.7 GB for each process that embeds (the `api` pods embed queries; the `jobs` workers embed products).

Commands (verified on `valkey/valkey-bundle:9.2-alpine`; GLIDE 2.6.0 replies):

| Purpose | Command | Reply |
|---------|---------|-------|
| Query vector cache | `SET emb:sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2:<sha256(text)> <768 bytes> EX 86400`, `GET ...` (key from `emb_key()`, text from `normalise_query()`) | `OK`; the same bytes back |
| Product vector | `JSON.GET product:<uuid> $.embedding` | `[[0.0063858, ...]]`: an array holding the array, so take element 0 |
| KNN | `FT.SEARCH idx:products "*=>[KNN 20 @embedding $v AS dist]" PARAMS 2 v <bytes> SORTBY dist RETURN 3 name price dist DIALECT 2` | `[20, {key: {"name": ..., "price": ..., "dist": "0.6096..."}}]` |
| Filtered KNN | `FT.SEARCH idx:products "(@ancestorIds:{<id>} @price:[0 1000])=>[KNN 20 @embedding $v AS dist]" PARAMS 2 v <bytes> SORTBY dist RETURN 3 name price dist DIALECT 2` | as above, only rows matching the filter |
| Hybrid | `FT.HYBRID idx:products SEARCH "<text and filters>" VSIM @embedding $v KNN 2 K 50 FILTER 1 "<filters>" COMBINE RRF 6 CONSTANT 60 WINDOW 50 YIELD_SCORE_AS rrf LOAD 3 @__key @name @price LIMIT 0 20 PARAMS 2 v <bytes>` | `[{"__key": ..., "rrf": "0.0322...", "name": ..., "price": ...}, ...]` (no total) |
| Range | `FT.SEARCH idx:products "@embedding:[VECTOR_RANGE 0.4 $v]=>{$YIELD_DISTANCE_AS: dist}" PARAMS 2 v <bytes> SORTBY dist LIMIT 0 20 RETURN 2 name dist DIALECT 2` | rows within distance 0.4 |
| Wrong vector size | any of the above with a 4-byte-per-dimension vector | error `query vector blob size (...) does not match index's expected size (768)` |

`HYBRID_POLICY ADHOC_BF` inside the KNN clause and `POLICY ADHOC` / `POLICY BATCHES` in a counted `VSIM ... FILTER 3 "<filters>" POLICY ADHOC` are accepted (verified); on the 408-product catalog `ADHOC_BF` and the planner's default returned the same 5 rows. The design leaves the choice to the planner (`search.prefiltering-threshold-ratio 0.001`) and records `HYBRID_POLICY` as a tuning knob.

### 3.3 Semantic search query

1. `terms = text_terms(q, stop_words)` (06 section 3.3) with the stop words of `idx:products`. `filters = filter_clause(f)`, where `f.min_price` and `f.max_price` are `Money` in the viewer's currency and become catalog-currency bounds (02-catalog section 3.2).
2. Query vector: `query_vector(q)` (section 3.2): `GET emb_key(normalise_query(q))` on `valkey-cache`; on a miss, `embed_query` and `SET ... EX 86400`. The query is embedded as typed, in any language.
3. **Hybrid only for the catalog's own language.** With terms and a viewer whose language is the language of `DEFAULT_LOCALE`: `FT.HYBRID` where the `SEARCH` arm is `build(q, f, stop, match_any=True)`, that is `(t1 | t2 | ...) <filters>` (terms ORed, each the native-or-folded clause of 06), and the `VSIM` arm has `FILTER 1 "<filters>"` when there are filters. Terms are ORed in the hybrid arm, unlike `/api/search`, because natural-language questions rarely contain every word of a product ("keep", "my", "warm"); the vector arm supplies the meaning.
4. **Otherwise vector only**: without terms (every word a stop word), or when the viewer's language is not the default one, filtered KNN with `knn_query(filters, limit)` (06), that is `(<filters>)=>[KNN <k> ...]`, or `*=>[KNN ...]` without filters. The keyword arm of `FT.HYBRID` searches the default-locale text of `idx:products`; for a French or Spanish query it matches foreign words against English text by accident (the French `chaise` found a lounge chair named "Chaise") and measured worse than vectors alone. Measured on the 98 queries of section 3.1 (P@5 right category, then top-1): hybrid `en` 0.90 / 0.93, `de` 0.66 / 0.71, `fr` 0.61 / 0.79, `es` 0.56 / 0.79, `zh` 0.81 / 0.86, `ja` 0.54 / 0.64, `ar` 0.60 / 0.71; vector only `en` 0.89 / 0.93, `de` 0.64 / 0.71, `fr` 0.73 / 0.86, `es` 0.84 / 0.93, `zh` 0.81 / 0.86, `ja` 0.54 / 0.64, `ar` 0.60 / 0.71. The service picks hybrid for `en` and vector mode for the rest; the response says which in `mode`.
5. `K = 50`, `WINDOW 50`, `LIMIT 0 <limit>` with `limit` at most 50.
6. Cards through `cards()` (02-catalog) in the viewer's language and currency, dropping inactive rows.

**Cross-language queries** (verified on the container, the 408 seeded products embedded with the used text form, vector mode): the English product "Rivet Fun Contemporary Office Chair" is the first result for the German `Bürostuhl` (distance 0.467), the French `chaise de bureau` (0.238), the Chinese `办公椅` (0.222), the Japanese `オフィスチェア` (0.601), the Spanish `silla de oficina` (0.216), the Arabic `كرسي مكتب` (0.263) and the Hindi `ऑफिस की कुर्सी` (0.243). Places 2 and 3 are chairs for `fr`, `zh`, `es`, `ar` and `hi`; for `de` and `ja` they are planters, office supplies or stools, so the further the distance the weaker the tail. The coffee sentence in German, Chinese, French and Spanish returns 5 of 5 coffee products. Limits, measured: the German floor lamp `Stehlampe aus Metall` returned earrings, necklaces and a ring, and `Stehlampe` alone stools; `Stehleuchte` (5 of 5 lamps or light fixtures) and `Lampe` (5 of 5 lamps) work. The model does not know every compound word, so semantic search narrows the language gap but does not close it (section 3.1 has the per-language P@5).

The service (verified on `valkey/valkey-bundle:9.2-alpine` through `glide_sync` 2.6.0 with the 408 seeded documents and their multilingual vectors; the P@5 numbers above come from this code):

```python
"""features/search/semantic.py: semantic and hybrid product search. Used by GET /api/search/semantic and by
14's search_products / semantic_search tools. Returns keys and scores; callers fetch cards with cards() (02)."""
from dataclasses import dataclass

from shop.clients import embed, valkey
from shop.features.search import query, stopwords
from shop.settings import settings

K = 50          # candidates per arm; WINDOW = K so RRF sees every candidate of both arms


@dataclass
class SemanticResult:
    mode: str                          # "hybrid" or "vector"
    hits: list[tuple[str, float]]      # (product key, score), best first; score = RRF or 1 - cosine distance


def _text_arm_applies(locale: str | None) -> bool:
    """The keyword arm searches the default-locale text of idx:products. For a viewer in another language it
    matches foreign words against English text by accident, and measured worse than vectors alone."""
    return locale is None or locale.split("-")[0] == settings.default_locale.split("-")[0]


def semantic_search(q: str, f: query.Filters, limit: int = 20, *, locale: str | None = None) -> SemanticResult:
    """f carries the price bounds as Money in the viewer's currency (06 section 3.3); locale is the viewer's."""
    if not 1 <= limit <= 50:
        raise ValueError("limit must be 1 to 50")
    vec = embed.query_vector(q)
    filters = query.filter_clause(f)
    stop = stopwords.for_index(settings.search_index)
    if query.text_terms(q, stop) and _text_arm_applies(locale):
        args = ["FT.HYBRID", settings.search_index,
                "SEARCH", query.build(q, f, stop, match_any=True),
                "VSIM", "@embedding", "$v", "KNN", "2", "K", str(K)]
        if filters:
            args += ["FILTER", "1", filters]           # the same filter in both arms
        args += ["COMBINE", "RRF", "6", "CONSTANT", "60", "WINDOW", str(K), "YIELD_SCORE_AS", "rrf",
                 "LOAD", "1", "@__key", "LIMIT", "0", str(limit), "PARAMS", "2", "v", vec]
        rows = valkey.state().custom_command(args)
        return SemanticResult("hybrid", [(r[b"__key"].decode(), float(r[b"rrf"])) for r in rows])
    reply = valkey.state().custom_command(
        ["FT.SEARCH", settings.search_index, query.knn_query(filters, limit), "PARAMS", "2", "v", vec,
         "SORTBY", "dist", "RETURN", "1", "dist", "LIMIT", "0", str(limit), "DIALECT", "2"])
    return SemanticResult("vector", [(k.decode(), 1 - float(v[b"dist"])) for k, v in reply[1].items()])
```

Why the filter goes in both arms: each arm only sees its own filter. `SEARCH "coffee @price:[-inf 139531]"` (a $15.00 maximum for a viewer in USD, converted into catalog units) without a `VSIM` filter let the vector arm add a ₹23,199 product; with `FILTER 1` in `VSIM` the dearest row was ₹1,299 (verified, 20 rows). The reverse also holds: a `SEARCH "*"` arm next to a filtered `VSIM` arm lets the keyword arm return products outside the filter (verified with the first model: products at ₹6,099 and ₹34,599 for a ₹1,000 maximum). The no-terms case therefore uses a filtered KNN, not `FT.HYBRID` with `*`.

Why `WINDOW` equals `K`: RRF only counts a document for an arm if it is inside that arm's window. Without `WINDOW`, a product ranked 14th by keywords and present in the vector top 50 scored 0.0164, the score of a one-arm match, and ranked below one-arm matches. With `WINDOW 50` every one of the top 20 rows was in both arms' top 50 and no both-arm row ranked below a one-arm row (verified). `COMBINE RRF 6` counts the six tokens `CONSTANT 60 WINDOW 50 YIELD_SCORE_AS rrf`.

### 3.4 Similar products

1. `JSON.GET product:<uuid> $.embedding $.ancestorIds $.status`; `404` if missing or not active; `200 {"items": []}` if the product has no embedding (new, or not yet re-embedded after a model change).
2. Top-level category = last ID in `ancestorIds`.
3. `FT.SEARCH idx:products "(@ancestorIds:{<top>})=>[KNN <limit + 1> @embedding $v AS dist]" PARAMS 2 v <bytes> SORTBY dist RETURN 1 dist DIALECT 2`.
4. Drop the product itself (its distance is 0.0 to float16 precision; drop by key), drop rows with `dist > SIMILAR_MAX_DISTANCE`, keep `limit` (default 8, at most 20).
5. Cards through `cards()` (02-catalog, in the caller), which applies the viewer's language and currency.

**The cut-off, measured for the multilingual model.** `SIMILAR_MAX_DISTANCE` (setting, default **0.45**) replaces the 0.5 that was chosen for the English model, whose distances are not comparable. Over the 408 products, each against the other products of its own top-level category (the candidates of step 3):

| Cut-off | Products with at least one neighbour | Median neighbours | Share in the same leaf category |
|---------|--------------------------------------|-------------------|---------------------------------|
| 0.30 | 64% | 1 | 86% |
| 0.35 | 73% | 3 | 80% |
| 0.40 | 84% | 5 | 74% |
| **0.45** | **89%** | **8** | **65%** |
| 0.50 | 95% | 11 | 58% |
| 0.60 | 100% | 20 | 44% |

The distance from a product to its nearest same-category neighbour has percentiles 5/25/50/75/95 of 0.101, 0.182, 0.256, 0.356, 0.495. 0.45 keeps most products with a handful of neighbours and drops the tail where fewer than two in three are in the same leaf category; the demo catalog has only 12 products per leaf, so a larger catalog should re-measure with the 17/06 calibration set rather than copy this number. The service on the container: the floor lamp returned 8 results nearest 0.263 (lamp), 0.283 (lamp), 0.299 (light fixture), 0.302 (lamp); the coffee capsules 8 results 0.283, 0.324, 0.350, 0.378, all coffee; with `limit` 20 the first five products returned 0, 18, 2, 5 and 7 results, which is the cut-off working, and a product with no `embedding` returned `[]`. A product is dropped by key, because its own distance is not exactly 0.

The service (verified like `semantic_search` above, with the two products named here):

```python
"""features/search/similar.py: products most like a given product. Used by GET /api/products/:id/similar,
13's similar-items fallback and 14's find_similar tool."""
import json

from shop.clients import embed, valkey
from shop.errors import NotFound
from shop.features.search import query
from shop.settings import settings


def similar(product_id: str, limit: int = 8, same_category: bool = True) -> list[tuple[str, float]]:
    """(product key, cosine distance) nearest first, without the product itself and without rows over
    settings.similar_max_distance (default 0.45, measured for the multilingual model, section 3.4).
    product_id is the API ID, which is also the key ('product:<uuid>'). NotFound when the product is missing
    or not active; [] when it has no embedding of the current model. Returns keys: the caller builds cards in
    the viewer's language and currency with cards() (02-catalog), so no locale or currency enters here."""
    if not 1 <= limit <= 20:
        raise ValueError("limit must be 1 to 20")
    raw = valkey.state().custom_command(["JSON.GET", product_id, "$.embedding", "$.ancestorIds", "$.status"])
    doc = json.loads(raw) if raw is not None else None
    if not doc or doc["$.status"] != ["active"]:
        raise NotFound(product_id)
    if not doc["$.embedding"]:
        return []
    vec = embed.to_f16_bytes(doc["$.embedding"][0])          # [[...]]: take element 0
    prefilter = ""
    if same_category:
        top = doc["$.ancestorIds"][0].split(",")[-1]        # own category first, top-level category last
        prefilter = f"@ancestorIds:{{{query.escape_tag(top)}}}"
    reply = valkey.state().custom_command(
        ["FT.SEARCH", settings.search_index, query.knn_query(prefilter, limit + 1), "PARAMS", "2", "v", vec,
         "SORTBY", "dist", "RETURN", "1", "dist", "LIMIT", "0", str(limit + 1), "DIALECT", "2"])
    hits = [(k.decode(), float(v[b"dist"])) for k, v in reply[1].items()]
    return [(k, d) for k, d in hits if k != product_id and d <= settings.similar_max_distance][:limit]
```

HACKATHON's `VECTOR_RANGE 0.2` returned only the product itself on this catalog with the first model, and still does (re-measured for the floor lamp over all categories: radius 0.1 and 0.2 return 1 product, 0.3 returns 4, 0.4 returns 15, 0.45 returns 18, 0.5 returns 21). A range query also has no upper bound on rows per shard short of `search.max-nonvector-search-results-fetched` (100000). KNN with `limit + 1` bounds the work and the cut-off removes weak matches. Same-category filtering removes cross-category neighbours that share a brand; it does not remove same-category noise (in the first measurement dryer sheets and coffee are both in Grocery), which is why the embedding text also drops the brand: the coffee capsules' 5th nearest product is a chili powder (0.396) in the same top-level category.

### 3.5 HACKATHON.md examples this design does not copy

| HACKATHON.md (Challenge 7) | Problem | This design |
|----------------------------|---------|-------------|
| Separate `idx:product_vectors` | Indexes the text fields twice (ADR 0007) | One `idx:products` |
| `FT.HYBRID ... SEARCH "thermos \| insulated \| mug" VSIM ...` with filters only in `SEARCH` | The vector arm ignores the `SEARCH` filters and adds out-of-range products (2,499 rupees for a 1,000 limit) | Filters in both arms (`VSIM ... FILTER 1 "<filters>"`) |
| `COMBINE RRF 4 CONSTANT 60 YIELD_SCORE_AS rrf` with `K 20` | The arm window is smaller than the candidates it fuses; a product in both top-50 lists scored like a one-arm match | `COMBINE RRF 6 CONSTANT 60 WINDOW <K> YIELD_SCORE_AS rrf` |
| Similar products with `VECTOR_RANGE 0.2` | Returns only the product itself on this catalog; the reply then has nothing to show | KNN `limit + 1`, self dropped by key, cut-off `SIMILAR_MAX_DISTANCE` 0.45 |
| `JSON.GET product:... $.embedding` then use it as the query vector | The reply is `[[...]]` (array of arrays) of JSON numbers; it must be unwrapped and packed as little-endian float16 | `from_f16_bytes` / `to_f16_bytes` (section 3.2) |
| An English-only model (`all-MiniLM-L6-v2`) | Translations of one query were as far from the product as unrelated text (ADR 0016 section 7); on 98 queries the right category was found for 0.03 to 0.41 of the non-English queries | `paraphrase-multilingual-MiniLM-L12-v2` (section 3.1) |
| Embedding the product description as is | Names start with the brand, so a brand's products cluster together (coffee next to dryer sheets) | `product_text()` drops the leading brand and adds the category (P@5 0.724 against 0.633 for name and description, section 3.1) |

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/search/semantic` | none | `q` (2 to 200 characters), `category`, `brand`, `minPrice`, `maxPrice` (minor units of the viewer's currency), `minRating`, `attr.color`, `attr.material`, `limit` (1 to 50, default 20); `q` may be in any language, and the viewer's locale (`Accept-Language` or `?locale=`) and currency (`X-Currency` or `?currency=`) come from 17/03 | `200 {"query","mode":"hybrid"\|"vector","currency","results":[{id,name,slug,brand,price,priceBase,priceSource,ratings,image,score}]}` with cards from `cards()` (02-catalog), `score` = RRF score (`hybrid`) or `1 - dist` (`vector`); `Content-Language` and `Vary: Accept-Language, X-Currency` | `400 validation_error`, `400 invalid_id`, `400 invalid_filter`, `503 embedding_unavailable` (model failed to load), `503 dependency_unavailable` |
| GET | `/api/products/:id/similar` | none | `limit` (1 to 20, default 8), `sameCategory` (`true` default) | `200 {"productId","items":[card + distance]}` with cards in the viewer's language and currency; `Content-Language` and `Vary: Accept-Language, X-Currency` | `400 invalid_id`, `404 not_found` |
| POST | `/api/search/by-image` | none | any | `501 {"error":"not_implemented","message":"Search by image is not available yet","details":{}}` | |

`/api/search/semantic` has no pagination: it returns a ranked shortlist; `FT.HYBRID` has no total. Rate-limited per IP and per user (12), because each uncached query costs an embedding (about 2.5 ms of CPU at the median, 11 ms at p99 with the multilingual model). The `mode` is `vector` for viewers whose language is not the catalog's default and for queries without usable terms; the client does not need to care.

### 4.1 Search by image: out of scope for v1

Decision: `501 not_implemented` in v1. Reasons:

- It needs a second model family. MiniLM is text-only; fastembed 0.9.1 lists `Qdrant/clip-ViT-B-32-vision` (512 dimensions, 0.34 GB) with its text tower `Qdrant/clip-ViT-B-32-text` (512, 0.25 GB) (verified with `ImageEmbedding.list_supported_models()` / `TextEmbedding.list_supported_models()`). That adds about 0.6 GB to the image and memory of every API pod on a single Graviton node.
- It accepts arbitrary binary uploads on an anonymous endpoint: decoding cost, decompression bombs and abuse need a size cap, a pixel cap and a dedicated rate limit.
- The catalog's photos are product shots on white from one dataset; the value is a demo, not a shopper need in the HACKATHON acceptance criteria (which list no by-image criterion).

v2 design, when picked up: a second vector field `$.imageEmbedding AS imageEmbedding VECTOR HNSW 6 TYPE FLOAT16 DIM 512 DISTANCE_METRIC COSINE` in a new index version (06 section 6); the image job embeds the primary image after `images/confirm`; the endpoint accepts `multipart/form-data` up to 2 MB, decodes with a pixel limit, embeds with `Qdrant/clip-ViT-B-32-vision` in the jobs process (not the API process) through a request/response job, and runs KNN on `imageEmbedding`. PostgreSQL would need `image_embedding bytea CHECK (octet_length(image_embedding) = 1024)`.

## 5. Flows

### 5.1 Embedding a product

```mermaid
sequenceDiagram
  autonumber
  participant API as api
  participant PG as PostgreSQL
  participant P as projector
  participant V as valkey-state
  participant J as jobs worker
  API->>PG: UPDATE products name, description, outbox product.updated changed name
  P->>PG: SELECT projection row
  P->>V: project_json product:uuid version doc (old embedding kept)
  P->>V: XADD jobs:embed MAXLEN ~ 100000 * jobId uuid type embed payload productId
  J->>V: XREADGROUP GROUP workers ... STREAMS jobs:embed >
  J->>PG: SELECT text fields and version
  J->>J: product_text, fastembed, to_f16_bytes
  J->>PG: BEGIN, UPDATE embedding WHERE version = v, INSERT outbox product.embedding_updated, COMMIT
  alt row changed meanwhile
    J->>J: 0 rows, the newer change has its own job
  end
  J->>V: XACKDEL jobs:embed workers ACKED IDS 1 entryId
  P->>V: project_json product:uuid v+1 doc with embedding
```

The projector enqueues `jobs:embed` when the event payload's `changed` contains `name`, `description` or `categoryId`, or when the row's `embedding_model` differs from `EMBED_MODEL`. An `embedding_updated` event never enqueues a job, so the job does not loop. Until the new vector lands, the read model keeps the old one when it came from the current model; a new product has no `embedding` and is still found by keyword search (a document without the vector path is indexed, ADR 0007). The projector writes `$.embedding` only when `products.embedding_model` equals `EMBED_MODEL`: a document whose vector came from another model has no vector until the backfill reaches it (verified: a document without `embedding` stays in the index, `num_docs` 10,409 and 0 indexing failures, and is not returned by vector queries, a radius-2.0 range query covered 10,408 of 10,409).

`flask embeddings backfill` pages through the "products without a current embedding" query and enqueues one job per product; it is how the 408 seeded products get vectors and how a model change is rolled out (set `EMBED_MODEL`, run the backfill; section 6 has the order). Embedding all 408 products took 3.7 s on the development host with batch size 64 (about 9 ms each, so 100,000 products take about 15 minutes of one worker).

### 5.2 Semantic search

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant C as valkey-cache
  participant V as valkey-state
  B->>API: GET /api/search/semantic?q=something to keep my coffee warm&maxPrice=1500 with X-Currency USD and Accept-Language en
  API->>API: text_terms, filter_clause
  API->>C: GET emb:model:sha256(normalised q)
  alt miss
    API->>API: embed_query(q)
    API->>C: SET emb:model:sha256(normalised q) bytes EX 86400
  end
  API->>V: FT.HYBRID SEARCH terms ORed with filters, VSIM ... FILTER 1 filters, RRF WINDOW 50 (viewer language is the default one, else KNN with filters)
  V-->>API: rows with __key and rrf
  API->>V: JSON.MGET keys card selector
  API-->>B: 200 mode hybrid, results
```

### 5.3 Choosing the query form

```mermaid
flowchart TD
  A["q, filters, viewer locale"] --> L{"viewer language is the catalog default?"}
  L -->|no| D
  L -->|yes| B{"text terms left after stop words?"}
  B -->|yes| C["FT.HYBRID: SEARCH terms ORed plus filters, VSIM with FILTER when filters exist"]
  B -->|no| D{"filters?"}
  D -->|yes| E["FT.SEARCH filters then KNN"]
  D -->|no| F["FT.SEARCH all then KNN"]
  C --> G["cards in the viewer language and currency, drop inactive"]
  E --> G
  F --> G
```

## 6. Consistency, concurrency and failure modes

| Case | Effect | Handling |
|------|--------|----------|
| Product text edited | Old vector until the job finishes (seconds) | Accepted; keyword arm uses the new text at once |
| Two edits in quick succession | Two jobs | Version guard in `UPDATE ... WHERE version = :version`: the older job writes nothing |
| Job worker down | Vectors lag; `jobs:embed` grows | Alert on `stream_group_lag{stream="jobs:embed"}`; new products still searchable by keywords |
| Model fails to load in the API | No query vectors | `/api/search/semantic` returns `503 embedding_unavailable`; `/api/search` keeps working; readiness stays green (search is not core) |
| `valkey-cache` down | Every semantic query embeds (about 1.4 ms p50) | Treated as a miss |
| Model changed (`EMBED_MODEL`) | Mixed vectors from two models in one index give meaningless distances (same dimension, so Valkey cannot tell) | Order: (1) deploy with the new `EMBED_MODEL` (query vectors and `emb_key` change with it); (2) `flask projections rebuild product` rewrites the documents without `$.embedding` for every product whose `embedding_model` differs, which is all of them (keyword search keeps working, vector search returns nothing); (3) `flask embeddings backfill` re-embeds, and each finished product gets its vector back through `product.embedding_updated`; (4) vector search is complete when `products_without_embedding` reaches 0. The projector rule (`embedding` only when the row's model equals `EMBED_MODEL`) is what keeps two models out of one index. For a different dimension a new index version is required (06 section 6). Then re-run the 17/06 calibration set and set `SIMILAR_MAX_DISTANCE` and the semantic cache radius from it |
| Viewer language differs from the catalog's | The keyword arm of `FT.HYBRID` would match foreign words against default-locale text | Vector-only mode (section 3.3); the response says `mode: "vector"` |
| Query in a language or word the model does not know | Weak neighbours (German `Stehlampe` returned earrings and stools) | Accepted; keyword search in the viewer's language (06) and the category menu remain; a longer query with more context helps (`Stehlampe fürs Wohnzimmer` still failed; `Stehleuchte` worked) |
| Document memory | The JSON array costs about 14.4 KB per product in the keyspace (`MEMORY USAGE` 17032 bytes with it, 2656 without) and slows sorted queries (06 section 8) | Move vectors to HASH documents past 5,000 products (ADR 0007 "Alternatives") |

## 7. Security

- `q` is validated (2 to 200 characters) and only reaches Valkey Search as builder output (06 section 7) and as a vector parameter; the vector is bytes in `PARAMS`, never in the query string.
- The cache key is `sha256` of the normalised text, so raw queries are not visible in `valkey-cache` key names.
- Embeddings are derived from public product text; they are not exposed by any endpoint (`GET /api/products/:id` omits `embedding`).
- `by-image` accepts no upload in v1, so there is no file-parsing surface.
- Rate limits (12) on `/api/search/semantic` protect API CPU.

## 8. Observability

- Metrics: `embed_seconds{kind="query"|"product"}` histogram, `embed_cache_hits_total`, `embed_jobs_total{result}`, `products_without_embedding` (gauge from the backfill query, every 5 minutes), `semantic_search_seconds{mode}`, `similar_results_count` histogram (to tune `SIMILAR_MAX_DISTANCE`), `semantic_search_total{mode,language}` (how often vector mode runs and for which languages), `semantic_zero_results_total`.
- Logs: `embed.job` with product ID, version, duration, `applied` true or false; never the text.
- Traces: `embed.query`, `valkey.ft.hybrid`, `valkey.ft.search.knn`.

Measured on 10,409 documents (10,000 synthetic documents with random unit vectors plus the 408 seeded products with their multilingual vectors and one fixture product), single Valkey node on the development host, 20 runs each (50 for the embedding), the folded schema of 06:

| Query | p50 | p99 |
|-------|-----|-----|
| KNN 20 | 0.66 ms | 0.80 ms |
| KNN 20 + price filter (194 products pass) | 0.90 ms | 0.98 ms |
| `FT.HYBRID` RRF K 50, LIMIT 20 (service call) | 2.85 ms | 2.96 ms |
| `VECTOR_RANGE 0.3` and `0.45` (1 match each) | 0.20 ms and 0.19 ms | 0.22 ms and 0.21 ms |
| Query embedding (fastembed, 50 distinct texts, CPU) | 2.46 ms | 10.77 ms |

The query embedding is slower than with the old model (1.36 ms p50, 10.5 ms p99), because the multilingual model has 12 layers instead of 6; the 100 ms budget leaves room, and the query-vector cache removes repeats. Random vectors spread evenly, so these numbers are a lower bound for range queries (few neighbours within a radius: the real catalog has 18 products within 0.45 of the floor lamp, section 3.4) and representative for KNN. The latency of `FT.HYBRID` here is with `K 50`, the value the service uses; the old measurement used `K 20`.

## 9. Test plan (TDD)

1. Unit: `product_text` strips a leading brand with `", "` or `" "`, case-insensitively, and leaves other names alone (`"House Blend Coffee Capsules, 12 ct. Category: Coffee. Medium roast."`).
2. Unit: `to_f16_bytes` returns 768 bytes and rejects other shapes; `from_f16_bytes(to_f16_bytes(v))` round-trips the float16 values exactly; `unit()` returns length 1 (a raw model vector has norm 3 to 7) and rejects the zero vector; `normalise_query` maps `' Lamp '`, `'LAMP'`, `'ＬＡＭＰ'` and `'lamp\n'` to `lamp`.
3. Unit: semantic query form selection (section 5.3) for terms or no terms and filters or no filters; the hybrid `SEARCH` arm ORs the terms and repeats the filters in `VSIM FILTER`; `WINDOW` equals `K`. `emb_key("lamp") == "emb:sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2:" + sha256("lamp")`. `semantic_search(..., locale="de")` takes the vector-only path although the query has terms; `locale="en"` and `locale=None` take the hybrid path.
4. Integration (model): `test_model_dimension_and_unit_norm`: 384 values; the raw output has a norm other than 1 (guards the assumption behind `unit()`); after `unit()` the norm is 1.0 within 1e-5; `test_cosine_ignores_query_length` (a raw and a scaled query return the same top 3 with distances equal to 4 digits).
5. Integration (PG): `test_store_embedding_skips_stale_version`, `test_short_embedding_rejected`.
6. Integration (projector + jobs): `test_name_change_enqueues_embed_job`, `test_price_change_does_not_enqueue`, `test_embedding_updated_does_not_enqueue`, `test_read_model_embedding_matches_pg_bytes`.
7. Integration: `test_index_has_float16_vector_field` (`FT.INFO`), `test_document_without_embedding_is_indexed`.
8. Integration: `test_query_vector_cache` (second call does not run the model; `GET emb_key(...)` returns the same 768 bytes, TTL 86400; `query_vector(" Lamp ")`, `query_vector("LAMP")` and `query_vector("ＬＡＭＰ")` share one key and one model call).
9. Integration: `test_semantic_query_without_keyword_match` ("something to keep my coffee warm" returns at least 3 products from `/grocery/coffee` in the top 5 with the seed embeddings; it returned 4), `test_cross_language_queries_find_english_products` (for `Bürostuhl`, `chaise de bureau`, `办公椅`, `オフィスチェア`, `silla de oficina`, `كرسي مكتب`, `ऑफिस की कुर्सी` the product "Rivet Fun Contemporary Office Chair" is first; the coffee sentence in `de`, `zh`, `fr`, `es` returns 5 of 5 coffee products), `test_cross_language_precision_floor` (P@5 over the 98-query set of 17/06 stays at or above 0.85 of the English value for `es`, `zh` and 0.7 for `fr`, `de` and 0.55 for `ja`, `ar`: the measured values were 0.84, 0.81, 0.74, 0.64, 0.54, 0.60 against 0.89 English, so the floors are set about 0.05 below).
10. Integration: `test_hybrid_applies_filters_to_both_arms` (every result within `maxPrice`; the same query without `VSIM FILTER` fails the assertion, proving the test can fail).
11. Integration: `test_hybrid_ranks_both_arm_matches_first` (compute both arms' top 50 separately; no both-arm row ranks below a one-arm row).
12. Integration: `test_similar_excludes_self_and_respects_cutoff` (calls `similar()` directly, as 13 and 14 do; no returned distance above `SIMILAR_MAX_DISTANCE`; with `limit` 20 some product returns fewer than 20 results), `test_similar_for_seed_products`: for "Ravenna Home Metal Wrought Iron Cage ... Floor Lamp" the top 3 are two lamps and a ceiling light fixture (distances 0.263, 0.283, 0.299, all under `/lighting`); for "365 Everyday Value, House Blend Coffee Capsules" the top 3 are coffee (0.283, 0.324, 0.350); `test_similar_cutoff_calibration` (17/06 set: at 0.45 the median product has at least 5 neighbours and at least 60% of them are in its own leaf category).
13. Integration: `test_wrong_vector_size_is_an_error` (guards the float16 conversion).
14. Integration (nightly): `test_vector_latency_10k`: load 10,000 synthetic documents, KNN p99 under 100 ms through the Flask test client.
15. Contract: `/api/search/semantic` (with `Accept-Language` and `X-Currency`: `mode`, cards in the viewer's currency), `/api/products/:id/similar`, `POST /api/search/by-image` returns `501` with the error body.
16. Integration (global): `test_embedding_omitted_when_model_differs` (a product whose `embedding_model` is not `EMBED_MODEL` is projected without `$.embedding`, stays in `idx:products`, and is absent from KNN and range results), `test_model_change_procedure` (switch the model on a 20-product fixture: all vectors vanish after the rebuild, return after the backfill, `products_without_embedding` 0), `test_semantic_filters_in_viewer_currency` (a `Money(1500, "USD")` maximum returns only products at or under `@price:[-inf 139531]`; without `VSIM FILTER` the same request returns a dearer product).

## 10. Issue breakdown

See [`docs/issues/07-vector-search/`](../../issues/07-vector-search/):

1. [01-embedding-pipeline](../../issues/07-vector-search/01-embedding-pipeline.md): `clients/embed.py`, `jobs:embed` handler, projector trigger, backfill command.
2. [02-semantic-search](../../issues/07-vector-search/02-semantic-search.md): `semantic_search()` service and `/api/search/semantic` with `FT.HYBRID`, query vector cache.
3. [03-similar-products](../../issues/07-vector-search/03-similar-products.md): `similar()` service and `/api/products/:id/similar`.
4. [04-by-image-501-and-latency](../../issues/07-vector-search/04-by-image-501-and-latency.md): `501` for by-image, nightly 10K latency test.

## 11. Open questions

- The similar-products cut-off (0.45) was measured on 408 products with 12 per leaf category; recheck it with `similar_results_count` and the 17/06 calibration set when the catalog grows or the model changes.
- Hybrid mode runs for the default language only. A language-specific keyword arm would need the vector field in each language index (more vector memory, ADR 0007 alternatives); v1 accepts vector-only for other languages, which measured as good or better.
