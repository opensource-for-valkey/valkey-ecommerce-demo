# 07. Vector similarity search

> HACKATHON.md: Challenge 7. Depends on: 00-platform (job queue `jobs:embed`, projector), 02-catalog (product writes and read model), 06-full-text-search (`idx:products`, query builder). Used by: 13-recommendations, 14-agentic-search.

## 1. Goal and scope

Shoppers search by meaning ("something to keep my coffee warm") and see similar products on a product page. Each product gets a 384-dimension text embedding from `sentence-transformers/all-MiniLM-L6-v2` (fastembed 0.9.1). PostgreSQL stores it (`products.embedding`, float16 bytes); the projector copies it into the read model; the `embedding` field of the shared index `idx:products` (06) indexes it as `FLOAT16` HNSW with cosine distance. Semantic search fuses keyword and vector rankings with `FT.HYBRID`.

Two services are the only way other features run vector queries (paths under `backend/src/shop/`, 06 section 1):

- `features/search/semantic.py: semantic_search(q, filters, limit)`: `FT.HYBRID` with the filter in both arms and `WINDOW`, or filtered KNN when `q` has no terms (section 3.3). Called by `GET /api/search/semantic` and by 14's `search_products` and `semantic_search` tools.
- `features/search/similar.py: similar(product_id, limit)`: same-category KNN, self removed, distance cut-off (section 3.4). Called by `GET /api/products/:id/similar`, by 13's similar-items fallback and by 14's `find_similar` tool.

Both return product keys with scores; callers fetch cards with `JSON.MGET` (02-catalog).

Out of scope for v1:

- `POST /api/search/by-image` returns `501 not_implemented` (section 4.1 explains the decision and the v2 design).
- Re-ranking with a cross-encoder, multilingual models, personalised vectors (13).

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Embeddings from a pre-trained model | fastembed 0.9.1 `sentence-transformers/all-MiniLM-L6-v2`, 384 dimensions, unit-length output (verified, norm 1.0) | `test_model_dimension_and_norm` |
| Index as `FLOAT16` | `$.embedding AS embedding VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE` in `idx:products` | `test_index_has_float16_vector_field` |
| HNSW or FLAT index | HNSW (06 section 3.2) | as above |
| Hybrid search: vector similarity with filters (category, price) | `FT.HYBRID` with the same filter in the `SEARCH` arm and in the `VSIM ... FILTER` arm (section 3.3); KNN with a filter clause when there is no text | `test_hybrid_applies_filters_to_both_arms` |
| Fuse keyword and semantic rankings with `FT.HYBRID` | `COMBINE RRF 6 CONSTANT 60 WINDOW <K> YIELD_SCORE_AS rrf` | `test_hybrid_ranks_both_arm_matches_first` |
| Similar products | `GET /api/products/:id/similar`: KNN on the product's own vector, same top-level category, self removed, distance cut-off | `test_similar_excludes_self_and_respects_cutoff` |
| `GET /api/search/semantic?q=...` | Section 4 | contract test |
| `GET /api/products/:id/similar` | Section 4 | contract test |
| `POST /api/search/by-image` | `501 not_implemented` in v1 (section 4.1) | `test_by_image_returns_501` |
| Semantic queries return relevant results without keyword matches | "something to keep my coffee warm" has 0 keyword matches (AND of terms) and returns coffee, a coffee maker and cups through the vector arm (verified) | `test_semantic_query_without_keyword_match` |
| Vector search within 100 ms for 10K+ products | 10,408 documents: KNN 20 p50 0.81 ms, p99 1.69 ms; filtered KNN p99 2.07 ms; `FT.HYBRID` p99 5.36 ms; query embedding p50 1.36 ms, p99 10.5 ms (section 8) | `test_vector_latency_10k` (nightly) |
| Similar products endpoint returns related items | Same-category filter and brand-stripped embedding text (section 3.1) | `test_similar_for_seed_products` (fixtures listed in section 9) |
| Hybrid search applies filters on top of vector results | Without `VSIM ... FILTER`, the vector arm returned a 2,499-rupee product for `maxPrice=1000`; with it, every row was at most 999 (verified) | `test_hybrid_applies_filters_to_both_arms` |
| `FT.HYBRID` ranks products matching keywords and meaning above products matching one | With `WINDOW` equal to `K`, all 20 top rows were in both arms (verified); without `WINDOW`, a product in both top-50 lists scored like a one-arm match | `test_hybrid_ranks_both_arm_matches_first` |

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

