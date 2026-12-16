# Bloom (valkey-bloom 1.0.1)

## What it is

Scalable Bloom filters: "have I possibly seen this item?" in about 1.2 bytes per item at a 1 % false-positive rate. A "no" is always right; a "yes" is wrong at most at the configured rate. Version 1.0.1 fixes CVE-2026-21864 (remote denial of service through a malformed `RESTORE` payload), so every application ACL role excludes `RESTORE` (it is in `@dangerous`).

## Where ValkeyMarket uses it

| Key | Contents | TTL | Why a false positive is harmless | Feature |
|-----|----------|-----|----------------------------------|---------|
| `recs_seen:<viewerId>:<YYYYMMDD>` | Product IDs already shown in the personalised feed today | 48 h | It hides one more product from the feed, which is then filled from the next candidates | [13-recommendations](../features/13-recommendations.md), issue `13-recommendations/04` |

The filter exists only for viewers who granted `personalization` consent (ADR 0016). Without consent no `recs_seen` key is written.

**Rule:** use Bloom only where a false positive costs nothing. It is never used for "has this user redeemed the coupon", stock, payment or authentication decisions; those need exact data in PostgreSQL or Valkey counters.

Candidates reviewed and rejected: email-taken checks at sign-up (a false positive would block a real sign-up), "already rated" (exact set is small), ad frequency caps (counters with `INCREX` are exact and expire on their own), already-subscribed newsletter checks (a false positive loses a real sign-up).

## Commands (verified)

| Purpose | Command | Reply |
|---------|---------|-------|
| Create and fill in one call | `BF.INSERT recs_seen:<v>:20261210 CAPACITY 1000 ERROR 0.01 ITEMS product:a product:b` | `[1, 1]` (1 = newly added) |
| Check a page of candidates | `BF.MEXISTS recs_seen:<v>:20261210 product:a product:c` | `[1, 0]` |
| Expire | `EXPIRE recs_seen:<v>:20261210 172800` | `1` |
| Size | `BF.INFO recs_seen:<v>:20261210` | `Capacity`, `Size`, `Number of filters` |

`BF.RESERVE` fails on an existing key, which is why the feed uses `BF.INSERT ... CAPACITY ... ERROR ...` (creates when missing). Defaults on the bundle: capacity 100, error 0.01, expansion 2, 128 MiB memory limit per filter. `BF.RESERVE bf 0.01 1000` uses 1463 bytes of filter data (`MEMORY USAGE` 1487).

## TDD order

1. **Unit**: the key builder uses the viewer's local date (`Asia/Tokyo` at 00:30 is the next day).
2. **Integration, conformance** (issue `00-platform/11`): `test_bf_insert_creates_with_capacity`, `test_bf_reserve_on_existing_key_errors`, `test_bf_mexists_never_false_negative` (insert 1000, all report 1), `test_bf_false_positive_rate_within_bound` (10 000 absent items, at most 2 % report 1), `test_app_role_cannot_restore`.
3. **Integration, feature**: `test_second_feed_prefers_unseen_items`, `test_no_personal_keys_without_consent` (issue `13-recommendations/04`).
4. **Memory check**: one filter of capacity 1000 measures 1487 bytes (`MEMORY USAGE`), so 10 000 consenting viewers a day cost about 15 MB for two days of filters. `test_recs_seen_memory_per_viewer` asserts `MEMORY USAGE` stays under 2 KB.
