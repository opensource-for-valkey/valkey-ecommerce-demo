# ADR 0007: One Valkey Search index over product read models

- Status: accepted
- Date: 2026-11-30

## Context

HACKATHON.md defines two indexes on the same `product:` keys: `idx:products` (text, tags, numerics) for Challenge 6 and `idx:product_vectors` (text + vector) for Challenge 7. Two indexes over the same keys index the text fields twice and must be kept in step.

## Decision

- One index, `idx:products`, on `valkey-state`, over the projector-maintained `product:<uuid>` JSON documents, created by the `ops` ACL user:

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

- Verified on Search 1.3.0: a document without `$.embedding` is still indexed (`num_docs` counts it, `hash_indexing_failures 0`); an archived document is counted in `filter_rejected_keys`; `FT.HYBRID` and `VECTOR_RANGE` work on the combined index.
- `ancestorIds` (comma-joined IDs of the category and all its ancestors) makes parent-category listings work: filtering on `@categoryId` alone returns 0 products for a parent category, because products reference leaf categories. `color` and `material` come from a fixed `filterAttrs` object in the read model; other attributes are not filterable. Field details: [02-catalog](../features/02-catalog.md), [06-full-text-search](../features/06-full-text-search.md).
- **Languages**: this index is the default-locale text index and the only vector index. The embedding model is multilingual (`paraphrase-multilingual-MiniLM-L12-v2`, 384 dimensions, ADR 0016 section 7), so `DIM` stays 384. The document also carries `nameFolded` and `descriptionFolded` (accent-folded, CJK as bigrams) as TEXT fields. Each extra language in `SEARCH_LANGUAGES` adds `idx:products_<lang>` over `product_<lang>:` documents with `LANGUAGE <lang>` (no vector field).
- `valkey-state.conf` sets `search.emulate-release 1.3.0` (the 1.3 compatibility fixes, for example `FT.AGGREGATE` paging past 10 sorted rows), `search.cursor-max-idle-ms 300000` and `search.enable-partial-results no`.
- Index changes use versioned names (`idx:products_v2`, ...). Search 1.3 has no `FT.ALIASADD`, `FT.ALIASUPDATE` or `FT.ALTER` (verified: `COMMAND INFO` returns nothing for them). A pre-deploy job running as `ops` creates the new index and waits for its backfill; pods read the index name from settings and switch on rollout; the next release drops the old index.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Two indexes as in HACKATHON.md | Double text indexing memory and two backfills; no query needs them separate. |
| OpenSearch for product search | Adds a second search engine to the critical path; Valkey Search 1.3 is the showcase. OpenSearch is used for logs only. |
| Vectors in HASH documents (shared vector memory) | Saves one vector copy, but splits the product into two keys. The embedding array makes each JSON document about 6x larger (17,032 bytes against 2,656) and slows sorts over 10,000 matches from 36 ms to 226 ms, so revisit when the catalog passes about 5,000 products. |

## Consequences

- Readiness waits for `FT.INFO idx:products` `state ready` and `backfill_in_progress 0` after a restart.
- `FLUSHALL` drops the index (verified), so test fixtures recreate it.

```mermaid
flowchart LR
  PG[(products in PostgreSQL)] -->|outbox + projector| DOC["product:&lt;uuid&gt; JSON"]
  EMB[embed job] -->|embedding bytea| PG
  DOC --> IDX[idx:products]
  IDX --> FTS[FT.SEARCH: text, filters, facets]
  IDX --> VEC[KNN / VECTOR_RANGE]
  IDX --> HYB[FT.HYBRID: RRF fusion]
  IDX --> AGG[FT.AGGREGATE: facets]
```