**Embedding text.** `product_text(name, brand, category_name, description)` = name without the leading brand, then `Category: <leaf category name>`, then the description. With `name + description` (the first attempt), the nearest neighbours of "365 Everyday Value, House Blend Coffee Capsules" were the same brand's decaf coffee (0.234), Pacific Rim coffee (0.283), multivitamins (0.334) and dryer sheets (0.386). With the brand removed and the category added: two coffees (0.315, 0.362), then K-Cups, Cafe Ubuntu coffee, Happy Belly coffee (0.423 to 0.478), all coffee (verified in numpy over the 408 products). A change of name, description or category re-embeds the product.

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

Keys: `product:<uuid>` (`$.embedding`, an array of 384 numbers), `idx:products` (field `embedding`, index name from `settings.search_index`, 06 section 6), `jobs:embed` (00-platform queue). On `valkey-cache`: `emb:<model>:<sha256(text)>` (float16 bytes, `EX 86400`), with `<model>` the full model ID `sentence-transformers/all-MiniLM-L6-v2`. The key is built only by `emb_key()` below, which 07 and 14 share.

`clients/embed.py` (run; output in the comments of the test plan):

```python
"""clients/embed.py: text embeddings for products and queries (fastembed 0.9.1)."""
import hashlib

import numpy as np
from fastembed import TextEmbedding
from glide_sync import ExpirySet, ExpiryType

from shop.clients import valkey

MODEL = "sentence-transformers/all-MiniLM-L6-v2"   # settings.embed_model (EMBED_MODEL) defaults to this
DIM = 384
QUERY_TTL = 86400
_model: TextEmbedding | None = None


def model() -> TextEmbedding:
    global _model
    if _model is None:  # loaded lazily after fork, like the Valkey clients
        _model = TextEmbedding(MODEL)
    return _model


def product_text(name: str, brand: str, category_name: str, description: str) -> str:
    # The brand is dropped from the front of the name: otherwise products of one brand look alike
    # ("365 Everyday Value" coffee was closer to its dryer sheets than to other brands' coffee).
    for prefix in (brand + ", ", brand + " "):
        if name.lower().startswith(prefix.lower()):
            name = name[len(prefix):]
            break
    return f"{name}. Category: {category_name}. {description}"


def to_f16_bytes(vec) -> bytes:
    """Little-endian float16, 768 bytes: products.embedding and the query vector for idx:products."""
    arr = np.asarray(vec, dtype="<f2")
    if arr.shape != (DIM,):
        raise ValueError(f"expected {DIM} dimensions, got {arr.shape}")
    return arr.tobytes()


def from_f16_bytes(blob: bytes) -> list[float]:
    """products.embedding -> JSON numbers for the read model (exact: every float16 is a float64)."""
    return np.frombuffer(blob, dtype="<f2").astype(float).tolist()


def embed_query(text: str) -> bytes:
    return to_f16_bytes(next(model().embed([text])))


def emb_key(text: str) -> str:
    """valkey-cache key of a query vector: emb:<full model id>:<sha256(text)>. The only place the key is built."""
    return f"emb:{MODEL}:{hashlib.sha256(text.encode()).hexdigest()}"


def query_vector(q: str) -> bytes:
    """Cached query embedding (07 semantic search, 14 tools). Normalises once so both features share entries."""
    text = q.strip().lower()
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

fastembed normalises MiniLM output to unit length, so cosine distance is `1 - dot product`. The model files (about 90 MB, `size_in_GB 0.09` in fastembed's model list) are downloaded at image build time into `FASTEMBED_CACHE_PATH`, so pods do not download at start-up.

Commands (verified on `valkey/valkey-bundle:9.2-alpine`; GLIDE 2.6.0 replies):

| Purpose | Command | Reply |
|---------|---------|-------|
| Query vector cache | `SET emb:sentence-transformers/all-MiniLM-L6-v2:<sha256(text)> <768 bytes> EX 86400`, `GET ...` (key from `emb_key()`) | `OK`; the same bytes back |
| Product vector | `JSON.GET product:<uuid> $.embedding` | `[[0.0063858, ...]]`: an array holding the array, so take element 0 |
| KNN | `FT.SEARCH idx:products "*=>[KNN 20 @embedding $v AS dist]" PARAMS 2 v <bytes> SORTBY dist RETURN 3 name price dist DIALECT 2` | `[20, {key: {"name": ..., "price": ..., "dist": "0.6096..."}}]` |
| Filtered KNN | `FT.SEARCH idx:products "(@ancestorIds:{<id>} @price:[0 1000])=>[KNN 20 @embedding $v AS dist]" PARAMS 2 v <bytes> SORTBY dist RETURN 3 name price dist DIALECT 2` | as above, only rows matching the filter |
| Hybrid | `FT.HYBRID idx:products SEARCH "<text and filters>" VSIM @embedding $v KNN 2 K 50 FILTER 1 "<filters>" COMBINE RRF 6 CONSTANT 60 WINDOW 50 YIELD_SCORE_AS rrf LOAD 3 @__key @name @price LIMIT 0 20 PARAMS 2 v <bytes>` | `[{"__key": ..., "rrf": "0.0322...", "name": ..., "price": ...}, ...]` (no total) |
| Range | `FT.SEARCH idx:products "@embedding:[VECTOR_RANGE 0.4 $v]=>{$YIELD_DISTANCE_AS: dist}" PARAMS 2 v <bytes> SORTBY dist LIMIT 0 20 RETURN 2 name dist DIALECT 2` | rows within distance 0.4 |
| Wrong vector size | any of the above with a 4-byte-per-dimension vector | error `query vector blob size (...) does not match index's expected size (768)` |

