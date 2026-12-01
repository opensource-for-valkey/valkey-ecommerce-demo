# 05. Ads

> HACKATHON.md: Challenge 5 (Ads). Depends on: 00-platform, 01-auth (sessions, roles), 02-catalog (category and product read models), 12-rate-limiting, 13-recommendations (`user_affinity:<userId>` for the home page context, optional).

## 1. Goal and scope

Vendors buy sponsored placements for their own products and pages. The storefront asks for ads that fit the page (a category, a search, a product, the home page), shows them, and reports impressions and clicks. Vendors pay per click, never above their daily budget, and see impressions, clicks, spend and click-through rate per day.

In scope:

- Ad creation by vendors, for their own vendor only, with an image uploaded to S3 through a presigned URL; status changes (activate, pause, archive).
- Read model `ad:<uuid>` and targeting sets `ads:category:<categoryId>`, `ads:keyword:<word>` (score = bid), written by the projector.
- Selection: relevance first, then bid, skipping ads over the frequency cap or out of budget.
- A two-step serve flow: selection returns a signed, short-lived token; the impression and the click endpoints accept only that token.
- Counters in Valkey (`ad_impressions`, `ad_clicks`, `ad_spend`, `ad_freq`), rolled up nightly into PostgreSQL `ad_daily_stats`.
- `GET /api/ads/:adId/stats` with CTR.

