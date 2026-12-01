# 13. Real-time recommendations

> HACKATHON.md: Challenge 13 (Real-time Recommendations), plus the FalkorDB recommendation graph (ADR 0008). Depends on: 00-platform, 02-catalog (`idx:products`, product and category read models), 03-cart-coupons (the cart service appends `add_to_cart`), 04-trending (interaction stream, trending buckets, `zunion_top.lua`, `zincr_once.lua`, viewer resolution), 07-vector-search (`similar(product_id, limit)`), 10-checkout (`order.confirmed` payload with items).

## 1. Goal and scope

Shoppers get product suggestions that follow what they do: what they just viewed, what they add to the cart, what they and other people bought. Guests get suggestions from their current browsing session. Purchased products are not suggested again, and the feed rotates so the same items don't come back on every visit.

In scope:

- Browsing history: `user_history:<userId>` (50 products) and `session_history:<guestId>` (20 products, 30 minutes).
- Category affinity: `user_affinity:<userId>` (members are categories) and `user_purchased:<userId>`.
- Co-purchase: `copurchase:<productId>` from `order.confirmed` (pairs of lines in the same order, capped).
- FalkorDB graph `recs`: "customers who bought this also bought" across orders, and "people like you".
- Personalized feed, "customers also bought", recently viewed, trending in the viewer's categories, and the event endpoint.
- Diversity through a per-viewer, per-day Bloom filter `recs_seen:<viewerId>:<YYYYMMDD>`, and 20% discovery items.
- "More like this" through feature 07's `similar(product_id, limit)` service (KNN on `idx:products`).

Out of scope: model training, offline evaluation, merging a guest's session history into the account on login (a later issue in feature 01), email recommendations.

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Browsing history: recently viewed per user, "Recently Viewed" and "Continue Shopping" | `user_history:<userId>` / `session_history:<guestId>`, `LREM` + `LPUSH` + `LTRIM`; `GET /api/recommendations/recently-viewed` | `test_history_is_newest_first_without_duplicates` |
| Collaborative filtering: "users who bought X also bought Y" with co-purchase sorted sets | `copurchase:<productId>` from `order.confirmed`; FalkorDB 2-hop query across orders | `test_copurchase_pairs_from_order`, `test_graph_also_bought_across_orders` |
| Category affinity weighted toward preferred categories | `user_affinity:<userId>` (view 1, add-to-cart 3, purchase 5); top 3 categories pick `trending:cat:<categoryId>:h:*` sets with weight 3 | `test_feed_prefers_top_affinity_categories` |
| Real-time updates as interactions occur | `recs` consumer applies each event in under 1 s, then deletes `recs:feed:<viewerId>` | `test_new_view_changes_next_feed_within_one_second` |
| Diversity: avoid repeating items, mix familiar categories with discovery | Bloom filter of items shown today, unseen first; 16 familiar + 4 discovery items out of 20 | `test_second_feed_prefers_unseen_items`, `test_feed_has_discovery_items` |
| `GET /api/recommendations/personalized` | Section 4 | contract test |
| `GET /api/recommendations/similar/:productId` | Co-purchase, then graph, then vector "more like this" (section 3) | contract test |
| `GET /api/recommendations/recently-viewed` | Section 4 | contract test |
| `GET /api/recommendations/trending-for-you` | Section 4 | contract test |
| `POST /api/recommendations/events` | `type view`: same `interactions.record()` as `POST /api/events/view` (feature 04). `type add_to_cart`: accepted no-op, because the cart service emits add-to-cart events (feature 04 section 3) | contract test, `test_add_to_cart_type_appends_nothing` |
| Recommendations are personalized from actual behaviour | All inputs are recorded events and confirmed orders | `test_two_users_get_different_feeds` |
| New interactions immediately influence recommendations | Feed cache invalidated by the consumer after it writes | `test_new_view_changes_next_feed_within_one_second` |
| "Bought together" uses real co-purchase data | Only `order.confirmed` feeds `copurchase:` and the graph | `test_similar_uses_copurchase_first` |
| Anonymous users get session-based recommendations | Guest viewer `guest:<guestId>`, `session_history:<guestId>`, categories derived from it | `test_guest_feed_uses_session_history` |
| Already-purchased items are excluded | `user_purchased:<userId>` as an exclusion set in `zunion_top.lua`; `ZMSCORE` filter on other lists | `test_purchased_items_are_excluded_everywhere` |

### HACKATHON.md examples this design does not copy

