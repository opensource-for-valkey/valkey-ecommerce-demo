# JSON (valkey-json 1.1.0)

## What it is

Native JSON documents in a key, read and written by JSONPath. Valkey Search indexes them directly (`ON JSON`), so one document is both the API's read model and a row of the search index. Version 1.1.0 adds `JSON.MERGE` (RFC 7396) and fixes several JSONPath filter and slice bugs.

## Where ValkeyMarket uses it

| Keys | Written by | Read by | Write style |
|------|-----------|---------|-------------|
| `product:<uuid>`, `category:<uuid>`, `vendor:<uuid>`, `user:<uuid>`, `order:<uuid>`, `ad:<uuid>`, `coupon:<CODE>`, `delivery:<trackingId>` | Projector, from outbox events ([ADR 0006](../adr/0006-outbox-streams-projections.md)) | API, Search indexes | Whole document with `JSON.SET` inside `project_json.lua` (version guard) |
| `product_i18n:<uuid>`, `category_i18n:<uuid>` | Projector | API (localised cards) | Whole document |
| `delivery:<trackingId>` `$.currentLocation` | Location ping handler | Tracking SSE | `JSON.MERGE` (partial, not a projection field) |
| `trace:<traceId>` | Request middleware | Admin traces | `JSON.SET`, 1 h TTL |
| `conversation:<id>` | Agent loop | Agent endpoints | `JSON.ARRAPPEND` in Lua, 30 min TTL |
| `ref:currencies`, `ref:countries`, `ref:tax`, `ref:shipping` | `ref-sync` CronJob | API config cache | Whole document |

## Commands and replies (verified)

| Purpose | Command | Reply / behaviour |
|---------|---------|-------------------|
| Versioned upsert | `EVALSHA project_json 1 product:<id> <version> <json>` | Writes only when `<version>` is newer than `$.version`; returns `applied` or `stale` |
| Read for the API | `JSON.GET product:<id> $` | `[{...}]` (a one-element array for `$` paths) |
| Partial live update | `JSON.MERGE delivery:<id> $ '{"currentLocation":{"lat":..,"lng":..,"at":..}}'` | `null` deletes a member, objects merge, arrays are replaced whole; on a missing key it creates the document |
| Field read inside Lua | `server.call('JSON.GET', k, '$.version')` | The string `"[7]"`: decode with `cjson.decode(...)[1]`; `tonumber` gives `nil` |
| Path on a missing key | `JSON.SET k '$.a.b' 1` | Error. Create the root first or use `JSON.MERGE` |

## Traps

1. **Projections are whole-document writes.** Never `JSON.MERGE` a projected document: a merge can resurrect fields the source removed and bypasses the version guard.
2. **Types matter to the index.** Under `search.emulate-release 1.3.0` a malformed NUMERIC (a price as `"999"`) silently drops the key from the index. The mapper validates with Pydantic before `JSON.SET`.
3. **Arrays are not TAG fields.** Index `searchTags` (a comma-joined string) instead of `$.tags[*]`.
4. In Lua, `cjson` encodes an empty table as `{}`, not `[]`; build empty arrays with `cjson.decode('[]')` or keep them out of the document.
5. Negative `JSON.ARRTRIM` indexes empty the array.

## TDD order

1. **Unit**: each mapper (`to_product_document(row) -> dict`) against a Pydantic contract model, including money as integer minor units and `version`.
2. **Integration, Lua**: `test_project_json_applies_newer`, `test_project_json_ignores_stale_and_equal`, `test_project_json_deletes_on_tombstone`, `test_lua_reads_json_get_as_array` (conformance, issue `00-platform/11`).
3. **Integration, merge semantics** (conformance): `test_merge_null_deletes`, `test_merge_replaces_arrays`, `test_merge_creates_missing_key`, `test_json_set_nested_path_on_missing_key_errors`.
4. **Integration, per feature**: product read model matches the contract for all 408 seeded products (issue `02-catalog/01`); the delivery read model keeps `status` when a location merge arrives (issue `11-delivery/03`).
5. **Rebuild test**: `flask projections rebuild product` while writes continue ends with every document at the PostgreSQL version (issue `00-platform/06`).
