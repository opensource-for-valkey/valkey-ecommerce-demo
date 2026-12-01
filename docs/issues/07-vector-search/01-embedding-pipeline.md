---
title: "[Vector] Product embeddings: fastembed client, jobs:embed handler, projector trigger, backfill"
labels: [backend, feature:vector-search, postgres, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["00-platform/07-job-queue", "02-catalog/04-product-writes"]
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) sections 3.1, 3.2 and 5.1. `clients/embed.py` (fastembed 0.9.1, `sentence-transformers/all-MiniLM-L6-v2`, 384 dimensions, unit length), including `emb_key(text) -> "emb:sentence-transformers/all-MiniLM-L6-v2:<sha256(text)>"` and the cached `query_vector(q)` that 07 and 14 share. Embedding text: name without the leading brand, `Category: <leaf name>`, description. The job stores little-endian float16 bytes (768) in `products.embedding` with `WHERE version = :version` and an outbox row `product.embedding_updated`; the projector emits `$.embedding` as numbers and enqueues `jobs:embed` only when `changed` has `name`, `description` or `categoryId`, or `embedding_model` differs from `EMBED_MODEL`.

## Tests to write first (red)

- [ ] Unit `test_product_text_strips_leading_brand`, `test_f16_round_trip`, `test_to_f16_bytes_rejects_wrong_shape`, `test_emb_key_uses_full_model_id`.
- [ ] Integration `test_model_dimension_and_norm`.
- [ ] Integration (PG) `test_store_embedding_skips_stale_version`, `test_short_embedding_rejected`.
- [ ] Integration `test_name_change_enqueues_embed_job`, `test_price_change_does_not_enqueue`, `test_embedding_updated_does_not_enqueue`.
- [ ] Integration `test_read_model_embedding_matches_pg_bytes` and `test_document_without_embedding_is_indexed`.
- [ ] Integration `test_backfill_embeds_all_seeded_products` (408 rows with `embedding_model` set).

## Implementation (green)

- [ ] `clients/embed.py` with `emb_key` and `query_vector`; model files baked into the image (`FASTEMBED_CACHE_PATH`).
- [ ] `workers/handlers/embed.py`; projector trigger in the product handler.
- [ ] `flask embeddings backfill`.
- [ ] Metrics `embed_seconds`, `embed_jobs_total`, `products_without_embedding`.

## Acceptance criteria

- [ ] After seed + backfill, `FT.SEARCH idx:products "*=>[KNN 5 @embedding $v AS dist]"` returns 5 rows for any query vector.

## Out of scope

Image embeddings (v2).
