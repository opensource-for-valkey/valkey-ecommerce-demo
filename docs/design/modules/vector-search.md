# Vector search (valkey-search 1.3.0 vector fields, `FT.HYBRID`)

## What it is

KNN and range queries over vectors stored in the same JSON documents and the same index as the text, tag and numeric fields. Search 1.3 adds `FLOAT16` vectors (half the memory of `FLOAT32`), `VECTOR_RANGE`, and `FT.HYBRID`, which fuses a text arm and a vector arm with reciprocal rank fusion (RRF) or a linear combination.

## Where ValkeyMarket uses it

| Use | Index and field | Query | Feature, issues |
|-----|-----------------|-------|-----------------|
| Semantic search ("something to keep my coffee warm") | `idx:products`, `$.embedding AS embedding VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE` | KNN, or `FT.HYBRID` when the query has terms in the default language | [07](../features/07-vector-search.md): `07/01`, `07/02` |
| Similar products | same | KNN on the product's own vector, same top category first | `07/03`, `13/06` |
| Cross-language queries | same (model `paraphrase-multilingual-MiniLM-L12-v2`) | KNN only (text arm skipped for non-default locales) | `07/02`, `17/06` |
| Agent semantic cache | `idx:semcache` | `VECTOR_RANGE` with radius 0.01 | [14](../features/14-agentic-search.md): `14/04` |

Embeddings are computed by a background job (not the API) and stored in PostgreSQL first; the projector copies them into the read model. A document without `$.embedding` stays in the index for text queries and is absent from KNN results.

## Commands (verified)

```
FT.CREATE idx:products ON JSON PREFIX 1 product: ... SCHEMA
  $.embedding AS embedding VECTOR HNSW 6 TYPE FLOAT16 DIM 384 DISTANCE_METRIC COSINE
  ...

FT.SEARCH idx:products "(@ancestorIds:{category\:0192...})=>[KNN 10 @embedding $v AS dist]" PARAMS 2 v <768 bytes> DIALECT 2

FT.HYBRID idx:products
  SEARCH "(@nameFolded:coffee | @nameFolded:warm) @price:[0 999900]"
  VSIM @embedding $v KNN 4 K 50 FILTER "@price:[0 999900]"
  COMBINE RRF 4 CONSTANT 60 YIELD_SCORE_AS rrf
  LOAD 1 @__key PARAMS 2 v <768 bytes>
```

- The query blob is 2 bytes per dimension for `FLOAT16` (768 bytes for 384 dims), while documents store native JSON arrays.
- A `FILTER` inside `VSIM` filters only the vector arm: repeat it in the `SEARCH` arm, or text matches ignore it.
- `VSIM ... KNN <count> K <k>`: `<count>` is the number of arguments that follow. Default `LIMIT` is 10. Don't `LOAD` the score alias.

## Traps

1. **Unit length.** The model's raw output is not unit length; `unit()` it before storing and before querying, or cosine distances drift with query length.
2. **Thresholds are model-specific.** The multilingual model puts translations at 0.24 to 0.43 and unrelated text near 0.98; the semantic cache radius became 0.01. Re-calibrate on the real catalog (issue `17-global-commerce/06`) before trusting any threshold.
3. **Model changes.** A new model ID changes the key `emb:<model>:...` and requires a rebuild; documents whose `embeddingModel` differs from the configured one omit the vector instead of mixing spaces.
4. **Memory.** Vector memory comes in 2 MB huge-page regions; `used_memory` stays near its peak after deleting many vectors from a FLAT index. HNSW is used here.
5. `VECTOR_RANGE` keeps at most `search.max-nonvector-search-results-fetched` (100 000) matches per shard.

## TDD order

1. **Unit**: `to_f16_bytes` round trip and shape check, `unit()` gives norm 1 within 1e-5, hybrid query builder repeats filters in both arms, locale chooses KNN-only.
2. **Integration, conformance** (issue `00-platform/11`): `test_float16_json_array_indexed`, `test_doc_without_vector_still_indexed`, `test_vsim_filter_applies_to_vector_arm_only` (fails if the builder stops repeating the filter), `test_hybrid_default_limit_10`.
3. **Integration, model** (marked `model`, runs in CI with the cached model): `test_model_dimension_and_unit_norm`, `test_cosine_ignores_query_length`.
4. **Integration, relevance**: coffee sentence returns 4 coffee products in the top 5; `Bürostuhl`, `办公椅`, `silla de oficina` return the office chair first; precision floors per language (issue `07/02`).
5. **Failure**: model unavailable gives `503` on `/api/search/semantic` while `/api/search` keeps working.
6. **Contract and latency**: response shape and `limit` above 50 → `400` (issue `07/02`); nightly `test_vector_latency_10k`, KNN p99 under 100 ms on 10 000 documents (issue `07/04`).
