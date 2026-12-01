# Review: Valkey 9.2, Search 1.3, JSON 1.1, Bloom 1.0.1, Large Object 0.1, FalkorDB on Valkey

Reviewed on 2026-11-30 for this backend. "Verified" means the behaviour was run against `valkey/valkey-bundle:9.2-alpine` (Valkey 9.2.0; search 1.3.0, json 1.1.0, bf 1.0.1) or `falkordb/falkordb:6.2.1-valkey`. Sources are the GitHub releases of each project unless linked otherwise.

## Summary

| Component | Version | License | Use in v1 | Where |
|-----------|---------|---------|-----------|-------|
| Valkey core | 9.2.0 in the bundle (9.2.1 released 2026-11-25) | BSD-3-Clause | Yes, two instances | ADR 0004 |
| Valkey Search | 1.3.0 (2026-11-18) | BSD-3-Clause | Yes: `idx:products`, `idx:orders`, `idx:semcache` | ADR 0007, features 02, 06, 07, 08, 13, 14 |
| Valkey JSON | 1.1.0 (2026-11-13) | BSD-3-Clause | Yes: read models, conversations, traces | ADR 0006 |
| Valkey Bloom | 1.0.1 (2026-02-24, security fix) | BSD-3-Clause | Yes: recommendation diversity filter | feature 13 |
| valkey-large-object | 0.1 (2026-11-17) | BSD-3-Clause | No | ADR 0009 |
| FalkorDB | 6.2.1 on Valkey 9.2.0 (2026-11-24) | SSPL-1.0 or AGPL-3.0 | Yes, separate service | ADR 0008, feature 13 |

## Valkey 9.2 core

| Feature | What it gives this backend | Verified behaviour that matters |
|---------|---------------------------|----------------------------------|
| `INCREX` | Counter + TTL + bounds in one command: login attempts, coupon gate, stock gate, ad budget and frequency caps, rate limits, metric buckets | Reply `[value, change]`: the second element is the increment actually applied (`[7, -3]`, `[v, 500]` for `BYINT 500`), `0` when a bound refused it and the value is unchanged. `ENX` sets the TTL only when the key is created. On a missing key, `BYINT -1 LBOUND 0` returns `[0, 0]` and creates nothing |
| `SET ... IFEQ/IFNE`, `DELEX ... IFEQ` | Owner-checked lock renewal and release without Lua | `SET k v2 IFEQ v1` returns nil when the value differs; `DELEX` returns 1 or 0 |
| `EXEC IFEQ/IFNE/NX/XX` | Conditional transactions without `WATCH` | Works, but `MULTI` can't be sent on GLIDE's shared multiplexed client. The backend uses Lua or PostgreSQL conditional updates instead (ADR 0005) |
| Path Hash (`PH*`) | Category tree with breadcrumbs, rate-limit rules by longest prefix, delivery zones by geohash prefix | `PHPREFIXES key path COUNT 1 WITHVALUES` returns the deepest stored prefix |
| `XACKDEL` / `XDELEX` | Acknowledge and delete in one call; `ACKED` keeps an entry until every group has acknowledged it | Replies `2` (acked, kept) then `1` (deleted) with two groups. `XADD`/`XTRIM` in 9.2 have no `ACKED` trim mode, so `MAXLEN` can still trim entries a lagging group hasn't read |
| `HOTKEYS GET` | Hot-key list for trending cross-checks and the health page | In the `@admin` ACL category; needs `hotkeys-top-k` > 0. 200 `GET`s in a second showed `qps 193` |
| Hash field expiration (`HSETEX`, `HGETEX`, `HTTL`) | Sessions, price locks, online agents, per-user session index | `HGETEX ... EX n FIELDS k f1..fk` re-times only the listed fields. `HLEN` does not count expired fields |
| ACL roles (`ACL SETROLE`, `role=`) | One permission set per process type | `FT.SEARCH` works with role-only key patterns; `FT.CREATE` needs key patterns on the user itself |
| B+ tree sorted sets | 36 to 43% less memory per member for large sorted sets (release blog) | No code change |
| Forkless snapshots | `BGSAVE` without fork memory overhead | Off by default (`forkless-infrastructure-enabled no`, `forkless-policy require-fork`). 9.2.1 fixes a crash when `PHGET` reads a large Path Hash during a forkless save, so keep it off until the bundle ships 9.2.1 |

9.2.1 also fixes TLS start-up with an expired certificate in a CA bundle, IO-thread and replication bugs, and `COMMAND GETKEYS EXEC` with more than 256 conditions. Upgrade urgency is moderate. Action: pin the bundle by digest now and move to the 9.2.1 bundle when it is published.

## Valkey Search 1.3

Highlights used here: BM25STD ranking (`WITHSCORES`, `$weight`, `SCORE_FIELD`), `FT.HYBRID` (RRF or LINEAR fusion of a text arm and a vector arm), `VECTOR_RANGE`, `FLOAT16` vectors, cursors (`WITHCURSOR [COUNT] [MAXIDLE]`, `FT.CURSOR READ/DEL`), `FILTER` on `FT.CREATE`, `INKEYS`, `LANGUAGE` (12 languages), new reducers (`QUANTILE`, `COUNT_DISTINCTISH`, `TOLIST`, `FIRST_VALUE`, `RANDOM_SAMPLE`), `HYBRID_POLICY`.

Verified on the bundle:

