# Search (valkey-search 1.3.0): full text, tags, numbers, aggregations

## What it is

Secondary indexes over JSON documents (or hashes) with BM25 text ranking, TAG and NUMERIC filters, aggregations, cursors and vector fields. The index updates synchronously with each write, so the read model and its index can't drift. Vector search on the same index is in [vector-search.md](vector-search.md).

## Where ValkeyMarket uses it

| Index | Prefix | Used for | Feature, issues |
|-------|--------|----------|-----------------|
| `idx:products` (default locale) and `idx:products_<lang>` | `product:`, `product_<lang>:` | Search box, listings, facets, suggest, category pages | [06](../features/06-full-text-search.md): `06/01` to `06/07`; [02](../features/02-catalog.md): `02/03` |
| `idx:orders` | `order:` | Analytics (revenue by day, status counts) | [08](../features/08-analytics.md): `08/04` |
| `idx:semcache` | `semcache:` | Agent answer cache (vector) | [14](../features/14-agentic-search.md): `14/04` |

Index creation runs once per deploy as the `ops` user (`flask search init`), never from the API: `FT.CREATE` needs key patterns on the user itself, and application roles exclude `FT.CREATE`, `FT.DROPINDEX`, `FT._DEBUG`, `FT.INTERNAL_UPDATE` by name.

## Decisions that shape every query

- `search.emulate-release 1.3.0` is set at start-up: it enables the 1.3 fixes (paging past 10 sorted rows in `FT.AGGREGATE`, `LOAD ... AS`, malformed values dropping the key).
- No index aliases or `FT.ALTER` in 1.3: schema changes create `idx:products_v2`, wait for `state ready` and `backfill_in_progress 0`, switch readers, drop the old one.
- Text weights are only allowed at query time: `(@name:chair)=>{$weight: 3.0}`.
- No `FT.SUGADD`: suggest is a prefix query on `@name:gal*`.
- Accents and CJK: each document also carries `nameFolded` and `descriptionFolded` (NFKD, marks stripped, lower case, CJK as overlapping bigrams) and queries are folded the same way; `LANGUAGE` is per index.
- Never format user input into a query: `escape_tag` and `escape_text` in `search/query.py` escape the punctuation list `FT.INFO` reports.

## Commands (verified)

| Purpose | Command (abridged) | Note |
|---------|--------------------|------|
| Ranked search with filters | `FT.SEARCH idx:products "(@nameFolded:chair)=>{$weight:3} @categoryId:{category\:0192...} @price:[0 999900]" WITHSCORES LIMIT 0 24` | `:` in TAG values must be escaped |
| Stable paging by price | `FT.AGGREGATE idx:products "*" LOAD 2 @__key @price SORTBY 4 @price ASC @__key ASC LIMIT 24 24` | `FT.SEARCH SORTBY` + offset loses rows when prices tie (397 of 408) |
| Facet counts | `FT.AGGREGATE idx:products "<q>" GROUPBY 1 @brand REDUCE COUNT 0 AS n SORTBY 2 @n DESC MAX 100` | The group key comes back as `$.brand`; without `MAX` only 10 rows |
| Deep listings | `FT.AGGREGATE ... WITHCURSOR COUNT 48 MAXIDLE 30000`, then `FT.CURSOR READ` | Always set `MAXIDLE`. GLIDE can't decode `FT.SEARCH ... WITHCURSOR` |
| Health | `FT.INFO idx:products` | `state`, `backfill_complete_percent`, `filter_rejected_keys` |

## Traps

1. `FLUSHALL` drops indexes: test fixtures recreate them.
2. A JSON array can't be a TAG field (`searchTags` is a joined string).
3. `FT.AGGREGATE LOAD` accepts only indexed fields.
4. `FT.CREATE ... FILTER` may only use fields that are in the `SCHEMA`.
5. 1.2.x can't load an RDB with `FLOAT16`, `FILTER` or a non-English `LANGUAGE` index: never downgrade.

## TDD order

1. **Unit**: the query builder (`build_query(text, filters, locale) -> (query, params)`), escaping (every punctuation character), folding (`Kopfhörer` → `kopfhorer`, `蓝牙耳机` → `蓝牙 牙耳 耳机`), and price filters converted to catalog-currency minor units.
2. **Integration, index**: `test_index_schema_matches_ft_info`, `test_fixture_recreates_index_after_flushall`, `test_api_role_cannot_manage_indexes` (issue `06/01`).
3. **Integration, conformance** (issue `00-platform/11`): `test_tag_on_json_array_does_not_match`, `test_text_weight_other_than_1_rejected`, `test_sortby_offset_paging_loses_ties`, `test_aggregate_groupby_key_is_path`, `test_aggregate_without_max_returns_10`, `test_no_cjk_segmentation`, `test_emulate_release_default_is_1_0_0`.
4. **Integration, relevance**: a fixed set of queries with the expected top 3 on the 408-product seed (issues `06/02`, `06/03`); the folded index finds `ecouteurs` for `écouteurs`.
5. **Contract**: `GET /api/search` response shape, facets, `nextCursor`; 400 for unknown sort fields.
6. **Latency**: `test_search_latency_budget` p99 under 50 ms and `test_suggest_latency_budget` p99 under 20 ms over 200 requests on the seed (issues `06/03`, `06/05`).