| HACKATHON example | Problem | This design |
|-------------------|---------|-------------|
| `ZUNIONSTORE recommendations:{userId} 3 user_affinity:{userId} trending:global:24h copurchase:{lastViewedProduct} WEIGHTS 3 1 2` (conventions section 7, item 4) | `user_affinity` members are category IDs; unioning them with product IDs puts categories into a product feed. The stored key also has no TTL | Affinity only picks which category trending sets to read; only product sets are unioned, inside the read-only `zunion_top.lua` (no stored key) |
| `trending:global:24h` | Does not exist with time buckets (feature 04) | `window_keys("global", "24h", now)` |
| `LPUSH user_history:{userId} <product>` + `LTRIM` | Viewing the same product twice stores it twice; "Recently viewed" shows duplicates | `LREM <key> 0 <product>` first, in the same atomic batch |
| `LPUSH session_history:{sessionId} ...` + `EXPIRE 1800`, no `LTRIM` | Unbounded list for 30 minutes of browsing; and guests have no session (sessions are for signed-in users, feature 01) | `LTRIM 0 19`; key is the guest ID |
| `ZDIFF 2 recommendations:{userId} user_purchased:{userId}` | Needs the stored union key | Exclusion done inside `zunion_top.lua` with `ZSCORE` |
| `FT.SEARCH idx:product_vectors ...` | ADR 0007 has one index | `idx:products`, which holds the `VECTOR` field |
| `VECTOR_RANGE` around the last viewed product | On this catalog `VECTOR_RANGE 0.2` returns only the product itself (feature 07 section 3.4, verified) | Feature 07's `similar()`: KNN with `limit + 1`, same top-level category, the product dropped by key, cut-off 0.5 |
| `ZINCRBY copurchase:{productA} 1 {productB}` for every pair | An order with n lines writes n * (n - 1) increments | Only the first 20 lines (at most 380 increments), applied once with a dedupe key |
| `INKEYS` results | Not returned in the order given (verified) | The API re-sorts by its own score |

## 3. Data model

### PostgreSQL

Recommendations write nothing to PostgreSQL. They read `orders` and `order_items` (quoted in `04-trending.md`) for rebuilds, and receive the `order.confirmed` payload described there (`userId`, `confirmedAtTs`, `items[productId vendorId categoryId quantity unitPriceAmount]`).

### Valkey keys

`valkey-state` unless marked. `<userId>` is `user:<uuid>`, `<viewerId>` is `user:<uuid>` or `guest:<guestId>`, `<productId>` is `product:<uuid>`.

| Key | Type | TTL | Written by |
|-----|------|-----|------------|
| `user_history:<userId>` | List of `<productId>`, newest first, at most 50 | none | `recs` consumer |
| `session_history:<guestId>` | List, at most 20 | 30 min, refreshed on write | `recs` consumer |
| `user_affinity:<userId>` | Sorted set, member `category:<uuid>` | 90 days, refreshed on write | `recs` consumer |
| `user_purchased:<userId>` | Sorted set, member `<productId>`, score = last purchase time; sentinel member `__none__` (score 0) when rebuilt for a user with no orders | 90 days, refreshed on write | `recs` consumer, rebuild on miss |
| `copurchase:<productId>` | Sorted set, member `<productId>`, score = number of orders with both | none | `recs` consumer |
| `dedupe:recs:<outboxId>` | String | 7 days | `recs` consumer (orders only) |
| `recs_seen:<viewerId>:<YYYYMMDD>` | Bloom filter, capacity 1000, error 0.01 | 48 h | API |
| `recs:feed:<viewerId>` (valkey-cache) | String, JSON feed | 60 s | API; deleted by the `recs` consumer |
| `cache:v1:recs-similar:<sha256(productId)>` (valkey-cache) | String, JSON, before the per-user purchase filter | 300 s | API |

#### Interaction consumer (`recs` group on `events:interaction`)

The entries are `view` events from the API and `add_to_cart` events from the cart service (feature 03), with the field set of feature 04 section 3. The `recs` group runs in the `projector` process and is created by `flask streams init` with ID `0` (00-platform); the consumer never creates it.

One atomic GLIDE batch per event (verified reply for a user: `[0, 1, 'OK', 3.0, True]`, then `[1, 1, 'OK', 6.0, True]` for a second view of the same product, still one list entry):

```python
from glide_sync import Batch

AFFINITY = {"view": 1, "add_to_cart": 3}


def apply_interaction(vs, viewer_id: str, kind: str, product_id: str, category_id: str) -> None:
    batch = Batch(is_atomic=True)
    if viewer_id.startswith("user:"):
        history, size = f"user_history:{viewer_id}", 50
        batch.lrem(history, 0, product_id)
        batch.lpush(history, [product_id])
        batch.ltrim(history, 0, size - 1)
        batch.zincrby(f"user_affinity:{viewer_id}", AFFINITY[kind], category_id)
        batch.expire(f"user_affinity:{viewer_id}", 7776000)
    else:
        history = f"session_history:{viewer_id.removeprefix('guest:')}"
        batch.lrem(history, 0, product_id)
        batch.lpush(history, [product_id])
        batch.ltrim(history, 0, 19)
        batch.expire(history, 1800)
    vs.exec(batch, raise_on_error=True)
```

Then `DEL recs:feed:<viewerId>` on `valkey-cache` and `XACKDEL events:interaction recs ACKED IDS ...`. The delete comes **after** the write: deleting first would let a request rebuild the feed from the old state and cache it for 60 s.

No dedupe key, for the same reason as feature 04: a redelivered entry re-applies a list move (harmless) and adds affinity once more (bounded, approximate).

The same verified commands with `valkey-cli`:

```
LREM user_history:user:0194bbbb-...-000000000001 0 product:0194aaaa-...-000000000001
(integer) 1
LPUSH user_history:user:0194bbbb-...-000000000001 product:0194aaaa-...-000000000001
(integer) 2
LTRIM user_history:user:0194bbbb-...-000000000001 0 49
OK
LRANGE user_history:user:0194bbbb-...-000000000001 0 9
1) "product:0194aaaa-...-000000000001"
2) "product:0194aaaa-...-000000000002"
ZRANGE user_affinity:user:0194bbbb-...-000000000001 0 2 REV WITHSCORES
1) "category:018cc251-fbd0-758a-8f9d-8c4dbc240bd3"
2) "3"
3) "category:018cc251-f7e8-7ba6-a0d7-52bfd754e568"
4) "1"
```