- One index can hold TEXT, TAG, NUMERIC and a `FLOAT16` HNSW vector field; a JSON document without the vector path is still indexed. `FT.HYBRID` and `VECTOR_RANGE` work on it (ADR 0007).
- `FILTER "@status == 'active'"` counts other documents in `filter_rejected_keys`.
- `FT.INFO` reports `state ready`, `backfill_in_progress`, `backfill_complete_percent`, and the punctuation list used for tokenising: `,.<>{}[]"':;!@#$%^&*()-+=~/\|?`.
- `FLUSHALL` drops indexes.
- `search.emulate-release` defaults to `1.0.0`.

Behaviour to know (release notes and HACKATHON.md testing):

- `FT.SEARCH` without `SORTBY` is ranked by relevance (it was key order in cluster mode in 1.2).
- No `FT.SUGADD`/`FT.SUGGET`; no field `WEIGHT` other than 1.0; a JSON array can't be a TAG field; escape `:` in TAG values.
- Breaking compatibility fixes are behind `search.emulate-release 1.3.0`: for example `LIMIT` next to `SORTBY` in `FT.AGGREGATE` raises the sort bound (paging past 10 sorted rows), `LOAD` honours `AS`, malformed NUMERIC/TAG values drop the key from the index, an unescaped `'` delimits a phrase, and only the last `RETURN` applies. The decision for this project is in [06-full-text-search](features/06-full-text-search.md).
- `VECTOR_RANGE` keeps at most `search.max-nonvector-search-results-fetched` (default 100000) matches per shard.
- Requires Valkey core 9.1.0 or later. 1.2.x can't load an RDB with `FLOAT16`, `FILTER` or a non-English `LANGUAGE` index, so never downgrade a node that has one.
- `FT._DEBUG` is now in `@search` and `@dangerous`: application roles must keep `-@dangerous`.
- With Valkey 9.2, vector memory is allocated in 2 MB huge-page regions; `used_memory` stays near its peak after many vectors are deleted from a FLAT index.

## Valkey JSON 1.1.0

- New `JSON.MERGE` (RFC 7396). Verified: merging `{"arr":[9],"o":{"y":null,"z":3},"a":null}` into `{"a":1,"arr":[1,2,3],"o":{"x":1,"y":2}}` gives `{"arr":[9],"o":{"x":1,"z":3}}`: `null` deletes, objects merge recursively, arrays are replaced whole.
- JSONPath fixes: array slice overflow, filter expressions over object children, wildcard and filter segments applied in sequence.
- Use here: the projector writes whole documents with `JSON.SET` (version guard, ADR 0006). `JSON.MERGE` is used for partial live updates of documents that are not projections, such as the delivery read model's `currentLocation` (feature 11). Conversations (feature 14) use `JSON.ARRAPPEND`/`JSON.SET` inside a Lua script.
- Lua: `JSON.GET key '$.x'` returns a JSON array string such as `[7]`; decode it with `cjson.decode` (verified in `project_json.lua`).

## Valkey Bloom 1.0.1

- Security release: CVE-2026-21864, remote denial of service through a malformed `RESTORE` payload. Any Valkey user allowed to run `RESTORE` could trigger it, so application ACL roles exclude `RESTORE` (it is in `@dangerous`).
- Defaults (verified with `CONFIG GET bf.*`): `bf.bloom-capacity 100`, `bf.bloom-fp-rate 0.01`, `bf.bloom-expansion 2` (scaling filters), `bf.bloom-memory-usage-limit 134217728` (128 MiB per filter), `bf.bloom-tightening-ratio 0.5`, `bf.bloom-use-random-seed yes`.
- `BF.RESERVE bf 0.01 1000` creates one sub-filter of capacity 1000, 1463 bytes of filter data (`BF.INFO Size`); `MEMORY USAGE` reports 1487 bytes.
- Use here: `recs_seen:<viewerId>:<YYYYMMDD>` to avoid showing the same recommendation repeatedly (a false positive only hides one more item, which is harmless). Not used for anything where a false positive would be wrong, such as "has this user redeemed the coupon".

## valkey-large-object 0.1

See [ADR 0009](adr/0009-valkey-large-object-evaluation.md). In short: DRAM or NVMe-tiered blob store with TCP and RDMA transfer, no persistence in either mode, 0.x API, needs libfabric 2.0 and XFS for Tiered mode, not part of the bundle. Not used in v1; a candidate for model or KV-cache storage after 1.0.

## FalkorDB 6.2.1 on Valkey

- Image `falkordb/falkordb:6.2.1-valkey` runs Valkey 9.2.0 with module `graph` version `60201` on arm64 (verified). A Cypher co-purchase query on a small graph returned the expected products.
- The image also serves a browser UI on port 3000; the Kubernetes manifest does not expose it.
- License SSPL-1.0 or AGPL-3.0: keep it a separate, unmodified service; never load it into `valkey-state` (ADR 0008).
- Data written by the Redis-based images needs FalkorDB's [Redis-to-Valkey volume steps](https://github.com/FalkorDB/FalkorDB/blob/main/docs/valkey-migration.md); this project starts empty.
- Python client `falkordb` 1.8.2.

```mermaid
flowchart TB
  subgraph bundle["valkey/valkey-bundle:9.2-alpine"]
    CORE[Valkey 9.2.0 core]
    SEARCH[search 1.3.0]
    JSON[json 1.1.0]
    BF[bf 1.0.1]
    LDAP[ldap]
  end
  subgraph falkor["falkordb/falkordb:6.2.1-valkey"]
    CORE2[Valkey 9.2.0] --> GRAPH[graph 6.2.1]
  end
  LOB[valkey-large-object 0.1: not used]
  CORE --> SEARCH & JSON & BF
  APP[backend] --> bundle
  APP --> falkor
  APP -.-> LOB
```