`HYBRID_POLICY ADHOC_BF` inside the KNN clause and `POLICY ADHOC` / `POLICY BATCHES` in a counted `VSIM ... FILTER 3 "<filters>" POLICY ADHOC` are accepted (verified); on the 408-product catalog `ADHOC_BF` and the planner's default returned the same 5 rows. The design leaves the choice to the planner (`search.prefiltering-threshold-ratio 0.001`) and records `HYBRID_POLICY` as a tuning knob.

### 3.3 Semantic search query

1. `terms = text_terms(q)` (06 section 3.3). `filters = filter_clause(Filters(...))`.
2. Query vector: `query_vector(q)` (section 3.2): `GET emb_key(q.strip().lower())` on `valkey-cache`; on a miss, `embed_query` and `SET ... EX 86400`.
3. With terms: `FT.HYBRID` where the `SEARCH` arm is `build(q, f, match_any=True)`, that is `(t1 | t2 | ...) <filters>` (terms ORed, each `((@name:t)=>{$weight: 3.0} | @description:t)`), and the `VSIM` arm has `FILTER 1 "<filters>"` when there are filters. Terms are ORed in the hybrid arm, unlike `/api/search`, because natural-language questions rarely contain every word of a product ("keep", "my", "warm"); the vector arm supplies the meaning.
4. Without terms (every word a stop word): KNN with `knn_query(filters, limit)` (06), that is `(<filters>)=>[KNN <k> ...]`, or `*=>[KNN ...]` without filters.
5. `K = 50`, `WINDOW 50`, `LIMIT 0 <limit>` with `limit` at most 50.
6. Cards through `JSON.MGET` with the card selector (02-catalog), dropping inactive rows.

The service (verified on `valkey/valkey-bundle:9.2-alpine` through `glide_sync` 2.6.0 with the 408 seeded documents and random vectors):