#### Order consumer (`recs` group on `events:order`, `order.confirmed` only)

1. `zincr_once.lua` (feature 04, section 3) with `KEYS[1] = dedupe:recs:<outboxId>` and, for the first 20 distinct lines, `copurchase:<a>` += 1 member `<b>` for every ordered pair `a != b` (expire-at `0`), plus `user_affinity:<userId>` += 5 for each line's category (expire-at `now + 7776000`). Verified: 3 lines give 6 pair increments, the duplicate delivery returns `0`.

```python
MAX_LINES = 20


def copurchase_pairs(product_ids: list[str]) -> list[tuple[str, str]]:
    """Ordered pairs (a, b), a != b, from the first MAX_LINES distinct lines of one order."""
    lines = list(dict.fromkeys(product_ids))[:MAX_LINES]
    return [(a, b) for a in lines for b in lines if a != b]
# 50 lines give 380 pairs (20 * 19)
```

2. `user_purchased:<userId>`: `platform/scripts/zadd_if_exists.lua` adds the products only if the set exists (verified: `0` for a missing set, `1` and TTL 7776000 for an existing one). When it returns `0`, the consumer rebuilds the set from PostgreSQL, which already includes this order:

   ```lua
   -- KEYS[1] = user_purchased:<userId>. ARGV[1] = TTL seconds; ARGV[2 ..] = score, member pairs.
   -- Returns 1 when the set existed and was updated, 0 when it is missing (caller rebuilds it from PostgreSQL).
   if server.call('EXISTS', KEYS[1]) == 0 then
     return 0
   end
   for i = 2, #ARGV, 2 do
     server.call('ZADD', KEYS[1], ARGV[i], ARGV[i + 1])
   end
   server.call('EXPIRE', KEYS[1], ARGV[1])
   return 1
   ```

   ```sql
   SELECT oi.product_id, extract(epoch FROM max(o.confirmed_at))::bigint AS last_bought_ts
   FROM shop.orders o
   JOIN shop.order_items oi ON oi.order_id = o.id
   WHERE o.user_id = :user_id AND o.confirmed_at IS NOT NULL
   GROUP BY oi.product_id
   ORDER BY last_bought_ts DESC
   LIMIT 500;
   ```

   The rebuild writes `DEL`, `ZADD <key> 0 __none__ <ts> <productId> ...`, `EXPIRE <key> 7776000` in one atomic batch. The sentinel keeps an empty history distinguishable from an expired key. Without this, a set that expired after 90 quiet days would be recreated by the next order holding only that order, and older purchases would be suggested again. The API rebuilds the same way when it finds the set missing for a signed-in user.

   A purchase counts once the order is confirmed, even if it is cancelled later (same rule as the leaderboards).

3. `DEL recs:feed:<userId>` on `valkey-cache`, then `XACKDEL events:order recs ACKED IDS 1 <entryId>`.

Co-purchase sets grow to at most the number of products bought with a product. `shortcut: no trimming of copurchase:<productId>; when a set passes 1,000 members, add a nightly ZREMRANGEBYRANK <key> 0 -1001.`

Co-purchase rebuild (disaster recovery, `flask recs rebuild-copurchase`, with the `recs` consumer stopped and the same outbox-marking step as the leaderboard rebuild in `04-trending.md` section 6, using `dedupe:recs:`). Verified:

```sql
WITH lines AS (
  SELECT oi.order_id, oi.product_id,
         row_number() OVER (PARTITION BY oi.order_id ORDER BY oi.line_no) AS n
  FROM shop.order_items oi
  JOIN shop.orders o ON o.id = oi.order_id
  WHERE o.confirmed_at IS NOT NULL
)
SELECT a.product_id AS product_id, b.product_id AS other_id, count(*) AS orders
FROM lines a
JOIN lines b ON b.order_id = a.order_id AND b.product_id <> a.product_id
WHERE a.n <= 20 AND b.n <= 20
GROUP BY a.product_id, b.product_id
ORDER BY a.product_id, orders DESC, b.product_id;
```

#### Personalized feed

Inputs for a signed-in user: `LRANGE user_history:<userId> 0 9` (recent products) and `ZRANGE user_affinity:<userId> 0 2 REV` (top 3 categories). For a guest: `LRANGE session_history:<guestId> 0 19`, then `JSON.MGET <productId> ... $.categoryId` and the 3 most frequent categories.

Candidates (`features/recs/feed.py`; verified as a standalone module, only the import paths differ):

