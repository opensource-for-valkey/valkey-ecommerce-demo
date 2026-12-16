---
title: "[Vector] POST /api/search/by-image returns 501; nightly 10K-document vector latency test"
labels: [backend, feature:vector-search, tdd, performance]
milestone: "M3 Search and discovery"
depends_on: ["07-vector-search/02-semantic-search"]
estimate: 2
start: 2027-04-08
due: 2027-04-09
---
## Context

[07-vector-search](../../design/features/07-vector-search.md) sections 4.1 and 8. Search by image is out of scope for v1 (second model family of about 0.6 GB, anonymous binary uploads); the endpoint answers `501 not_implemented` with the standard error body. The acceptance criterion "vector search within 100 ms for 10K+ products" is checked nightly with 10,000 synthetic documents (random unit vectors) added to the seed.

## Tests to write first (red)

- [ ] Contract `test_by_image_returns_501` with `{"error":"not_implemented",...}` for any body.
- [ ] Integration (nightly) `test_vector_latency_10k`: KNN 20, filtered KNN and `FT.HYBRID` p99 under 100 ms through the Flask test client, including query embedding with the multilingual model (measured on the development host, without the Flask layer: KNN p99 0.80 ms, filtered 0.98 ms, hybrid 2.96 ms, query embedding p50 2.46 ms and p99 10.77 ms).
- [ ] Integration (nightly) `test_index_memory_report`: logs `used_memory` and `MEMORY USAGE` of a product document for the trend.

## Implementation (green)

- [ ] Route returning `501`.
- [ ] `tests/perf/load_synthetic_products.py` (uses `Batch(is_atomic=False)` in chunks of 500, deletes the keys afterwards).
- [ ] Nightly GitHub Actions job.

## Acceptance criteria

- [ ] Vector search completes within 100 ms for 10K+ products (nightly job green).

## Out of scope

The v2 image-embedding design in section 4.1 of the feature document.