```python
"""features/search/semantic.py: semantic and hybrid product search. Used by GET /api/search/semantic and by
14's search_products / semantic_search tools. Returns keys and scores; callers fetch cards with JSON.MGET."""
from dataclasses import dataclass

from shop.clients import embed, valkey
from shop.features.search import query
from shop.settings import settings

K = 50          # candidates per arm; WINDOW = K so RRF sees every candidate of both arms


@dataclass
class SemanticResult:
    mode: str                          # "hybrid" or "vector"
    hits: list[tuple[str, float]]      # (product key, score), best first; score = RRF or 1 - cosine distance


def semantic_search(q: str, f: query.Filters, limit: int = 20) -> SemanticResult:
    if not 1 <= limit <= 50:
        raise ValueError("limit must be 1 to 50")
    vec = embed.query_vector(q)
    filters = query.filter_clause(f)
    if query.text_terms(q):
        args = ["FT.HYBRID", settings.search_index,
                "SEARCH", query.build(q, f, match_any=True),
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

Why the filter goes in both arms: each arm only sees its own filter. `SEARCH "coffee @price:[0 1000]"` without a `VSIM` filter let the vector arm add a 2,499-rupee product; with `FILTER 1 "@price:[0 1000]"` in `VSIM` the maximum was 999. The reverse also holds: `SEARCH "*"` with a filtered `VSIM` arm returned products at 6,099 and 34,599 rupees from the keyword arm (verified). The no-terms case therefore uses a filtered KNN, not `FT.HYBRID` with `*`.

Why `WINDOW` equals `K`: RRF only counts a document for an arm if it is inside that arm's window. Without `WINDOW`, a product ranked 14th by keywords and present in the vector top 50 scored 0.0164, the score of a one-arm match, and ranked below one-arm matches. With `WINDOW 50` every one of the top 20 rows was in both arms' top 50 and no both-arm row ranked below a one-arm row (verified). `COMBINE RRF 6` counts the six tokens `CONSTANT 60 WINDOW 50 YIELD_SCORE_AS rrf`.

### 3.4 Similar products

1. `JSON.GET product:<uuid> $.embedding $.ancestorIds $.status`; `404` if missing or not active; `200 {"items": []}` if the product has no embedding yet.
2. Top-level category = last ID in `ancestorIds`.
3. `FT.SEARCH idx:products "(@ancestorIds:{<top>})=>[KNN <limit + 1> @embedding $v AS dist]" PARAMS 2 v <bytes> SORTBY dist RETURN 1 dist DIALECT 2`.
4. Drop the product itself (its distance is about 6e-08, not exactly 0; drop by key), drop rows with `dist > 0.5`, keep `limit` (default 8, at most 20).
5. Cards through `JSON.MGET` (in the caller).

The service (verified like `semantic_search` above):

```python
"""features/search/similar.py: products most like a given product. Used by GET /api/products/:id/similar,
13's similar-items fallback and 14's find_similar tool."""
import json

from shop.clients import embed, valkey
from shop.errors import NotFound
from shop.features.search import query
from shop.settings import settings

MAX_DISTANCE = 0.5


def similar(product_id: str, limit: int = 8, same_category: bool = True) -> list[tuple[str, float]]:
    """(product key, cosine distance) nearest first, without the product itself and without rows over
    MAX_DISTANCE. product_id is the API ID, which is also the key ('product:<uuid>'). NotFound when the
    product is missing or not active; [] when it has no embedding yet."""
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
    return [(k, d) for k, d in hits if k != product_id and d <= MAX_DISTANCE][:limit]
```

HACKATHON's `VECTOR_RANGE 0.2` returned only the product itself on this catalog (verified); at 0.4 it returned 5, at 0.5, 11. A range query also has no upper bound on rows per shard short of `search.max-nonvector-search-results-fetched` (100000). KNN with `limit + 1` bounds the work and the cut-off removes weak matches. Same-category filtering removes cross-category neighbours that share a brand; it does not remove same-category noise (dryer sheets and coffee are both in Grocery), which is why the embedding text also drops the brand.

### 3.5 HACKATHON.md examples this design does not copy

| HACKATHON.md (Challenge 7) | Problem | This design |
|----------------------------|---------|-------------|
| Separate `idx:product_vectors` | Indexes the text fields twice (ADR 0007) | One `idx:products` |
| `FT.HYBRID ... SEARCH "thermos \| insulated \| mug" VSIM ...` with filters only in `SEARCH` | The vector arm ignores the `SEARCH` filters and adds out-of-range products (2,499 rupees for a 1,000 limit) | Filters in both arms (`VSIM ... FILTER 1 "<filters>"`) |
| `COMBINE RRF 4 CONSTANT 60 YIELD_SCORE_AS rrf` with `K 20` | The arm window is smaller than the candidates it fuses; a product in both top-50 lists scored like a one-arm match | `COMBINE RRF 6 CONSTANT 60 WINDOW <K> YIELD_SCORE_AS rrf` |
| Similar products with `VECTOR_RANGE 0.2` | Returns only the product itself on this catalog; the reply then has nothing to show | KNN `limit + 1`, self dropped by key, cut-off 0.5 |
| `JSON.GET product:... $.embedding` then use it as the query vector | The reply is `[[...]]` (array of arrays) of JSON numbers; it must be unwrapped and packed as little-endian float16 | `from_f16_bytes` / `to_f16_bytes` (section 3.2) |
| Embedding the product description as is | Names start with the brand, so a brand's products cluster together (coffee next to dryer sheets) | `product_text()` drops the leading brand and adds the category |

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/search/semantic` | none | `q` (2 to 200 characters), `category`, `brand`, `minPrice`, `maxPrice`, `minRating`, `attr.color`, `attr.material`, `limit` (1 to 50, default 20) | `200 {"query","mode":"hybrid"\|"vector","results":[{id,name,slug,brand,price,ratings,image,score}]}`, `score` = RRF score (`hybrid`) or `1 - dist` (`vector`) | `400 validation_error`, `400 invalid_id`, `400 invalid_filter`, `503 embedding_unavailable` (model failed to load), `503 dependency_unavailable` |
| GET | `/api/products/:id/similar` | none | `limit` (1 to 20, default 8), `sameCategory` (`true` default) | `200 {"productId","items":[card + distance]}` | `400 invalid_id`, `404 not_found` |
| POST | `/api/search/by-image` | none | any | `501 {"error":"not_implemented","message":"Search by image is not available yet","details":{}}` | |