```python
import json

from glide_sync import Batch, Script

from shop.features.trending.keys import window_keys
from shop.settings import settings

ZUNION_TOP = Script(open(SCRIPTS / "zunion_top.lua").read())
W_CATEGORY, W_COPURCHASE, W_GLOBAL, W_GRAPH = 3.0, 2.0, 1.0, 2.0
FEED_SIZE, DISCOVERY_SHARE = 20, 0.2   # 16 familiar + 4 discovery


def _pairs(reply) -> list[tuple[str, float]]:
    return [(reply[i].decode(), float(reply[i + 1])) for i in range(0, len(reply), 2)]


def feed_candidates(vs, viewer_id: str, recent: list[str], top_categories: list[str], purchased_key: str | None,
                    now: int, graph_scores: dict[str, float] | None = None) -> list[tuple[str, float]]:
    """Blend product-only sets: 24 h trending of the viewer's top categories, co-purchase of the
    last viewed products, global 24 h trending. Affinity sets (category members) are never unioned."""
    keys: list[str] = []
    weights: list[str] = []
    for cat in top_categories:
        k, w = window_keys(f"cat:{cat}", "24h", now)
        keys += k
        weights += [f"{W_CATEGORY * float(x):.4f}" for x in w]
    for pid in recent[:3]:
        keys.append(f"copurchase:{pid}")
        weights.append(f"{W_COPURCHASE:.4f}")
    k, w = window_keys("global", "24h", now)
    keys += k
    weights += [f"{W_GLOBAL * float(x):.4f}" for x in w]
    excl = [purchased_key] if purchased_key else []
    reply = vs.invoke_script(ZUNION_TOP, keys=keys + excl, args=["100", str(len(excl))] + weights)
    scores = dict(_pairs(reply))
    for pid, s in (graph_scores or {}).items():
        scores[pid] = scores.get(pid, 0.0) + W_GRAPH * s
    for pid in recent[:10]:
        scores.pop(pid, None)   # shown in "Recently viewed" instead
    return sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
```

With 3 categories that is at most 3 * 25 + 3 + 25 + 1 = 104 keys in one script call. `graph_scores` are the "people like you" results from FalkorDB (below); graph products the user already bought are excluded by the Cypher query itself. The weights 3, 2, 1 are the HACKATHON ones; they live in settings so they can be tuned.

Verified run: a user with history `[P1]`, top category A (P1 to P15 trending), `copurchase:P1 = {P20: 4}`, P15 purchased, P29 from the graph. The top 5 were P14 (42), P13 (39), P12 (36), P11 (33), P10 (30); P15 (purchased) and P1 (just viewed) were absent.

Filter and pick (verified):

```python
CARD_RETURN = ["RETURN", "14", "name", "$.price", "AS", "price", "categoryId", "$.slug", "AS", "slug",
               "$.images", "AS", "images", "$.ratings", "AS", "ratings"]
JSON_FIELDS = ("price", "images", "ratings")


def render_filter(vs, ids: list[str]) -> dict[str, dict]:
    """Active products (index FILTER) that are in stock, keyed by product ID, with their card fields."""
    if not ids:
        return {}
    rows = vs.custom_command(["FT.SEARCH", settings.search_index, "*", "INKEYS", str(len(ids)), *ids,
                              *CARD_RETURN, "LIMIT", "0", str(len(ids))])
    docs = {k.decode(): {f.decode(): (json.loads(v) if f.decode() in JSON_FIELDS else v.decode())
                         for f, v in d.items()} for k, d in rows[1].items()}
    stock = vs.custom_command(["MGET", *[f"stock:{p}" for p in docs]]) if docs else []
    return {p: d for (p, d), s in zip(docs.items(), stock) if s is not None and int(s) > 0}


def pick(vs, viewer_id: str, ranked: list[str], discovery: list[str], day: str) -> list[str]:
    """Unseen before seen (Bloom filter per viewer and day); 80% familiar, 20% discovery."""
    seen_key = f"recs_seen:{viewer_id}:{day}"
    discovery = [p for p in discovery if p not in ranked]
    pool = ranked + discovery
    flags = vs.custom_command(["BF.MEXISTS", seen_key, *pool]) if pool else []
    seen = {p for p, f in zip(pool, flags) if f}
    fam = [p for p in ranked if p not in seen] + [p for p in ranked if p in seen]
    disc_unseen = [p for p in discovery if p not in seen]
    disc = disc_unseen[:int(FEED_SIZE * DISCOVERY_SHARE)]
    out = fam[:FEED_SIZE - len(disc)] + disc
    if len(out) < FEED_SIZE:  # short on one side: fill from the rest, unseen before seen
        rest = fam + disc_unseen + [p for p in discovery if p in seen]
        out += [p for p in dict.fromkeys(rest) if p not in out][:FEED_SIZE - len(out)]
    if out:
        b = Batch(is_atomic=True)
        b.custom_command(["BF.INSERT", seen_key, "CAPACITY", "1000", "ERROR", "0.01", "ITEMS", *out])
        b.custom_command(["EXPIRE", seen_key, "172800", "NX"])
        vs.exec(b, raise_on_error=True)
    return out
```

`render_filter` returns the card fields by JSON path because `RETURN` of a bare name only works for indexed fields (`slug`, `images` and `ratings` are not indexed, and the `price` field is the amount only); see feature 04 section 3, "Rendering". Verified with GLIDE on Search 1.3: of an active in-stock product, an archived one, an active one with `stock:` 0 and a missing key, only the first came back, with `price` `{"amount": 1000, "currency": "INR"}`, the full `images` list and `ratings`. `settings.search_index` is the index name (`SEARCH_INDEX`, default `idx:products`, ADR 0007).

- **Familiar** items: candidates whose `categoryId` is one of the viewer's top categories, or that came from co-purchase or the graph.
- **Discovery** items: the global 24 h trending top 50 (`zunion_top.lua` on the global hourly buckets) whose category is not one of the viewer's top categories. 4 of 20 slots (20%).
- **Diversity:** items shown today are demoted, not banned. If the pool is small, seen items fill the feed rather than leaving it short. The verified run returned 20 items, archived P7 and out-of-stock P8 filtered out.
- The filter is updated when the feed is built, not when items are scrolled into view; a cached feed (60 s) is shown unchanged, and each rebuild (cache expiry or a new interaction) moves on to unseen items.

