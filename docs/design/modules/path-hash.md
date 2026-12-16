# Path Hash (`PH*`, Valkey 9.2 core)

## What it is

A Path Hash is one key that maps paths (byte strings) to small field sets, with a lookup that returns every stored path that is a **prefix** of a query, longest first. It replaces "walk the tree in application code" and "try every prefix with `HGET`" with one round trip. It is part of Valkey 9.2 core, not a module; the ACL category is `@pathhash`.

ValkeyMarket uses it wherever the question is "which stored rule or node is the deepest ancestor of this input":

| Key | Path | Fields | Question | Feature |
|-----|------|--------|----------|---------|
| `category_tree` | `/<slug>/<slug>/` (trailing `/`, see finding 2 in the [review](README.md)) | `id name icon sortOrder` | Breadcrumbs, subtree listing, child counts | [02-catalog](../features/02-catalog.md) section 3 |
| `delivery_zones` | Valkey geohash prefix, at most 7 characters | `zone slaMinutes country` | Which delivery zone serves this address | [11-delivery](../features/11-delivery.md) |
| `ratelimit:rules` | API path with one trailing `/` | `anonymous authenticated window algorithm` | Which rate-limit rule applies to this request | [12-rate-limiting](../features/12-rate-limiting.md) |

## Commands (verified on `valkey-bundle:9.2-alpine`)

| Purpose | Command | Reply |
|---------|---------|-------|
| Write a node | `PHSET category_tree /furniture/chairs/ FIELDS 4 id category:018c... name Chairs icon armchair sortOrder 0` | `OK` |
| Deepest match with values | `PHPREFIXES ratelimit:rules /api/cart/items/ COUNT 1 WITHVALUES` | `/api/cart/` and its fields |
| All ancestors, names only | `PHPREFIXES category_tree /furniture/chairs/ FIELDS 1 name` | `/furniture/chairs/ Chairs`, `/furniture/ Furniture` (deepest first) |
| Subtree | `PHPATHSCAN category_tree 0 PREFIX /furniture/ COUNT 50` | `[cursor, [paths]]`, lexicographic; loop until the cursor is `"0"` |
| Count | `PHPATHCOUNT category_tree PREFIX /furniture/` | integer |
| One node | `PHGETALL category_tree /furniture/` | field map |
| Delete | `PHDEL ratelimit:rules /api/old/` | `1` |
| Atomic rebuild | `PHSET <key>:new ...` for every row, then `RENAME <key>:new <key>` | `TYPE` is `pathhash` |

## Traps

1. **Byte prefix, not path segment.** With `/api/cart` stored, `/api/cartography` matches it. Always store and query with one trailing `/` for path-like data (`category_tree`, `ratelimit:rules`). Geohash zones are the exception: there a byte prefix is exactly the containment rule.
2. **The scan cursor is a string** such as `1:2f6675726e...`, not an integer. Compare it with `"0"`.
3. **Geohash length.** Valkey's 11-character `GEOHASH` differs from common libraries from character 8 near cell edges; keep zone prefixes to 7 characters or fewer.
4. **Forkless save crash.** Valkey 9.2.0 can crash when `PHGET` reads a large Path Hash during a forkless save (fixed in 9.2.1). Forkless saves are off by default; keep them off until the bundle ships 9.2.1.
5. No `valkey.io` command pages existed when this was written; signatures come from `src/commands/ph*.json` on the 9.2 branch. Re-check them when the docs appear.

## TDD order

1. **Unit** (no Valkey): the path builder. `category_path(["home-decor", "rugs"]) == "/home-decor/rugs/"`; slugs with `/` or uppercase are rejected; `api_path("/api/cart?x=1") == "/api/cart/"`.
2. **Integration, typed wrapper** (`clients/valkey.py`, issue `00-platform/03`): `phset`, `phprefixes(key, path, count, with_values)`, `phpathscan` iterate to completion and return Python types, not raw RESP arrays.
3. **Integration, behaviour the design relies on** (issue `00-platform/11` conformance suite): `test_phprefixes_longest_first`, `test_phprefixes_is_byte_prefix` (the `/api/cartography` case), `test_trailing_slash_prevents_sibling_match` (`/home-decor/rugs-runners/` does not list `/home-decor/rugs/`), `test_pathscan_cursor_is_string`, `test_rename_swaps_pathhash_atomically`.
4. **Integration, per feature**: the projector builds `category_tree` from PostgreSQL and `PHPATHCOUNT` is 48 (issue `02-catalog/01`); a zone lookup for a ValkeyLand geohash returns its zone, an unknown one returns empty (issue `11-delivery/01`); the rule sync deletes removed paths (issue `12-rate-limiting/01`).
5. **Contract**: breadcrumbs in `GET /api/categories/:id` come out deepest first (issue `02-catalog/02`).

## Shared fixture

`valkey_state` (pytest, session scope) starts the bundle container once; each test gets a unique key prefix (`t<uuid8>:`) so Path Hash keys never collide and no test needs `FLUSHALL`.