`/api/search/semantic` has no pagination: it returns a ranked shortlist; `FT.HYBRID` has no total. Rate-limited per IP and per user (12), because each uncached query costs an embedding (about 1 to 10 ms of CPU).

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

The projector enqueues `jobs:embed` when the event payload's `changed` contains `name`, `description` or `categoryId`, or when the row's `embedding_model` differs from `EMBED_MODEL`. An `embedding_updated` event never enqueues a job, so the job does not loop. Until the new vector lands, the read model keeps the old one; a new product has no `embedding` and is still found by keyword search (a document without the vector path is indexed, ADR 0007).

`flask embeddings backfill` pages through the "products without a current embedding" query and enqueues one job per product; it is how the 408 seeded products get vectors and how a model change is rolled out (set `EMBED_MODEL`, run the backfill). Embedding all 408 products took 5.8 s on the development host with batch size 64.

### 5.2 Semantic search

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant C as valkey-cache
  participant V as valkey-state
  B->>API: GET /api/search/semantic?q=something to keep my coffee warm&maxPrice=1500
  API->>API: text_terms, filter_clause
  API->>C: GET emb:model:sha256(q)
  alt miss
    API->>API: embed_query(q)
    API->>C: SET emb:model:sha256(q) bytes EX 86400
  end
  API->>V: FT.HYBRID SEARCH terms ORed with filters, VSIM ... FILTER 1 filters, RRF WINDOW 50
  V-->>API: rows with __key and rrf
  API->>V: JSON.MGET keys card selector
  API-->>B: 200 mode hybrid, results
```

### 5.3 Choosing the query form

```mermaid
flowchart TD
  A["q, filters"] --> B{"text terms left after stop words?"}
  B -->|yes| C["FT.HYBRID: SEARCH terms ORed plus filters, VSIM with FILTER when filters exist"]
  B -->|no| D{"filters?"}
  D -->|yes| E["FT.SEARCH filters then KNN"]
  D -->|no| F["FT.SEARCH all then KNN"]
  C --> G["JSON.MGET cards, drop inactive"]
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
| Model changed (`EMBED_MODEL`) | Mixed vectors from two models in one index | Backfill rewrites every product; until done, `embedding_model` differs. For a different dimension, a new index version is required (06 section 6) |
| Document memory | The JSON array costs about 14.4 KB per product in the keyspace (`MEMORY USAGE` 17032 bytes with it, 2656 without) and slows sorted queries (06 section 8) | Move vectors to HASH documents past 5,000 products (ADR 0007 "Alternatives") |

## 7. Security

- `q` is validated (2 to 200 characters) and only reaches Valkey Search as builder output (06 section 7) and as a vector parameter; the vector is bytes in `PARAMS`, never in the query string.
- The cache key is `sha256` of the normalised text, so raw queries are not visible in `valkey-cache` key names.
- Embeddings are derived from public product text; they are not exposed by any endpoint (`GET /api/products/:id` omits `embedding`).
- `by-image` accepts no upload in v1, so there is no file-parsing surface.
- Rate limits (12) on `/api/search/semantic` protect API CPU.

## 8. Observability

- Metrics: `embed_seconds{kind="query"|"product"}` histogram, `embed_cache_hits_total`, `embed_jobs_total{result}`, `products_without_embedding` (gauge from the backfill query, every 5 minutes), `semantic_search_seconds{mode}`, `similar_results_count` histogram (to tune the 0.5 cut-off).
- Logs: `embed.job` with product ID, version, duration, `applied` true or false; never the text.
- Traces: `embed.query`, `valkey.ft.hybrid`, `valkey.ft.search.knn`.