Bloom filter commands (verified): `BF.MEXISTS` on a missing key returns zeros; `BF.INSERT ... CAPACITY 1000 ERROR 0.01 ITEMS ...` creates it; `EXPIRE ... 172800 NX` sets the TTL only once (second `EXPIRE ... NX` returns `0`). `BF.RESERVE` is not used because it fails with `ERR item exists` on an existing filter. A false positive (1%) only demotes an unseen item.

Cold start (no history, no affinity, empty trending, for example right after a deploy): `FT.SEARCH idx:products "*" SORTBY rating DESC LIMIT 0 40 RETURN 2 name categoryId` (sorting a `*` query verified; `rating` is `NUMERIC SORTABLE` in the feature 06 schema).

The JSON result is cached in `valkey-cache` as `recs:feed:<viewerId>` with `EX 60`.

#### Customers also bought (`/similar/:productId`)

1. `ZRANGE copurchase:<productId> 0 19 REV WITHSCORES` (fast path, same-order co-purchase).
2. If fewer than 10 remain after filtering: FalkorDB `ALSO_BOUGHT` (same customers, any order), 100 ms timeout.
3. If still fewer than 10: "more like this" from feature 07, `similar(product_id, limit=10)` in `features/search/similar.py` ([07-vector-search.md](07-vector-search.md) section 3.4). It runs a same-category KNN with `limit + 1` on `idx:products`, drops the product itself by key and drops rows over the 0.5 cosine distance cut-off. It returns `[]` for a product without an embedding, so this step adds nothing then. Recommendations do not run their own vector query: 07 measured that `VECTOR_RANGE 0.2` returns only the product itself on this catalog.

Each item carries `source`: `copurchase`, `graph` or `similar`. The merged list (before the per-user filter) is cached 300 s per product; for a signed-in user the API then drops purchased items with `ZMSCORE user_purchased:<userId> <p1> ...` (nil = not bought).

#### FalkorDB graph `recs`

Separate service (ADR 0008), unmodified image `falkordb/falkordb:6.2.1-valkey` (module `graph` 60201). Node IDs are bare PostgreSQL UUIDs, because the graph is rebuilt from PostgreSQL; the API converts at the boundary.

```
(:User {id: <userUuid>})-[:BOUGHT {orderId: <orderUuid>, at: <unixSeconds>, qty: <n>}]->(:Product {id: <productUuid>, categoryId: <categoryUuid>})-[:IN]->(:Category {id: <categoryUuid>})
```

One `BOUGHT` edge per user, product and order. Keying the edge on `orderId` makes writes idempotent: an aggregated edge with `qty = qty + it.qty` would double count on redelivery.

Indexes, created once by the ops job:

```
GRAPH.QUERY recs "CREATE INDEX FOR (u:User) ON (u.id)"
Labels added: 1
Indices created: 1
GRAPH.QUERY recs "CREATE INDEX FOR (p:Product) ON (p.id)"
GRAPH.QUERY recs "CREATE INDEX FOR (c:Category) ON (c.id)"
```

`GRAPH.EXPLAIN` of the lookup shows `Node By Index Scan | (@anon_0:Product)`.

Write, consumer group `graph` on `events:order` (`order.confirmed`), verified with `valkey-cli` parameters:

```
GRAPH.QUERY recs "CYPHER uid='0194bbbb-...-000000000001' oid='0194dddd-...-000000000001' at=1796079302 items=[{pid:'0194aaaa-...-000000000001',cid:'018cc251-...',qty:1},{pid:'0194aaaa-...-000000000002',cid:'018cc251-...',qty:2}] MERGE (u:User {id: $uid}) WITH u UNWIND $items AS it MERGE (p:Product {id: it.pid}) ON CREATE SET p.categoryId = it.cid MERGE (c:Category {id: it.cid}) MERGE (p)-[:IN]->(c) MERGE (u)-[b:BOUGHT {orderId: $oid}]->(p) ON CREATE SET b.at = $at, b.qty = it.qty"
Nodes created: 4
Properties set: 12
Relationships created: 4
(same query again)
(no nodes, properties or relationships created)
```

Python (`clients/falkor.py` + `features/recs/graph.py`, verified with `falkordb` 1.8.2):

```python
UPSERT_ORDER = """
MERGE (u:User {id: $uid})
WITH u
UNWIND $items AS it
MERGE (p:Product {id: it.pid})
  ON CREATE SET p.categoryId = it.cid
MERGE (c:Category {id: it.cid})
MERGE (p)-[:IN]->(c)
MERGE (u)-[b:BOUGHT {orderId: $oid}]->(p)
  ON CREATE SET b.at = $at, b.qty = it.qty
"""

ALSO_BOUGHT = """
MATCH (:Product {id: $pid})<-[:BOUGHT]-(u:User)-[:BOUGHT]->(rec:Product)
WHERE rec.id <> $pid
RETURN rec.id AS id, count(DISTINCT u) AS buyers
ORDER BY buyers DESC, id
LIMIT $k
"""

PEOPLE_LIKE_YOU = """
MATCH (me:User {id: $uid})-[:BOUGHT]->(:Product)<-[:BOUGHT]-(peer:User)-[:BOUGHT]->(rec:Product)
WHERE peer <> me AND NOT (me)-[:BOUGHT]->(rec)
RETURN rec.id AS id, count(DISTINCT peer) AS peers
ORDER BY peers DESC, id
LIMIT $k
"""


def upsert_order(g, order_id: str, user_id: str, at: int, items: list[dict]) -> None:
    g.query(UPSERT_ORDER, {"uid": user_id, "oid": order_id, "at": at, "items": items})


def also_bought(g, product_id: str, k: int = 10) -> list[tuple[str, int]]:
    return [(r[0], r[1]) for r in g.ro_query(ALSO_BOUGHT, {"pid": product_id, "k": k}, timeout=100).result_set]


def people_like_you(g, user_id: str, k: int = 20) -> list[tuple[str, int]]:
    return [(r[0], r[1]) for r in g.ro_query(PEOPLE_LIKE_YOU, {"uid": user_id, "k": k}, timeout=100).result_set]
```

