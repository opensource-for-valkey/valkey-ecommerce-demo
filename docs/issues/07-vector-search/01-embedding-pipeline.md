---
title: "[Vector] Product embeddings: fastembed client, jobs:embed handler, projector trigger, backfill"
labels: [backend, feature:vector-search, postgres, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["00-platform/07-job-queue", "02-catalog/04-product-writes"]
estimate: 4
start: 2027-03-18
due: 2027-03-23
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) sections 3.1, 3.2 and 5.1. `clients/embed.py` (fastembed 0.9.1, `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` from `EMBED_MODEL`, 384 dimensions). The model output is not unit length (norm 3 to 7 measured), so `unit()` scales it before the float16 conversion; Valkey's `COSINE` gives the same distances either way. The file includes `emb_key(text) -> "emb:sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2:<sha256(text)>"`, `normalise_query` (NFKC, trim, casefold, collapsed whitespace) and the cached `query_vector(q)` that 07 and 14 share. Embedding text: the default-locale name without the leading brand, `Category: <leaf name in the default locale>`, the default-locale description (translations are not embedded; the model reads at most 128 tokens). The job stores little-endian float16 bytes (768) in `products.embedding` with `WHERE version = :version` and an outbox row `product.embedding_updated`; the projector emits `$.embedding` as numbers **only when `embedding_model` equals `EMBED_MODEL`** (a document whose vector came from another model stays indexed without one, so two models never share an index) and enqueues `jobs:embed` only when `changed` has `name`, `description` or `categoryId`, or `embedding_model` differs from `EMBED_MODEL`. `translations` and `prices` in `changed` never enqueue. A model change runs in this order: deploy with the new `EMBED_MODEL`, `flask projections rebuild product`, `flask embeddings backfill`, wait for `products_without_embedding` 0 (07 section 6).

## Tests to write first (red)

- [ ] Unit `test_product_text_strips_leading_brand`, `test_f16_round_trip`, `test_to_f16_bytes_rejects_wrong_shape`, `test_emb_key_uses_full_model_id` (`emb:sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2:...`), `test_unit_scales_to_length_one_and_rejects_zero`, `test_normalise_query` (`' Lamp '`, `'LAMP'`, `'ＬＡＭＰ'`, `'lamp\n'` give `lamp`).
- [ ] Integration `test_model_dimension_and_unit_norm` (384 values; the raw output is not unit length; after `unit()` the norm is 1.0 within 1e-5) and `test_cosine_ignores_query_length` (a raw and a scaled query return the same top 3, distances equal to 4 digits).
- [ ] Integration `test_embedding_omitted_when_model_differs` (the document stays in the index, absent from KNN and range results) and `test_model_change_procedure` (20-product fixture: vectors vanish after the rebuild, return after the backfill).
- [ ] Integration `test_embedding_text_default_locale_only` (a translation edit enqueues no job, a default-locale name edit does) and the query cache test: five spellings of `lamp` give one key, one model call, TTL 86400.
- [ ] Integration (PG) `test_store_embedding_skips_stale_version`, `test_short_embedding_rejected`.
- [ ] Integration `test_name_change_enqueues_embed_job`, `test_price_change_does_not_enqueue`, `test_embedding_updated_does_not_enqueue`.
- [ ] Integration `test_read_model_embedding_matches_pg_bytes` and `test_document_without_embedding_is_indexed`.
- [ ] Integration `test_backfill_embeds_all_seeded_products` (408 rows with `embedding_model` set).

## Implementation (green)

- [ ] `clients/embed.py` with `unit`, `normalise_query`, `emb_key` and `query_vector` (code in 07 section 3.2); model files (0.22 GB) baked into the image (`FASTEMBED_CACHE_PATH`); budget about 0.7 GB of memory for each process that embeds.
- [ ] Settings `EMBED_MODEL` (default the multilingual model), `SIMILAR_MAX_DISTANCE` (0.45).
- [ ] `workers/handlers/embed.py`; projector trigger in the product handler.
- [ ] `flask embeddings backfill`.
- [ ] Metrics `embed_seconds`, `embed_jobs_total`, `products_without_embedding`.

## Acceptance criteria

- [ ] After seed + backfill, `FT.SEARCH idx:products "*=>[KNN 5 @embedding $v AS dist]"` returns 5 rows for any query vector, and `products.embedding_model` is the multilingual model for all 408 products (about 4 s to embed them with batch size 64).

## Out of scope

Image embeddings (v2).