Out of scope: user segments beyond category affinity (HACKATHON lists "user segments" as a targeting rule; v1 uses the viewer's top categories from feature 13 on the home page), invoicing, ad review or moderation workflow, fraud detection beyond the token and rate limits.

### Decisions

| Question | Decision | Why |
|----------|----------|-----|
| Charge per impression or per click? | **Per click (CPC).** The price is the ad's bid at selection time, carried in the token | Amounts are whole rupees (conventions section 5). A per-impression price is a fraction of a rupee (CPM), which an integer `INCREX BYINT` counter can't hold. HACKATHON's own example bids 500 against a 50,000 budget, which is 100 charges a day: click volume, not impression volume |
| When is the frequency counter incremented? | When the browser reports the impression, not at selection | An ad that is selected but never rendered (closed tab, slot below the fold) must not count against the viewer's cap |
| Frequency cap scope | **3 impressions per viewer per ad per UTC day.** HACKATHON says "per session" in the acceptance criteria and "per day" in the commands | A day is well defined for signed-in users and guests alike; sessions end at logout and would reset the cap. The key is `ad_freq:<viewerId>:<adId>:<YYYYMMDD>` (registry) |
| Budget | Selection skips an ad when `spend + bid > dailyBudget`. The click charges with `INCREX ... UBOUND <dailyBudget>`, so spend never passes the budget | "Ads stop serving when daily budget is exhausted" and no overspend even when many shown ads are clicked late |
| Ranking | Number of matching targeting sets (relevance), then bid, then ad ID | "Select the most relevant ad with highest bid" |
| Forged impressions and clicks | HMAC-signed token from selection, bound to ad, viewer, price and time; one impression and one click per token | A client can't report impressions or clicks for an ad it was not served |

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Ad storage: creatives with targeting rules (categories, keywords, user segments) | PG `ads` (system of record); read model `ad:<uuid>`; sets `ads:category:<categoryId>`, `ads:keyword:<word>`; segments = viewer's top affinity categories for `context=home` | `test_projector_writes_ad_and_targeting_sets` |
| Ad selection: given page, category or search term, most relevant ad with highest bid | Section 3, "Selection"; section 5 | `test_more_relevant_ad_wins_then_higher_bid` |
| Impression tracking: count impressions and clicks per ad | `ad_impression.lua`, `ad_click.lua`; `ad_impressions:<adId>:<YYYYMMDD>`, `ad_clicks:...` | `test_impression_and_click_counters` |
| Enforce daily budget limits | Selection skip + `INCREX ad_spend ... BYINT <price> UBOUND <dailyBudget>` at click | `test_ad_stops_serving_when_budget_exhausted`, `test_spend_never_exceeds_budget_under_concurrency` |
| Frequency capping per session/day | `INCREX ad_freq:<viewerId>:<adId>:<YYYYMMDD> EX 86400 ENX UBOUND 3` at impression; selection skips at 3 | `test_viewer_sees_an_ad_at_most_3_times_a_day` |
| `GET /api/ads?context=...&value=...` | Section 4 | contract test |
| `POST /api/ads/:adId/impression` | Section 4 | contract test |
| `POST /api/ads/:adId/click` | Section 4 | contract test |
| `POST /api/ads` (vendor) | Section 4; vendor ID from the session, never from the body | `test_vendor_creates_ad_for_own_vendor_only` |
| `GET /api/ads/:adId/stats` | Section 4; PG `ad_daily_stats` plus today's Valkey counters | `test_stats_merge_pg_and_today` |
| Ads are served based on relevance to the current page context | Context to targeting sets mapping (section 3) | `test_category_context_selects_category_ads`, `test_search_context_selects_keyword_ads` |
| Higher bids get priority placement | Sort by bid within the same relevance | `test_more_relevant_ad_wins_then_higher_bid` |
| Ads stop serving when daily budget is exhausted | Selection skips `spend + bid > dailyBudget` | `test_ad_stops_serving_when_budget_exhausted` |
| Users don't see the same ad more than 3 times per session | 3 per viewer per ad per day (stricter than per session for anyone with more than one session a day) | `test_viewer_sees_an_ad_at_most_3_times_a_day` |
| CTR is trackable | `ctr = clicks / impressions` per day and in total; `null` when there are no impressions | `test_ctr_is_clicks_over_impressions` |

### HACKATHON.md examples this design does not copy

| HACKATHON example | Problem | This design |
|-------------------|---------|-------------|
| `INCREX ad_spend:{adId}:{date} BYINT {bidAmount} ...` listed with the impression counters | Read as a per-impression charge, it bills ads that were never seen or clicked, and a rupee-per-impression price can't be expressed in whole rupees | Charge at click, with the price signed into the token |
| Frequency cap via `INCREX ad_freq ... UBOUND 3` at serve time | Counts selections, including ads never rendered | Count at the impression report; selection only reads the counter |
| "3 times per session" vs "per user per ad per day" | Contradictory | Per viewer per ad per UTC day, stated in section 1 |
| `POST /api/ads/:adId/impression` and `/click` with no proof | Any client can inflate impressions or clicks for any ad, or burn a competitor's budget | Signed token, one impression and one click per token, rate limits |
| Reply comment `[count, applied]` | For `BYINT`, the second element is the **applied increment**, not `1` (verified: `INCREX ... BYINT 500 UBOUND 1200` replies `[500, 500]`, `[1000, 500]`, then `[1000, 0]`) | Code treats `applied != 0` as success and uses the value as the charged amount |
| `ads:category:...` only | Keyword targeting (`targetKeywords`) has no index | `ads:keyword:<word>` sorted sets (registry) |
| `"imageUrl": "/assets/ads/summer-sale.jpg"` | PG stores an object key, not a URL; and `/assets/*` is the site bucket (frontend static files), not the assets bucket | Read model `imageUrl = ASSETS_BASE_URL + "/" + image_key`, with keys `media/ads/<adUuid>/<uuidv7>.<ext>`; CloudFront serves `/media/*` from the assets bucket (ADR 0003, [ci-cd.md](../ci-cd.md)) |
| `"targetUrl": "/shop?sale=summer"` with no rule | A value like `//evil.example/x` or `/\evil.example` is read by browsers as another host: an open redirect through a sponsored link | `schema.sql` has `CHECK (target_url ~ '^/([^/\\]\|$)')`; the API validates with the same rule (section 7) |

## 3. Data model

### PostgreSQL

From `schema.sql`:

```sql
CREATE TABLE ads (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  vendor_id             uuid NOT NULL REFERENCES vendors (id),
  title                 text NOT NULL,
  image_key             text NOT NULL,
  target_url            text NOT NULL CHECK (target_url ~ '^/([^/\\]|$)'),  -- same-site paths only; rejects //host and /\host
  target_category_ids   uuid[] NOT NULL DEFAULT '{}',
  target_keywords       text[] NOT NULL DEFAULT '{}',
  bid_amount            bigint NOT NULL CHECK (bid_amount > 0),
  daily_budget_amount   bigint NOT NULL CHECK (daily_budget_amount > 0),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  starts_at             timestamptz,
  ends_at               timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               bigint NOT NULL DEFAULT 1,
  CHECK (bid_amount <= daily_budget_amount),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX ads_vendor_idx ON ads (vendor_id);

CREATE TABLE ad_daily_stats (             -- nightly roll-up of the Valkey counters
  ad_id          uuid NOT NULL REFERENCES ads (id),
  day            date NOT NULL,
  impressions    bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  clicks         bigint NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  spend_amount   bigint NOT NULL DEFAULT 0 CHECK (spend_amount >= 0),
  PRIMARY KEY (ad_id, day)
);
```

The `target_url` check comes from the base migration. Verified on PostgreSQL 18 with `schema.sql`: it accepts `/shop?sale=summer`, `/`, `/category/sofas` and rejects `//evil.example/x`, `/\evil.example`, `https://evil.example` (`check_violation`).

Create (verified; the outbox row is in the same transaction, ADR 0006). The ad ID is the one the image upload allocated (section 4), so the insert passes `id` instead of using the column default. `ON CONFLICT (id) DO NOTHING` makes a second create with the same image key return no row, which the API reports as `409 image_already_used`:

```sql
WITH ad AS (
  INSERT INTO shop.ads (id, vendor_id, title, image_key, target_url, target_category_ids, target_keywords,
                        bid_amount, daily_budget_amount, status, starts_at, ends_at)
  VALUES (:ad_id, :vendor_id, :title, :image_key, :target_url, :category_ids, :keywords,
          :bid_amount, :daily_budget_amount, 'draft', :starts_at, :ends_at)
  ON CONFLICT (id) DO NOTHING
  RETURNING id, version
)
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version)
SELECT 'ad', id, 'ad.created', version FROM ad
RETURNING aggregate_id, version;
```

Target categories are checked first: `SELECT count(*) = cardinality(:ids) FROM shop.categories WHERE id = ANY(:ids) AND status = 'active'`.

Status change by the owner only (verified: the wrong vendor gets 0 rows, which the API reports as `404 ad_not_found`):

```sql
WITH ad AS (
  UPDATE shop.ads SET status = :status
  WHERE id = :ad_id AND vendor_id = :vendor_id AND status = ANY(:allowed_from)
  RETURNING id, version
)
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version)
SELECT 'ad', id, 'ad.updated', version FROM ad
RETURNING aggregate_id, version;
```

```mermaid
stateDiagram-v2
  [*] --> draft: POST /api/ads
  draft --> active: activate
  active --> paused: pause
  paused --> active: activate
  draft --> archived: archive
  active --> archived: archive
  paused --> archived: archive
  archived --> [*]
```

### Valkey keys

On `valkey-state`. `<adId>` is `ad:<uuid>`, `<categoryId>` is `category:<uuid>`, `<viewerId>` is `user:<uuid>` or `guest:<guestId>`, `<YYYYMMDD>` is the UTC date.

| Key | Type | TTL | Written by |
|-----|------|-----|------------|
| `ad:<uuid>` | JSON read model with `version` | none | projector |
| `ads:category:<categoryId>` | Sorted set, member `<adId>`, score = bid | none | projector |
| `ads:keyword:<word>` | Sorted set, same | none | projector |
| `ad_impressions:<adId>:<YYYYMMDD>` | Counter | 48 h | impression |
| `ad_clicks:<adId>:<YYYYMMDD>` | Counter | 48 h | click |
| `ad_spend:<adId>:<YYYYMMDD>` | Counter, rupees | 48 h | click |
| `ad_freq:<viewerId>:<adId>:<YYYYMMDD>` | Counter, at most 3 | 24 h | impression |
| `ad_token:<nonce>` | Hash, fields `imp`, `click` | 30 min | impression, click |
| `lock:job:ads-rollup` | String | job timeout | CronJob |

Example key: `ads:category:category:018cc251-f7e8-7ba6-a0d7-52bfd754e568`, `ad_freq:user:0194bbbb-0000-7000-8000-000000000001:ad:0194cccc-0000-7000-8000-000000000001:20261130`.

#### Read model

```json
{"id": "ad:0194cccc-0000-7000-8000-000000000001",
 "vendorId": "vendor:019028a4-b000-75fd-93db-c5276f543d7a",
 "title": "Chairs sale", "imageUrl": "https://d111111abcdef8.cloudfront.net/media/ads/0194cccc-0000-7000-8000-000000000001/0194cccd-...aa.jpg",
 "targetUrl": "/shop?sale=chairs",
 "targetCategories": ["category:018cc251-f7e8-7ba6-a0d7-52bfd754e568"], "targetKeywords": ["chair"],
 "bidAmount": 5, "dailyBudget": 1000, "status": "active", "startsAtTs": null, "endsAtTs": null, "version": 2}
```

`imageUrl` is `ASSETS_BASE_URL + "/" + image_key`. `ASSETS_BASE_URL` is the site origin with no trailing path (`http://localhost:3000` locally, where the dev server proxies `/media` to RustFS). The projector loads the row (verified query below), reads the stored document to learn the old targeting, and calls `platform/scripts/ad_project.lua` with every old and new set key. Lua can't build key names, so all of them must be passed in `KEYS`.

```sql
SELECT id, vendor_id, title, image_key, target_url, target_category_ids, target_keywords, bid_amount,
       daily_budget_amount, status, extract(epoch FROM starts_at)::bigint AS starts_at_ts,
       extract(epoch FROM ends_at)::bigint AS ends_at_ts, version
FROM shop.ads WHERE id = :ad_id;
```

```lua
-- KEYS[1] = ad:<uuid>; KEYS[2 ..] = ads:category:<categoryId> / ads:keyword:<word> sets.
-- ARGV[1] = version the projector read before calling ('0' = no document),
-- ARGV[2] = new row version, ARGV[3] = new JSON document, ARGV[4] = member (ad:<uuid>), ARGV[5] = bid,
-- ARGV[6 ..] = 'add' or 'rem', one per set key.
-- Returns 1 applied, 0 stale event (ignored), -1 the document changed since the projector read it (retry).
local cur = server.call('JSON.GET', KEYS[1], '$.version')
local curv = 0
if cur then
  local arr = cjson.decode(cur)
  if arr[1] ~= nil then curv = tonumber(arr[1]) end
end
if curv >= tonumber(ARGV[2]) then
  return 0
end
if curv ~= tonumber(ARGV[1]) then
  return -1
end
server.call('JSON.SET', KEYS[1], '$', ARGV[3])
for i = 2, #KEYS do
  if ARGV[i + 4] == 'add' then
    server.call('ZADD', KEYS[i], ARGV[5], ARGV[4])
  else
    server.call('ZREM', KEYS[i], ARGV[4])
  end
end
return 1
```

An `active` ad gets `add` for its current sets and `rem` for sets it no longer targets; any other status gets `rem` for all. Verified sequence: version 2 applied (`1`), replay of version 2 (`0`), version 3 with a wrong expected version (`-1`), version 3 moving the ad to another category (`1`; old set empty, new set `{ad:...0001: 5}`). On `-1` the projector re-reads and retries, at most 3 times.

#### Selection

Context to targeting sets:

| `context` | `value` | Sets |
|-----------|---------|------|
| `category` | `category:<uuid>` | `ads:category:<value>` and `ads:category:<parentId>` |
| `product` | `product:<uuid>` | the product's category and its parent (`JSON.GET product:<uuid> $.categoryId`) |
| `search` | the query text, at most 200 characters | `ads:keyword:<word>` for the first 5 distinct words, `[a-z0-9]{2,32}` after lower-casing |
| `home` | none | top 2 categories of `user_affinity:<userId>` (feature 13), `ZRANGE user_affinity:<userId> 0 1 REV`; guests: no sets, empty result |

Keyword normalization (verified, also used when vendors save keywords):

```python
WORD = re.compile(r"[a-z0-9]{2,32}")


def keywords(text: str, limit: int = 5) -> list[str]:
    """Lower-case words of 2 to 32 letters or digits, first `limit` distinct ones."""
    return list(dict.fromkeys(WORD.findall(text.lower())))[:limit]
# keywords("Office CHAIR, office-chair! x") == ["office", "chair"]
```

Steps, in one non-atomic GLIDE batch per step:

1. For each set: `ZRANGE <set> +inf -inf BYSCORE REV LIMIT 0 20 WITHSCORES` (verified reply `{ad:...0001: 5.0}`).
2. Merge: relevance = number of sets the ad appeared in; sort by relevance, then bid, then ad ID, descending. Keep the first 10.
3. `JSON.MGET <adId> ... $` (a missing ad returns `nil`); drop ads that are not `active` or outside `[startsAtTs, endsAtTs)`.
4. `MGET ad_freq:<viewerId>:<adId>:<today> ... ad_spend:<adId>:<today> ...`; drop ads with frequency `>= 3` or `spend + bid > dailyBudget`.
5. Return the first `slots` (1 to 3) ads, each with a token.

Selection writes nothing.

#### Impression and click tokens

```python
def sign_ad_token(secret: bytes, ad_uuid: str, viewer_id: str, price: int, now: int) -> str:
    body = json.dumps({"a": ad_uuid, "v": viewer_id, "p": price, "n": secrets.token_urlsafe(16), "t": now},
                      separators=(",", ":")).encode()
    mac = hmac.new(secret, body, hashlib.sha256).digest()
    return f"{_b64(body)}.{_b64(mac)}"


def verify_ad_token(secret: bytes, token: str, ad_uuid: str, viewer_id: str, now: int, max_age: int) -> dict | None:
    """Return the token claims, or None when the token is forged, for another ad or viewer, or too old."""
    try:
        body_b64, mac_b64 = token.split(".")
        body, mac = _unb64(body_b64), _unb64(mac_b64)
    except ValueError:
        return None
    if not hmac.compare_digest(mac, hmac.new(secret, body, hashlib.sha256).digest()):
        return None
    claims = json.loads(body)
    if claims["a"] != ad_uuid or claims["v"] != viewer_id or not 0 <= now - claims["t"] <= max_age:
        return None
    return claims
```

`_b64` / `_unb64` are URL-safe base64 without padding. Verified: a valid token verifies; a token older than `max_age`, for another ad, for another viewer, with a changed MAC, or malformed returns `None`. The secret is `ADS_TOKEN_SECRET` (32 random bytes, Kubernetes Secret, `.env` locally). The impression must arrive within 5 minutes of selection (`max_age=300`); the click within 30 minutes (`max_age=1800`), the lifetime of `ad_token:<nonce>`.

`platform/scripts/ad_impression.lua` (verified):

```lua
-- KEYS[1] = ad_token:<nonce>, KEYS[2] = ad_freq:<viewerId>:<adId>:<YYYYMMDD>,
-- KEYS[3] = ad_impressions:<adId>:<YYYYMMDD>
-- ARGV[1] = token key TTL seconds
-- Returns an array: recorded, viewsToday. recorded = 0 when this token already recorded its impression.
if server.call('HSETNX', KEYS[1], 'imp', '1') == 0 then
  return {0, 0}
end
server.call('EXPIRE', KEYS[1], ARGV[1])
local freq = server.call('INCREX', KEYS[2], 'EX', '86400', 'ENX', 'UBOUND', '3')
server.call('INCREX', KEYS[3], 'EX', '172800', 'ENX')
return {1, freq[1]}
```

Five tokens for the same viewer and ad replied `[1, 1]`, `[1, 2]`, `[1, 3]`, `[1, 3]`, `[1, 3]`; each repeat of a token replied `[0, 0]`. Impressions 4 and 5 can only happen when the viewer loaded several pages at the same moment, before any of them reported its impression (selection had seen fewer than 3). They are counted as impressions (the ad was shown) and `ad_freq` stays at 3, so the next selection skips the ad.

`platform/scripts/ad_click.lua` (verified):

```lua
-- KEYS[1] = ad_token:<nonce>, KEYS[2] = ad_clicks:<adId>:<YYYYMMDD>, KEYS[3] = ad_spend:<adId>:<YYYYMMDD>
-- ARGV[1] = price (the bid carried in the token), ARGV[2] = daily budget
-- Returns an array: status, charged. status 1 = click recorded, 0 = duplicate click, -1 = no impression for this token.
-- charged = the amount added to spend, 0 when the budget had no room left.
local tok = server.call('HMGET', KEYS[1], 'imp', 'click')
if not tok[1] then
  return {-1, 0}
end
if tok[2] then
  return {0, 0}
end
server.call('HSET', KEYS[1], 'click', '1')
server.call('INCREX', KEYS[2], 'EX', '172800', 'ENX')
local spend = server.call('INCREX', KEYS[3], 'BYINT', ARGV[1], 'UBOUND', ARGV[2], 'EX', '172800', 'ENX')
return {1, spend[2]}
```

The API reads the current budget with `JSON.GET ad:<uuid> $.dailyBudget` before calling the script. With price 5 and budget 12: clicks replied `[1, 5]`, `[1, 5]`, `[1, 0]`, `[1, 0]` (spend stopped at 10); repeats `[0, 0]`; a token with no impression `[-1, 0]`. Final counters `MGET`: impressions `5`, clicks `4`, spend `10`, frequency `3`. A click that finds no budget room is counted but free.

Counter commands as sent (verified with `valkey-cli`):

```
INCREX ad_freq:user:0194bbbb-...-000000000001:ad:0194cccc-...-000000000001:20261130 EX 86400 ENX UBOUND 3
1) (integer) 1
2) (integer) 1
INCREX ad_spend:ad:0194cccc-...-000000000001:20261130 BYINT 500 UBOUND 1200 EX 172800 ENX
1) (integer) 500
2) (integer) 500
... third call:
1) (integer) 1000
2) (integer) 0
```

#### Nightly roll-up

CronJob `ads-rollup` at 00:15 UTC copies day D-1 (the counters live 48 h, so D-1 is still there) for every ad with `status <> 'draft'`: `MGET` of the three counters in chunks of 500 ads, then one upsert per chunk (verified; a second run with lower values keeps the higher ones, so a re-run after a Valkey restart that lost the last second can't lower PostgreSQL):

```sql
INSERT INTO shop.ad_daily_stats AS s (ad_id, day, impressions, clicks, spend_amount)
SELECT * FROM unnest(:ad_ids::uuid[], :days::date[], :impressions::bigint[], :clicks::bigint[], :spend::bigint[])
ON CONFLICT (ad_id, day) DO UPDATE
SET impressions  = GREATEST(s.impressions,  EXCLUDED.impressions),
    clicks       = GREATEST(s.clicks,       EXCLUDED.clicks),
    spend_amount = GREATEST(s.spend_amount, EXCLUDED.spend_amount);
```

Ads whose three counters are all missing are skipped. The job holds `lock:job:ads-rollup` (platform leader lock). It can be re-run safely any time within 48 h of the day's end.

Cluster mode (not v1): `ad_impression.lua` and `ad_click.lua` touch a token key and per-ad keys, which would need a shared hash tag (`ad_token:{<adId>}:<nonce>`, `ad_freq:<viewerId>:{<adId>}:<day>`, `ad_impressions:{<adId>}:<day>`); `ad_project.lua` touches many sets and would split into per-set calls.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/ads` | optional (session or guest cookie) | `?context=category\|product\|search\|home&value=...&slots=1..3` (default 1) | `200 {"ads": [{"id": "ad:...", "title", "imageUrl", "targetUrl", "vendorId", "token": "<token>"}]}`; empty list when nothing fits | `400 invalid_context`, `400 invalid_id`, `400 invalid_value`, `429 rate_limit_exceeded` |
| POST | `/api/ads/:adId/impression` | same viewer as the selection | `{"token": "<token>"}` | `200 {"recorded": true}`; `{"recorded": false}` for a repeat | `400 invalid_ad_token` (forged, other ad or viewer, older than 5 min), `429 rate_limit_exceeded` |
| POST | `/api/ads/:adId/click` | same viewer | `{"token": "<token>"}` | `200 {"targetUrl": "/shop?sale=chairs", "recorded": true}`; repeat: `recorded: false` | `400 invalid_ad_token`, `409 impression_required` (no impression recorded for the token), `429 rate_limit_exceeded` |
| POST | `/api/ads/image-uploads` | `vendor` (own vendor); `admin` with `vendorId` | `{"contentType": "image/jpeg\|image/png\|image/webp", "contentLength": 1..1000000}` | `201 {"adId": "ad:<uuidv7>", "imageKey": "media/ads/<adUuid>/<uuidv7>.webp", "uploadUrl": "...", "headers": {"Content-Type": ..., "x-amz-meta-vendor": "<vendorUuid>"}, "expiresIn": 300}` | `400 invalid_image`, `403 forbidden` |
| POST | `/api/ads` | `vendor` (own vendor); `admin` with `vendorId` | `{"title": 1..80 chars, "imageKey", "targetUrl", "targetCategories": [<=10 category IDs], "targetKeywords": [<=20 words], "bidAmount": 1..100000, "dailyBudget": bidAmount..10000000, "startsAt"?, "endsAt"?}` | `201` ad document, `status: "draft"` | `400 validation_error` (details per field), `400 invalid_target_url`, `400 image_not_found` (missing, or uploaded for another vendor), `400 image_mismatch` (size, type or magic bytes differ), `409 image_already_used`, `403 forbidden` |
| PATCH | `/api/ads/:adId` | owner vendor or admin | `{"status": "active\|paused\|archived"}` | `200` ad document | `404 ad_not_found` (also for another vendor's ad), `409 invalid_transition` |
| GET | `/api/ads/:adId/stats` | owner vendor or admin | `?from=YYYY-MM-DD&to=YYYY-MM-DD` (at most 90 days, default last 7) | `200 {"adId", "days": [{"day": "2026-11-29", "impressions": 120, "clicks": 7, "spendAmount": 35, "ctr": 0.0583}], "totals": {...}}` | `404 ad_not_found`, `400 invalid_range` |

`PATCH /api/ads/:adId` is not in HACKATHON.md. It is the minimum needed to turn a draft on and to stop an ad; only `status` can change in v1.

Stats read PostgreSQL for closed days (verified):

```sql
SELECT day, impressions, clicks, spend_amount,
       CASE WHEN impressions > 0 THEN round(clicks::numeric / impressions, 4) END AS ctr
FROM shop.ad_daily_stats
WHERE ad_id = :ad_id AND day BETWEEN :from AND :to
ORDER BY day;
```

Today and yesterday also come from `MGET ad_impressions:<adId>:<day> ad_clicks:... ad_spend:...`; when both sources have a day, each field takes the larger value (the same rule as the roll-up). Ownership is checked with `SELECT vendor_id FROM shop.ads WHERE id = :ad_id`.

Image upload. The upload allocates the ad's ID, so the key can follow the `media/ads/<adUuid>/` layout before the ad row exists (conventions section 4: Python generates an ID when the row doesn't exist yet). The vendor is bound to the object through signed metadata. Verified with boto3 1.44 against RustFS 1.0.7: the URL's `X-Amz-SignedHeaders` are `content-length;content-type;host;x-amz-meta-vendor`; a PUT with the returned headers gives `200`; the same URL with another `x-amz-meta-vendor`, without it, or with another `Content-Type` gives `403`; `head_object` returns `Metadata {"vendor": "<vendorUuid>"}`.

```python
ALLOWED = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
MAX_BYTES = 1_000_000


def ad_image_upload_url(s3, bucket: str, vendor_uuid: str, content_type: str, content_length: int) -> dict:
    """Presigned PUT for one ad creative. The signature covers Content-Type, Content-Length and the vendor metadata."""
    if content_type not in ALLOWED or not 0 < content_length <= MAX_BYTES:
        raise ValueError("invalid_image")
    ad_uuid = uuid.uuid7()
    key = f"media/ads/{ad_uuid}/{uuid.uuid7()}.{ALLOWED[content_type]}"
    url = s3.generate_presigned_url(
        "put_object",
        Params={"Bucket": bucket, "Key": key, "ContentType": content_type, "ContentLength": content_length,
                "Metadata": {"vendor": vendor_uuid}},
        ExpiresIn=300,
    )
    return {"adId": f"ad:{ad_uuid}", "imageKey": key, "uploadUrl": url,
            "headers": {"Content-Type": content_type, "x-amz-meta-vendor": vendor_uuid}, "expiresIn": 300}


MAGIC = {"image/jpeg": lambda b: b[:3] == b"\xff\xd8\xff",
         "image/png": lambda b: b[:8] == b"\x89PNG\r\n\x1a\n",
         "image/webp": lambda b: b[:4] == b"RIFF" and b[8:12] == b"WEBP"}
KEY = re.compile(r"media/ads/([0-9a-f-]{36})/[0-9a-f-]{36}\.(jpg|png|webp)")


def check_ad_image(s3, bucket: str, key: str, vendor_uuid: str) -> str:
    """Return the ad UUID the key was allocated for, or raise image_not_found / image_mismatch."""
    m = KEY.fullmatch(key)
    if not m or uuid.UUID(m[1]).version != 7:
        raise ValueError("image_not_found")
    try:
        head = s3.head_object(Bucket=bucket, Key=key)
    except s3.exceptions.ClientError:
        raise ValueError("image_not_found")
    if head["Metadata"].get("vendor") != vendor_uuid:
        raise ValueError("image_not_found")  # same answer as a missing key, so keys can't be probed
    ctype = head["ContentType"]
    first = s3.get_object(Bucket=bucket, Key=key, Range="bytes=0-11")["Body"].read()
    if (ALLOWED.get(ctype) != m[2] or not 0 < head["ContentLength"] <= MAX_BYTES
            or not MAGIC[ctype](first)):
        raise ValueError("image_mismatch")
    return m[1]
```

`POST /api/ads` calls `check_ad_image` with the caller's vendor UUID (an admin's `vendorId`) and inserts the ad with the returned UUID as its ID. The magic-byte check is the one feature 02 runs on product images. Verified against RustFS: a PNG uploaded as `image/png` passes; a JPEG-typed object whose bytes are PNG, a key with another vendor's metadata and a missing key are rejected. Browsers get the image from the CloudFront `/media/*` behaviour, which adds `X-Content-Type-Options: nosniff`, so a file is never rendered as anything but its declared image type.

## 5. Flows

### Serve, impression, click

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant VS as valkey-state
  B->>API: GET /api/ads?context=category&value=category:<uuid>
  API->>VS: ZRANGE ads:category:<id> +inf -inf BYSCORE REV LIMIT 0 20 WITHSCORES (leaf and parent)
  API->>VS: JSON.MGET ad:<uuid> ... $
  API->>VS: MGET ad_freq:<viewer>:<ad>:<day> ... ad_spend:<ad>:<day> ...
  API->>API: drop inactive, capped, out of budget, sign token (ad, viewer, price, nonce, time)
  API-->>B: 200 ads with tokens
  B->>B: slot becomes visible
  B->>API: POST /api/ads/<adId>/impression (token)
  API->>API: verify HMAC, ad, viewer, age under 5 min
  API->>VS: EVALSHA ad_impression KEYS ad_token:<nonce> ad_freq:... ad_impressions:...
  VS-->>API: [1, viewsToday]
  API-->>B: 200 recorded
  B->>API: POST /api/ads/<adId>/click (token)
  API->>API: verify HMAC, age under 30 min
  API->>VS: EVALSHA ad_click KEYS ad_token:<nonce> ad_clicks:... ad_spend:... ARGV price budget
  VS-->>API: [1, charged]
  API-->>B: 200 targetUrl
  B->>B: navigate to targetUrl (same-site path)
```

### Create and project

```mermaid
sequenceDiagram
  autonumber
  participant V as Vendor browser
  participant API as api
  participant S3 as S3 store
  participant PG as PostgreSQL
  participant P as projector
  participant VS as valkey-state
  V->>API: POST /api/ads/image-uploads (contentType, contentLength)
  API-->>V: 201 adId, uploadUrl, imageKey media/ads/<adUuid>/<uuidv7>.<ext>
  V->>S3: PUT uploadUrl (signed type, length and vendor metadata)
  V->>API: POST /api/ads {..., imageKey}
  API->>S3: HEAD imageKey (vendor metadata = own vendor), GET Range bytes=0-11 (magic bytes)
  API->>PG: INSERT ads + INSERT outbox ad.created, COMMIT
  API-->>V: 201 draft
  V->>API: PATCH /api/ads/<adId> (status active)
  API->>PG: UPDATE ads ... WHERE vendor_id = own + outbox ad.updated, COMMIT
  P->>PG: SELECT ad row
  P->>VS: JSON.GET ad:<uuid> $ (old targeting and version)
  P->>VS: EVALSHA ad_project KEYS ad:<uuid> old and new sets ARGV versions doc bid add/rem
```

### Nightly roll-up

```mermaid
sequenceDiagram
  autonumber
  participant C as CronJob ads-rollup
  participant VS as valkey-state
  participant PG as PostgreSQL
  C->>VS: SET lock:job:ads-rollup <pod> NX PX 600000
  C->>PG: SELECT id FROM ads WHERE status <> 'draft' ORDER BY id
  loop chunks of 500 ads
    C->>VS: MGET ad_impressions:<ad>:<D-1> ad_clicks:... ad_spend:...
    C->>PG: INSERT INTO ad_daily_stats ... ON CONFLICT DO UPDATE SET ... GREATEST(...)
  end
  C->>VS: DELEX lock:job:ads-rollup IFEQ <pod>
```

## 6. Consistency, concurrency and failure modes

| Failure or race | Effect | Handling |
|-----------------|--------|----------|
| `valkey-state` down | No ads | `GET /api/ads` returns `200 {"ads": []}` (ads are optional on every page); impression and click return `503`; the click response still lets the browser follow the link it already has |
| Many concurrent clicks near the budget | Spend could pass the budget | `INCREX ... UBOUND` is atomic: spend stops at the budget, extra clicks are free (verified) |
| Concurrent page loads by one viewer | Frequency cap passed by the number of simultaneous pages | Documented above; the counter stays at 3 and later selections skip the ad |
| Token replay | Inflated counts | `ad_token:<nonce>` allows one impression and one click |
| Valkey restart loses the last second (AOF `everysec`) | A few counter increments lost; a lost `ad_token` lets a token count again within its age limit | Accepted RPO (conventions section 3). The roll-up's `GREATEST` keeps PostgreSQL from moving backwards |
| Roll-up job fails | PG stats missing for D-1 | Re-run within 48 h; alert `ads_rollup_last_success_seconds > 30 h` |
| Two projector replicas update one ad | Lost set updates | `ad_project.lua` expected-version check returns `-1`, the projector retries |
| Ad paused while a token is outstanding | Click on a paused ad | The click is recorded and charged (it was shown while active); no new selections |
| Bid changed after selection | Price mismatch | The price is the bid in the token, the one shown at selection |
| Day boundary between impression and click | Click counted on the new day | Counters are per event day; CTR per day can exceed 1 in rare cases at midnight; totals are correct |

## 7. Security

- **Ownership.** `POST /api/ads` takes the vendor from `users.vendor_id` of the session (`role = 'vendor'`); a body `vendorId` is accepted only from admins. Updates and stats filter by `vendor_id`, and another vendor's ad is reported as `404`, not `403`, so IDs can't be probed.
- **Open redirect.** `targetUrl` must match `^/([^/\\]|$)` (no scheme, no `//`, no `/\`), no whitespace or control characters, at most 512 characters, in the API and in the `ads_target_url_check` constraint of `schema.sql`. The click response returns the stored path; the server never redirects to a request parameter.
- **Forged events.** Impressions and clicks need a token signed with `ADS_TOKEN_SECRET` (`hmac.compare_digest`), bound to the ad, the viewer and the price, with 5 and 30 minute age limits and single use per action. Rotating the secret invalidates outstanding tokens only (at most 30 minutes of clicks lost).
- **Budget burning.** A competitor can only click ads it was served, at most once per token, within rate limits (feature 12 rule `/api/ads`: 60 per minute anonymous, 120 authenticated). Clicks also stop being charged at the budget.
- **Uploads.** The presigned PUT signs `Content-Type`, `Content-Length` and the `x-amz-meta-vendor` metadata and expires in 5 minutes; the server chooses the key (`media/ads/<adUuid>/<uuidv7>.<ext>`). Before accepting a key the API checks with `head_object` that the object exists, belongs to the caller's vendor (signed metadata), and has an allowed type and size, and that its first bytes match the type (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WebP `RIFF....WEBP`). The bucket is private; images reach browsers through the CloudFront `/media/*` behaviour (OAC, `X-Content-Type-Options: nosniff`).
- **Input.** Keywords are normalized to `[a-z0-9]{2,32}`, so a key name never contains user punctuation. Category IDs are parsed with `ids.parse_id` and checked against active categories.
- **Viewer identity.** `viewerId` comes from the session or the `__Host-guest` cookie, never from the request (feature 04, section 7).
- **Privacy.** Frequency keys hold the viewer ID for 24 h only; PostgreSQL stores no per-viewer ad data.

## 8. Observability

- Metrics: `ad_selections_total{context,result="served|empty"}`, `ad_candidates_dropped_total{reason="inactive|capped|budget|schedule"}`, `ad_impressions_total{result="recorded|repeat|invalid_token"}`, `ad_clicks_total{result="charged|free|repeat|no_impression|invalid_token"}`, `ad_spend_amount_total`, `ads_rollup_rows_total`, `ads_rollup_last_success_seconds`.
- Logs: `ads.selected` (sampled 1%, ad IDs only), `ads.click` with `adId`, `charged`; `ads.token_invalid` with the reason, never the token.
- Traces: span `ads.select` with `context`, `candidates`, `served`.

## 9. Test plan (TDD)

1. Unit: `keywords()` normalization and limits; `valid_target_url()` accepts `/shop?sale=summer`, `/`, rejects `//evil.example`, `/\evil`, `https://evil.example`, `/a b`.
2. Unit: `sign_ad_token` / `verify_ad_token`: valid, expired, other ad, other viewer, tampered MAC, malformed.
3. Unit: ranking: relevance first, then bid, then ad ID.
4. Integration (PG): the `schema.sql` `target_url` check rejects `//evil.example` and `/\evil.example` (`check_violation`).
5. Integration: `test_projector_writes_ad_and_targeting_sets`; `test_retargeting_removes_old_sets`; `test_pause_removes_from_all_sets`; `test_stale_event_is_ignored`; `test_concurrent_projection_retries` (`-1` path).
6. Integration: `test_category_context_selects_category_ads` (leaf and parent), `test_product_context_uses_product_category`, `test_search_context_selects_keyword_ads`, `test_home_context_uses_top_affinity_categories`, guest home returns `[]`.
7. Integration: `test_more_relevant_ad_wins_then_higher_bid`.
8. Integration: `test_selection_writes_nothing` (no counter keys after `GET /api/ads`).
9. Integration: `test_impression_and_click_counters`; `test_repeat_token_is_not_counted`; `test_click_without_impression_is_409`.
10. Integration: `test_viewer_sees_an_ad_at_most_3_times_a_day`: after 3 recorded impressions the ad is no longer selected for that viewer; another viewer still gets it.
11. Integration: `test_ad_stops_serving_when_budget_exhausted`.
12. Concurrency: `test_spend_never_exceeds_budget_under_concurrency`: 50 threads click 50 tokens with price 5 and budget 120; spend is 120, 24 clicks charged.
13. Integration: `test_ads_outside_schedule_are_not_served`.
14. Integration: `test_vendor_creates_ad_for_own_vendor_only`: body `vendorId` ignored for vendors; `403` for customers; an image uploaded for another vendor gives `400 image_not_found`.
15. Integration (RustFS): `test_presigned_upload_rejects_other_length_type_or_vendor`; `test_create_rejects_wrong_magic_bytes` (`400 image_mismatch`); `test_create_with_used_image_key_is_409`; the read model `imageUrl` is `ASSETS_BASE_URL + "/" + image_key`.
16. Integration: `test_rollup_is_idempotent_and_never_lowers` (run twice, second with lower Valkey values).
17. Integration: `test_stats_merge_pg_and_today`, `test_ctr_is_clicks_over_impressions` (`null` for 0 impressions), another vendor's ad gives `404`.
18. Contract: every endpoint in section 4, including error bodies.

## 10. Issue breakdown

- [`docs/issues/05-ads/01-ad-creation-and-upload.md`](../../issues/05-ads/01-ad-creation-and-upload.md)
- [`docs/issues/05-ads/02-ad-projection-and-targeting-sets.md`](../../issues/05-ads/02-ad-projection-and-targeting-sets.md)
- [`docs/issues/05-ads/03-ad-selection.md`](../../issues/05-ads/03-ad-selection.md)
- [`docs/issues/05-ads/04-impressions-clicks-budget.md`](../../issues/05-ads/04-impressions-clicks-budget.md)
- [`docs/issues/05-ads/05-rollup-and-stats.md`](../../issues/05-ads/05-rollup-and-stats.md)

## 11. Open questions

- Is cost per click the billing model you want? Cost per impression would need fractional rupees (a `_milli` counter) or a price per 1,000 impressions charged in batches.