`g = FalkorDB(host=..., port=..., password=...).select_graph("recs")`. Verified on test data (user 1 bought P1 and P2 in one order and P4 in another; user 2 bought P1 in one order and P3 in another): `also_bought(P1)` returned P2, P3 and P4 with one buyer each; `people_like_you(user1)` returned P3 only (P1 and P2 are already user 1's). The `copurchase:` set for P1 holds only P2, because P3 was bought in a different order. That cross-order link is what the graph adds.

Rebuild from PostgreSQL (`flask graph rebuild`, safe while the consumer runs because every write is a `MERGE`; verified: 5 edges after the rebuild and still 5 after replaying a duplicate event):

```sql
SELECT o.id::text, o.user_id::text, extract(epoch FROM o.confirmed_at)::bigint,
       jsonb_agg(jsonb_build_object('pid', oi.product_id, 'cid', p.category_id, 'qty', oi.quantity)
                 ORDER BY oi.line_no)
FROM shop.orders o
JOIN shop.order_items oi ON oi.order_id = o.id
JOIN shop.products p ON p.id = oi.product_id
WHERE o.confirmed_at IS NOT NULL AND o.id > %(after)s
GROUP BY o.id
ORDER BY o.id
LIMIT 500
```

Keyset pagination on `o.id`, starting from `00000000-0000-0000-0000-000000000000`.

License: FalkorDB is dual-licensed SSPLv1 or AGPLv3. We run the upstream image unmodified as its own service and talk to it over the network; the `graph` module is never loaded into `valkey-state` or `valkey-cache` and never added to the `valkey-bundle` image. Modifying FalkorDB itself would bring AGPL source-sharing obligations; that is out of scope.

Cluster mode (not v1): the interaction batch touches `user_history` and `user_affinity` of one user (tag `{<userId>}` would keep them together); `zincr_once` for an order touches many `copurchase:` keys and would split per slot; `zunion_top.lua` needs all its keys in one slot, which conflicts with per-product sets, so the feed would union client-side.

## 4. API

The viewer is resolved by `platform/viewer.py` (feature 04, section 7). Product items in responses have the shape `{"productId", "name", "slug", "price", "image", "categoryId", "score", "source"}`.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/recommendations/personalized` | optional (user or guest) | `?limit=1..20` (default 20) | `200 {"viewerId": "user:..." or "guest", "generatedAt", "items": [{..., "source": "category\|copurchase\|graph\|trending\|discovery\|popular"}]}` | `400 invalid_limit` |
| GET | `/api/recommendations/similar/:productId` | optional | `?limit=1..20` (default 10) | `200 {"productId", "items": [{..., "source": "copurchase\|graph\|similar"}]}` | `400 invalid_id`, `404 product_not_found` |
| GET | `/api/recommendations/recently-viewed` | optional | `?limit=1..50` (default 20; guests at most 20) | `200 {"items": [...]}` newest first, archived products dropped, out-of-stock kept and marked `"inStock": false` (still useful for "Continue shopping") | `400 invalid_limit` |
| GET | `/api/recommendations/trending-for-you` | optional | `?window=1h\|6h\|24h` (default 24h), `?limit=1..20` | `200 {"window", "categories": ["category:..."], "items": [...]}`: feature 04 `top()` per top category, merged round-robin, purchased removed; no categories: global trending | `400 invalid_window`, `400 invalid_limit` |
| POST | `/api/recommendations/events` | optional, CSRF header with a session cookie | `{"type": "view\|add_to_cart", "productId": "product:<uuid>"}` | `202 {"accepted": true}`; `add_to_cart` appends nothing | `400 invalid_type`, `400 invalid_id`, `404 product_not_found` (`view`), `429 rate_limit_exceeded` |

For `type view`, `POST /api/recommendations/events` calls the same `interactions.record()` as `POST /api/events/view` (feature 04). The storefront calls one of them per view, never both. `type add_to_cart` is validated and accepted (`202`) but appends nothing, like `POST /api/events/add-to-cart`: the cart service appends `add_to_cart` after a real quantity increase, so a client can't raise its own or anyone's affinity or trending without a cart. `purchase` is not an accepted type here: purchases come only from `order.confirmed`.

## 5. Flows

### Interaction to recommendations

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant VS as valkey-state
  participant RC as recs consumer
  participant VC as valkey-cache
  B->>API: POST /api/recommendations/events (type view, productId)
  API->>VS: JSON.GET product:<uuid> $.categoryId
  API->>VS: XADD events:interaction MAXLEN ~ 1000000 * ...
  API-->>B: 202
  RC->>VS: XREADGROUP GROUP recs ... STREAMS events:interaction events:order > >
  RC->>VS: Batch: LREM, LPUSH, LTRIM history, ZINCRBY + EXPIRE affinity
  RC->>VC: DEL recs:feed:<viewerId>
  RC->>VS: XACKDEL events:interaction recs ACKED IDS 1 <entryId>
  B->>API: GET /api/recommendations/personalized
  API->>VC: GET recs:feed:<viewerId> (miss)
  API->>API: build feed from the new history
```

### Building the personalized feed

```mermaid
sequenceDiagram
  autonumber
  participant API as api
  participant VC as valkey-cache
  participant VS as valkey-state
  participant FK as FalkorDB
  API->>VC: GET recs:feed:<viewerId>
  alt cached
    VC-->>API: JSON
  else miss
    API->>VS: LRANGE user_history 0 9, ZRANGE user_affinity 0 2 REV
    API->>VS: EXISTS user_purchased:<userId> (rebuild from PostgreSQL if missing)
    API->>FK: GRAPH.RO_QUERY recs PEOPLE_LIKE_YOU (100 ms, skipped on error)
    API->>VS: EVALSHA zunion_top KEYS category buckets, copurchase, global buckets, user_purchased
    API->>VS: EVALSHA zunion_top KEYS global buckets (discovery pool)
    API->>VS: FT.SEARCH idx:products "*" INKEYS n ... RETURN 14 name $.price AS price ...
    API->>VS: MGET stock:product:<uuid> ...
    API->>VS: BF.MEXISTS recs_seen:<viewerId>:<day> ...
    API->>VS: Batch: BF.INSERT recs_seen ... ITEMS ..., EXPIRE 172800 NX
    API->>VC: SET recs:feed:<viewerId> <json> EX 60
  end
```

### Feed composition

```mermaid
flowchart TD
  H["history: last 10 products"] --> CP["copurchase sets of last 3, weight 2"]
  A["user_affinity: top 3 categories"] --> CT["24h trending of each category, weight 3"]
  G["global 24h trending, weight 1"] --> U
  CP --> U["zunion_top.lua, product sets only"]
  CT --> U
  X["user_purchased"] -->|exclusion set| U
  U --> M["add graph scores, drop recent products"]
  FK["FalkorDB people like you, weight 2"] --> M
  M --> F["filter: active and in stock"]
  D["discovery: global trending outside top categories"] --> F
  F --> P["pick 16 familiar + 4 discovery, unseen first"]
  P --> BF["BF.INSERT recs_seen"]
  P --> C["cache recs:feed 60 s"]
```

### Customers also bought

```mermaid
flowchart LR
  S["GET similar/productId"] --> Z["copurchase ZSET top 20"]
  Z -->|fewer than 10| GQ["FalkorDB ALSO_BOUGHT, 100 ms"]
  GQ -->|fewer than 10| V["feature 07 similar: KNN, cut-off 0.5"]
  Z --> R["filter active, in stock, not purchased"]
  GQ --> R
  V --> R
  R --> O["items with source"]
```

### Order to co-purchase and graph

```mermaid
sequenceDiagram
  autonumber
  participant R as relay
  participant VS as valkey-state
  participant RC as recs consumer
  participant GC as graph consumer
  participant FK as FalkorDB
  participant PG as PostgreSQL
  R->>VS: XADD events:order ... type order.confirmed payload {...}
  RC->>VS: EVALSHA zincr_once KEYS dedupe:recs:<outboxId>, copurchase pairs, user_affinity
  RC->>VS: EVALSHA zadd_if_exists KEYS user_purchased:<userId>
  alt returned 0
    RC->>PG: SELECT purchased products of the user
    RC->>VS: Batch: DEL, ZADD 0 __none__ ..., EXPIRE 7776000
  end
  RC->>VS: XACKDEL events:order recs ACKED IDS 1 <entryId>
  GC->>VS: XREADGROUP GROUP graph ... STREAMS events:order >
  GC->>FK: GRAPH.QUERY recs UPSERT_ORDER (MERGE, idempotent)
  GC->>VS: XACKDEL events:order graph ACKED IDS 1 <entryId>
```

## 6. Consistency, concurrency and failure modes

| Failure | Effect | Handling |
|---------|--------|----------|
| `valkey-state` down | No recommendations | Endpoints return `200` with `items: []` and `"degraded": true`; the storefront hides the section |
| `valkey-cache` down | Feed rebuilt on every request, no invalidation needed | Cache calls are misses after 100 ms |
| FalkorDB down or slow | No "people like you" and no graph fill | 100 ms timeout, source skipped, `recs_graph_errors_total`; the `graph` group keeps entries pending and catches up later |
| `recs` consumer lags | Feed reflects older behaviour | Alert on `stream_group_lag{group="recs"}`; the cache is still invalidated after each write |
| Consumer crash before ack | Interaction re-applied (list move idempotent, affinity +1 extra) | Accepted; orders are deduped |
| `user_purchased` expired | Old purchases could be suggested | Rebuild on miss in the API and the consumer (`zadd_if_exists.lua`) |
| Race: feed built while the consumer writes | Feed from the old state, cached up to 60 s | The consumer deletes the cache after writing, so the window is the duration of one feed build |
| Bloom filter full (more than 1000 items shown in a day) | False-positive rate rises above 1% | `BF.INSERT` scales the filter (expansion 2, verified in `BF.INFO`); only ranking changes |
| Product archived after being recommended | Stale entry in a cached feed for up to 60 s | Accepted; the product page shows it as unavailable |

## 7. Security and privacy

- History and affinity are personal data. They are keyed by `user:<uuid>` or the random guest ID, never by email; they expire (affinity and purchases 90 days, guest history 30 minutes, Bloom filters 48 h). `user_history` has no TTL, as the registry says; the account deletion flow (feature 01) must `DEL user_history:<userId> user_affinity:<userId> user_purchased:<userId>` and `MATCH (u:User {id: $uid}) DETACH DELETE u` in FalkorDB.
- A viewer can only read its own history and feed: the viewer comes from the session or guest cookie, never from a parameter. No endpoint takes a `userId`.
- Event input is validated as in feature 04 (product exists, server timestamp, rate limited). Cypher always uses parameters (`$uid`, `$pid`, `$items`), never string formatting.
- FalkorDB runs in the cluster network only (ClusterIP service, no NodePort), with a password from a Kubernetes Secret (`FALKORDB_URL`), and `.env` locally. The API uses read-only queries (`GRAPH.RO_QUERY` through `ro_query`); only the `graph` consumer writes.

## 8. Observability

- Metrics: `recs_feed_build_seconds` (histogram), `recs_feed_cache_hits_total`, `recs_feed_items_total{source}`, `recs_seen_demoted_total`, `recs_graph_errors_total`, `recs_purchased_rebuilds_total`, `recs_consumer_lag_seconds`, `graph_consumer_lag_seconds`.
- Logs: `recs.feed_built` (viewer kind, candidate count, per-source counts, no product list), `recs.purchased_rebuilt`.
- Traces: spans `recs.feed`, `recs.similar`, child spans per source including the FalkorDB call.

## 9. Test plan (TDD)

1. Unit: `copurchase_pairs`: 3 distinct lines give 6 pairs, a repeated product counts once, 50 lines give 380.
2. Unit: feed key and weight list: 3 categories give 104 keys including `user_purchased`; category bucket weights are 3 times the window weights.
3. Unit: `pick()` with a fake seen set: unseen first, 16 + 4 split, fills when one side is short.
4. Integration: `test_history_is_newest_first_without_duplicates`, capped at 50 (users) and 20 (guests); guest list TTL 1800.
5. Integration: `test_affinity_weights_1_3_5` and TTL 90 days.
6. Integration: `test_copurchase_pairs_from_order`; `test_duplicate_order_confirmed_is_applied_once` (`dedupe:recs:`).
7. Integration: `test_user_purchased_rebuilds_when_missing` (sentinel written, older orders included).
8. Integration: `test_feed_never_contains_category_ids` (regression for conventions section 7, item 4).
9. Integration: `test_feed_prefers_top_affinity_categories`.
10. Integration: `test_purchased_items_are_excluded_everywhere` (personalized, similar, trending-for-you).
11. Integration: `test_archived_and_out_of_stock_are_filtered`.
12. Integration: `test_second_feed_prefers_unseen_items`; `test_feed_has_discovery_items` (4 of 20 from outside the top categories when available).
13. Integration: `test_new_view_changes_next_feed_within_one_second` (cache deleted after the write).
14. Integration: `test_guest_feed_uses_session_history`; `test_two_users_get_different_feeds`.
15. Integration: `test_cold_start_uses_popular_products`.
16. Integration (FalkorDB): `test_graph_upsert_is_idempotent`, `test_graph_also_bought_across_orders`, `test_people_like_you_excludes_own_purchases`, `test_graph_rebuild_matches_postgres`.
17. Integration: `test_similar_uses_copurchase_first`, then graph, then feature 07's `similar()` (`source: similar`); `test_similar_drops_source_product`; `test_falkordb_down_still_answers` within 150 ms.
18. Integration: `test_add_to_cart_type_appends_nothing`: `POST /api/recommendations/events {"type": "add_to_cart", ...}` returns `202` and `XLEN events:interaction` is unchanged; an `add_to_cart` entry appended by the cart service still moves history and affinity (weight 3).
19. Contract: every endpoint in section 4.

## 10. Issue breakdown

- [`docs/issues/13-recommendations/01-history-and-affinity-consumer.md`](../../issues/13-recommendations/01-history-and-affinity-consumer.md)
- [`docs/issues/13-recommendations/02-copurchase-and-purchased.md`](../../issues/13-recommendations/02-copurchase-and-purchased.md)
- [`docs/issues/13-recommendations/03-recently-viewed-and-trending-for-you.md`](../../issues/13-recommendations/03-recently-viewed-and-trending-for-you.md)
- [`docs/issues/13-recommendations/04-personalized-feed.md`](../../issues/13-recommendations/04-personalized-feed.md)
- [`docs/issues/13-recommendations/05-falkordb-graph.md`](../../issues/13-recommendations/05-falkordb-graph.md)
- [`docs/issues/13-recommendations/06-similar-products.md`](../../issues/13-recommendations/06-similar-products.md)

## 11. Open questions

- Should guest history be merged into the account on login (like the guest cart)? This design leaves it out; feature 01 can add it with `LRANGE session_history:<guestId>` and the same `LREM` / `LPUSH` / `LTRIM` batch.