Measured on 10,408 documents (10,000 synthetic documents with random unit vectors plus the 408 seeded products), single Valkey node on the development host, 20 runs each:

| Query | p50 | p99 |
|-------|-----|-----|
| KNN 20 | 0.81 ms | 1.69 ms |
| KNN 20 + price filter | 1.78 ms | 2.07 ms |
| `FT.HYBRID` RRF K 20, LIMIT 20 | 5.07 ms | 5.36 ms |
| `VECTOR_RANGE 0.5` | 0.19 ms | 0.22 ms |
| Query embedding (fastembed, 50 runs) | 1.36 ms | 10.50 ms |

Random vectors spread evenly, so these numbers are a lower bound for range queries (few neighbours within 0.5) and representative for KNN.

## 9. Test plan (TDD)

1. Unit: `product_text` strips a leading brand with `", "` or `" "`, case-insensitively, and leaves other names alone (`"House Blend Coffee Capsules, 12 ct. Category: Coffee. Medium roast."`).
2. Unit: `to_f16_bytes` returns 768 bytes and rejects other shapes; `from_f16_bytes(to_f16_bytes(v))` round-trips the float16 values exactly.
3. Unit: semantic query form selection (section 5.3) for terms or no terms and filters or no filters; the hybrid `SEARCH` arm ORs the terms and repeats the filters in `VSIM FILTER`; `WINDOW` equals `K`. `emb_key("lamp") == "emb:sentence-transformers/all-MiniLM-L6-v2:" + sha256("lamp")`.
4. Integration (model): `test_model_dimension_and_norm`: 384 values, norm 1.0 within 1e-5.
5. Integration (PG): `test_store_embedding_skips_stale_version`, `test_short_embedding_rejected`.
6. Integration (projector + jobs): `test_name_change_enqueues_embed_job`, `test_price_change_does_not_enqueue`, `test_embedding_updated_does_not_enqueue`, `test_read_model_embedding_matches_pg_bytes`.
7. Integration: `test_index_has_float16_vector_field` (`FT.INFO`), `test_document_without_embedding_is_indexed`.
8. Integration: `test_query_vector_cache` (second call does not run the model; `GET emb_key(...)` returns the same 768 bytes, TTL 86400; `query_vector(" Lamp ")` and `query_vector("lamp")` share one key).
9. Integration: `test_semantic_query_without_keyword_match` ("something to keep my coffee warm" returns at least 3 products from `/grocery/coffee` in the top 5 with the seed embeddings).
10. Integration: `test_hybrid_applies_filters_to_both_arms` (every result within `maxPrice`; the same query without `VSIM FILTER` fails the assertion, proving the test can fail).
11. Integration: `test_hybrid_ranks_both_arm_matches_first` (compute both arms' top 50 separately; no both-arm row ranks below a one-arm row).
12. Integration: `test_similar_excludes_self_and_respects_cutoff` (calls `similar()` directly, as 13 and 14 do), `test_similar_for_seed_products`: for "Ravenna Home Metal Wrought Iron Cage ... Floor Lamp" the top 3 are lamps; for "365 Everyday Value, House Blend Coffee Capsules" the top 3 are coffee.
13. Integration: `test_wrong_vector_size_is_an_error` (guards the float16 conversion).
14. Integration (nightly): `test_vector_latency_10k`: load 10,000 synthetic documents, KNN p99 under 100 ms through the Flask test client.
15. Contract: `/api/search/semantic`, `/api/products/:id/similar`, `POST /api/search/by-image` returns `501` with the error body.

## 10. Issue breakdown

See [`docs/issues/07-vector-search/`](../../issues/07-vector-search/):

1. [01-embedding-pipeline](../../issues/07-vector-search/01-embedding-pipeline.md): `clients/embed.py`, `jobs:embed` handler, projector trigger, backfill command.
2. [02-semantic-search](../../issues/07-vector-search/02-semantic-search.md): `semantic_search()` service and `/api/search/semantic` with `FT.HYBRID`, query vector cache.
3. [03-similar-products](../../issues/07-vector-search/03-similar-products.md): `similar()` service and `/api/products/:id/similar`.
4. [04-by-image-501-and-latency](../../issues/07-vector-search/04-by-image-501-and-latency.md): `501` for by-image, nightly 10K latency test.

## 11. Open questions

- The similar-products cut-off (0.5) was chosen on 408 products embedded with the first text form; recheck it with `similar_results_count` once the brand-stripped embeddings are live.
