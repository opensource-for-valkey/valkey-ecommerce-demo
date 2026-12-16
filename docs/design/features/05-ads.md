# 05. Ads

> HACKATHON.md: Challenge 5 (Ads). Depends on: 00-platform, 01-auth (sessions, roles), 02-catalog (category and product read models), 12-rate-limiting, 13-recommendations (`user_affinity:<userId>` for the home page context, optional), 17-global-commerce (money and FX, viewer context, consent, `search/fold.py` of feature 06).

## 1. Goal and scope

Vendors buy sponsored placements for their own products and pages. The storefront asks for ads that fit the page (a category, a search, a product, the home page), shows them, and reports impressions and clicks. Vendors pay per click, never above their daily budget, and see impressions, clicks, spend and click-through rate per day.

In scope:

- Ad creation by vendors, for their own vendor only, with an image uploaded to S3 through a presigned URL; status changes (activate, pause, archive).
- Read model `ad:<uuid>` and targeting sets `ads:category:<categoryId>`, `ads:keyword:<word>` (score = bid), written by the projector.
- Selection: relevance first, then bid, skipping ads over the frequency cap or out of budget.
- A two-step serve flow: selection returns a signed, short-lived token; the impression and the click endpoints accept only that token.
- Counters in Valkey (`ad_impressions`, `ad_clicks`, `ad_spend`, `ad_freq`), rolled up nightly into PostgreSQL `ad_daily_stats`.
- `GET /api/ads/:adId/stats` with CTR; money as `{amount, currency}`.
- Advertisers pay in their own currency (`ads.currency`): bid, budget and spend are minor units of that currency. Ranking across currencies uses a common unit (section 3, "Selection").
- Contextual serving without consent, per-viewer frequency cap only with `personalization` consent (ADR 0016 section 8).

Out of scope: user segments beyond category affinity (HACKATHON lists "user segments" as a targeting rule; v1 uses the viewer's top categories from feature 13 on the home page, only with consent), targeting by country and per-language creatives (proposals in section 11, they need schema changes), invoicing, converting spend between currencies, ad review or moderation workflow, fraud detection beyond the token and rate limits.

### Decisions

| Question | Decision | Why |
|----------|----------|-----|
| Charge per impression or per click? | **Per click (CPC).** The price is the ad's bid at selection time, carried in the token | Amounts are integers in the minor unit of the ad's currency (conventions section 5). A per-impression price is a fraction of a minor unit (CPM), which an integer `INCREX BYINT` counter can't hold. HACKATHON's own example bids 500 against a 50,000 budget, which is 100 charges a day: click volume, not impression volume |
| When is the frequency counter incremented? | When the browser reports the impression, not at selection | An ad that is selected but never rendered (closed tab, slot below the fold) must not count against the viewer's cap |
| Frequency cap scope | **3 impressions per viewer per ad per UTC day, only when the viewer granted `personalization`.** Without consent there is no per-viewer counter and no cap. HACKATHON says "per session" in the acceptance criteria and "per day" in the commands | A day is well defined for signed-in users and guests alike; sessions end at logout and would reset the cap. The key is `ad_freq:<viewerId>:<adId>:<YYYYMMDD>` (registry). A counter keyed by viewer is tracking data (ADR 0016 section 8). Without it an unconsented viewer can see the same ad more than 3 times a day; the daily budget still bounds what the advertiser pays |
| Currency | **The advertiser's.** `ads.currency` is set at creation and never changes. `bid_amount`, `daily_budget_amount`, `ad_spend:*` and `ad_daily_stats.spend_amount` are minor units of it | The advertiser sets and pays in one currency; the budget check compares numbers of one unit, so no conversion enters the money path. Only ranking converts, and only for comparison |
| Ranking across currencies | Compare bids in **micro-EUR** (`bid / per_pivot[currency] * 10^6`, `fx:rates` pivot EUR, major units) | A 500 JPY bid and a 5 USD bid must compare as money, not as numbers. Micro units keep a 1 JPY bid above zero. Conversion is for ordering only: nothing is charged in micro-EUR |
| Contextual vs personal | Every context except `home` uses only the page (category, product, search text). `home` uses affinity categories only with consent; otherwise the categories of globally trending products | Ads must work without tracking |
| Budget | Selection skips an ad when `spend + bid > dailyBudget`. The click charges with `INCREX ... UBOUND <dailyBudget>`, so spend never passes the budget | "Ads stop serving when daily budget is exhausted" and no overspend even when many shown ads are clicked late |
| Ranking | Number of matching targeting sets (relevance), then bid in micro-EUR, then ad ID | "Select the most relevant ad with highest bid" |
| Forged impressions and clicks | HMAC-signed token from selection, bound to ad, viewer, price and time; one impression and one click per token | A client can't report impressions or clicks for an ad it was not served |

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Ad storage: creatives with targeting rules (categories, keywords, user segments) | PG `ads` (system of record); read model `ad:<uuid>`; sets `ads:category:<categoryId>`, `ads:keyword:<word>`; segments = viewer's top affinity categories for `context=home` | `test_projector_writes_ad_and_targeting_sets` |
| Ad selection: given page, category or search term, most relevant ad with highest bid | Section 3, "Selection"; section 5 | `test_more_relevant_ad_wins_then_higher_bid` |
| Impression tracking: count impressions and clicks per ad | `ad_impression.lua`, `ad_click.lua`; `ad_impressions:<adId>:<YYYYMMDD>`, `ad_clicks:...` | `test_impression_and_click_counters` |
| Enforce daily budget limits | Selection skip + `INCREX ad_spend ... BYINT <price> UBOUND <dailyBudget>` at click | `test_ad_stops_serving_when_budget_exhausted`, `test_spend_never_exceeds_budget_under_concurrency` |
| Frequency capping per session/day | With `personalization` consent: `INCREX ad_freq:<viewerId>:<adId>:<YYYYMMDD> EX 86400 ENX UBOUND 3` at impression; selection skips at 3. Without consent: no counter, no cap | `test_viewer_sees_an_ad_at_most_3_times_a_day`, `test_no_frequency_counter_without_consent` |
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
| Global advertisers (ADR 0016) | `ads.currency`; bid, budget and spend in its minor units; stats return `{amount, currency}`; ranking in micro-EUR | `test_bid_ranking_compares_currencies`, `test_budget_in_zero_and_three_decimal_currencies`, `test_stats_return_ad_currency` |
| Contextual ads work without tracking (ADR 0016 section 8) | No viewer-keyed key is read or written without consent; `home` falls back to trending categories | `test_selection_without_consent_reads_no_viewer_keys`, `test_home_context_without_consent_uses_trending_categories` |
| Search-term targeting in any script | Keywords are folded (accents, case) and CJK text becomes bigrams with `fold_text` of feature 06 | `test_keywords_are_folded_and_cjk_bigrammed` |

### HACKATHON.md examples this design does not copy

| HACKATHON example | Problem | This design |
|-------------------|---------|-------------|
| `INCREX ad_spend:{adId}:{date} BYINT {bidAmount} ...` listed with the impression counters | Read as a per-impression charge, it bills ads that were never seen or clicked, and a per-impression price can't be expressed in whole minor units | Charge at click, with the price signed into the token |
| Frequency cap via `INCREX ad_freq ... UBOUND 3` at serve time | Counts selections, including ads never rendered; and it keeps a per-viewer counter for everybody, with or without consent | Count at the impression report, and only with `personalization` consent; selection only reads the counter |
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
  currency              char(3) NOT NULL REFERENCES currencies (code),    -- the advertiser's billing currency
  bid_amount            bigint NOT NULL CHECK (bid_amount > 0),           -- minor units of `currency`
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
  spend_amount   bigint NOT NULL DEFAULT 0 CHECK (spend_amount >= 0),   -- minor units of the ad's currency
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

`currency` must be an enabled currency with a fresh `fx:rates` entry (the API checks both; `400 currency_not_supported`), and `bid_amount` and `daily_budget_amount` are in that currency (`400 currency_mismatch` when the request's pairs differ). The currency never changes: `PATCH` only takes `status`, so every `ad_daily_stats` row of an ad is in the ad's currency and the table needs no currency column. Verified on PostgreSQL 18 with `schema.sql` and `reference-data.sql`: the statement above with `'JPY', 500, 50000` inserts and writes the outbox row; a 3-decimal ad (`'KWD', 5000, 100000`, that is 5.000 KWD per click) inserts; currency `XXX` gives `foreign_key_violation`; a bid above the budget gives `check_violation`.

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
| `ad_spend:<adId>:<YYYYMMDD>` | Counter, minor units of the ad's currency | 48 h | click |
| `ad_freq:<viewerId>:<adId>:<YYYYMMDD>` | Counter, at most 3. **Written and read only for viewers with `personalization` consent** | 24 h | impression |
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
 "currency": "INR", "bidAmount": 500, "dailyBudgetAmount": 100000, "status": "active", "startsAtTs": null, "endsAtTs": null, "version": 2}
```

`currency`, `bidAmount` and `dailyBudgetAmount` are minor units of the ad's currency (500 = INR 5.00 per click). `imageUrl` is `ASSETS_BASE_URL + "/" + image_key`. `ASSETS_BASE_URL` is the site origin with no trailing path (`http://localhost:3000` locally, where the dev server proxies `/media` to RustFS). The projector loads the row (verified query below), reads the stored document to learn the old targeting, and calls `platform/scripts/ad_project.lua` with every old and new set key. Lua can't build key names, so all of them must be passed in `KEYS`.

```sql
SELECT id, vendor_id, title, image_key, target_url, target_category_ids, target_keywords, bid_amount,
       daily_budget_amount, status, extract(epoch FROM starts_at)::bigint AS starts_at_ts,
       extract(epoch FROM ends_at)::bigint AS ends_at_ts, version
FROM shop.ads WHERE id = :ad_id;
```

```lua
-- KEYS[1] = ad:<uuid>; KEYS[2 ..] = ads:category:<categoryId> / ads:keyword:<word> sets.
-- ARGV[1] = version the projector read before calling ('0' = no document),
-- ARGV[2] = new row version, ARGV[3] = new JSON document, ARGV[4] = member (ad:<uuid>), ARGV[5] = score (the bid in micro-EUR, see Selection),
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

The projector computes the score with `bid_micro_eur(bid_amount, currency)` from `fx:rates` (below). If the ad's currency has no rate, the projector fails the event (it stays pending and the alert `projector_pending_age_seconds` fires), so an ad never enters a set with a made-up score. `shortcut: scores are converted at projection time; later FX moves change only which 20 candidates of a set are read, because the final order uses fresh rates. Add an ads-rescore job if sets hold more than 20 ads in several currencies.`

An `active` ad gets `add` for its current sets and `rem` for sets it no longer targets; any other status gets `rem` for all. Verified sequence: version 2 applied (`1`), replay of version 2 (`0`), version 3 with a wrong expected version (`-1`), version 3 moving the ad to another category (`1`; old set empty, new set `{ad:...0001: 5}`). On `-1` the projector re-reads and retries, at most 3 times.

#### Selection

Context to targeting sets:

| `context` | `value` | Sets |
|-----------|---------|------|
| `category` | `category:<uuid>` | `ads:category:<value>` and `ads:category:<parentId>` |
| `product` | `product:<uuid>` | the product's category and its parent (`JSON.GET product:<uuid> $.categoryId`) |
| `search` | the query text, at most 200 characters | `ads:keyword:<word>` for the first 5 distinct words, `[a-z0-9]{2,32}` after lower-casing |
| `home` | none | Signed in **and** `personalization` granted: top 2 categories of `user_affinity:<userId>` (feature 13), `ZRANGE user_affinity:<userId> 0 1 REV`. Everyone else: the 2 most frequent categories among the top 10 products of global 24 h trending (`zunion_top.lua` on the global buckets, then `JSON.MGET <productId> ... $.categoryId`); the same for every visitor, so it needs no consent. Verified: a global top 10 with 5 products in category A and 5 in B returned `[A, B]` |

Keyword normalization (also used when vendors save keywords). `fold_text` is feature 06's `search/fold.py` (NFKD, accents removed, lower case, every run of CJK characters turned into overlapping bigrams, ADR 0016 section 7). A word is then 2 to 32 Unicode letters or digits, so Chinese, Japanese, Korean, Arabic, Cyrillic and accented text all work and a key name never contains punctuation:

```python
WORD = re.compile(r"[^\W_]{2,32}")


def keywords(text: str, limit: int = 8) -> list[str]:
    """Folded words of 2 to 32 letters or digits, first `limit` distinct ones."""
    return list(dict.fromkeys(WORD.findall(fold_text(text))))[:limit]
# keywords("Office CHAIR, office-chair! x") == ["office", "chair"]
# keywords("Écouteurs sans fil") == ["ecouteurs", "sans", "fil"]
# keywords("无线蓝牙耳机") == ["无线", "线蓝", "蓝牙", "牙耳", "耳机"]
# keywords("이어폰") == ["이어", "어폰"]; keywords("耳") == []   (one CJK character matches nothing)
```

Verified with a stand-in that follows the `fold_text` rules of ADR 0016 section 7 (the real module is feature 06's); the set `ads:keyword:耳机` works as a key name (verified with `ad_project.lua`: score `28544`), the search path folds the query the same way, so a vendor keyword `耳机` matches the search `蓝牙耳机` through the shared bigram `耳机`, and `ecouteurs` matches `Écouteurs`. A search query takes the first 8 distinct words (5 before, raised because a CJK phrase yields one word per character pair); an ad has at most 20.

Steps, in one non-atomic GLIDE batch per step:

1. For each set: `ZRANGE <set> +inf -inf BYSCORE REV LIMIT 0 20 WITHSCORES` (verified reply `{ad:...0001: 49530.0}`; the score is the bid in micro-EUR).
2. Merge: relevance = number of sets the ad appeared in; sort by relevance, then score, then ad ID, descending. Keep the first 10.
3. `JSON.MGET <adId> ... $` (a missing ad returns `nil`); drop ads that are not `active` or outside `[startsAtTs, endsAtTs)`.
4. `MGET ad_spend:<adId>:<today> ...`, and **only when the viewer granted `personalization`** also `ad_freq:<viewerId>:<adId>:<today> ...`. Drop ads with frequency `>= 3` (consented viewers only) or `spend + bid > dailyBudget` (both in the ad's own currency, no conversion).
5. Rank the survivors again with fresh rates: relevance, then `bid_micro_eur(bid, currency)` from the current `fx:rates`, then ad ID. An ad whose currency has no rate is dropped (`ad_candidates_dropped_total{reason="no_rate"}`). Return the first `slots` (1 to 3) ads, each with a token.

Selection writes nothing and, without consent, touches no key that contains a viewer ID.

```python
def bid_micro_eur(amount: int, currency: str, per_pivot: dict[str, Decimal], exp: dict[str, int]) -> int:
    """A bid in millionths of a euro, for comparing bids only. Never used to charge."""
    major = Decimal(amount) / Decimal(10) ** exp[currency]
    return int((major / per_pivot[currency] * 1_000_000).quantize(Decimal(1), rounding=ROUND_HALF_UP))
```

Verified with the 2026-12-02 rates of `reference-data.sql` and `exp` from `currencies` (KWD uses a test rate 0.3328 because the seed has none): INR `500` (5.00) is `49530`, JPY `5` is `28544`, USD `10` (0.10) is `92115`, KWD `50` (0.050) is `150240`, EUR `1` is `10000`. Ranked by raw numbers the order would be INR, KWD, USD, JPY, EUR; ranked in micro-EUR it is KWD, USD, INR, JPY, EUR.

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

`platform/scripts/ad_impression.lua` (verified). The frequency key is optional: the API passes it only when the viewer granted `personalization` (the cookie is read again at this request):

```lua
-- KEYS[1] = ad_token:<nonce>, KEYS[2] = ad_impressions:<adId>:<YYYYMMDD>,
-- KEYS[3] = ad_freq:<viewerId>:<adId>:<YYYYMMDD> (only with personalization consent; absent otherwise)
-- ARGV[1] = token key TTL seconds
-- Returns an array: recorded, viewsToday. recorded = 0 when this token already recorded its impression.
-- viewsToday is 0 when KEYS[3] is absent.
if server.call('HSETNX', KEYS[1], 'imp', '1') == 0 then
  return {0, 0}
end
server.call('EXPIRE', KEYS[1], ARGV[1])
local views = 0
if #KEYS >= 3 then
  views = server.call('INCREX', KEYS[3], 'EX', '86400', 'ENX', 'UBOUND', '3')[1]
end
server.call('INCREX', KEYS[2], 'EX', '172800', 'ENX')
return {1, views}
```

With consent, five tokens for the same viewer and ad replied `[1, 1]`, `[1, 2]`, `[1, 3]`, `[1, 3]`, `[1, 3]`; a repeat of a token replied `[0, 0]`. Without the third key, three tokens replied `[1, 0]`, `[1, 0]`, `[1, 0]`, the impression counter reached `3` and `KEYS ad_freq:*` stayed empty: nothing was stored per viewer. Impressions 4 and 5 with consent can only happen when the viewer loaded several pages at the same moment, before any of them reported its impression (selection had seen fewer than 3). They are counted as impressions (the ad was shown) and `ad_freq` stays at 3, so the next selection skips the ad.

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

The click script is the same for every currency: price and budget are both minor units of the ad's currency. Counter commands as sent (verified with `valkey-cli`):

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

Ads whose three counters are all missing are skipped. `spend_amount` is in the ad's currency, which never changes, so the row needs no currency column; reads join `ads` for it. The job holds `lock:job:ads-rollup` (platform leader lock). It can be re-run safely any time within 48 h of the day's end.

Cluster mode (not v1): `ad_impression.lua` and `ad_click.lua` touch a token key and per-ad keys, which would need a shared hash tag (`ad_token:{<adId>}:<nonce>`, `ad_freq:<viewerId>:{<adId>}:<day>`, `ad_impressions:{<adId>}:<day>`); `ad_project.lua` touches many sets and would split into per-set calls.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/ads` | optional (session or guest cookie) | `?context=category\|product\|search\|home&value=...&slots=1..3` (default 1) | `200 {"ads": [{"id": "ad:...", "title", "imageUrl", "targetUrl", "vendorId", "token": "<token>"}]}`; empty list when nothing fits. No bid, budget or price is returned. The cookie `__Host-consent` decides whether the frequency cap applies and what `home` uses | `400 invalid_context`, `400 invalid_id`, `400 invalid_value`, `429 rate_limit_exceeded` |
| POST | `/api/ads/:adId/impression` | same viewer as the selection | `{"token": "<token>"}` | `200 {"recorded": true}`; `{"recorded": false}` for a repeat | `400 invalid_ad_token` (forged, other ad or viewer, older than 5 min), `429 rate_limit_exceeded` |
| POST | `/api/ads/:adId/click` | same viewer | `{"token": "<token>"}` | `200 {"targetUrl": "/shop?sale=chairs", "recorded": true}`; repeat: `recorded: false` | `400 invalid_ad_token`, `409 impression_required` (no impression recorded for the token), `429 rate_limit_exceeded` |
| POST | `/api/ads/image-uploads` | `vendor` (own vendor); `admin` with `vendorId` | `{"contentType": "image/jpeg\|image/png\|image/webp", "contentLength": 1..1000000}` | `201 {"adId": "ad:<uuidv7>", "imageKey": "media/ads/<adUuid>/<uuidv7>.webp", "uploadUrl": "...", "headers": {"Content-Type": ..., "x-amz-meta-vendor": "<vendorUuid>"}, "expiresIn": 300}` | `400 invalid_image`, `403 forbidden` |
| POST | `/api/ads` | `vendor` (own vendor); `admin` with `vendorId` | `{"title": 1..80 chars, "imageKey", "targetUrl", "targetCategories": [<=10 category IDs], "targetKeywords": [<=20 words], "bid": {"amount": 1..100000000, "currency": "EUR"}, "dailyBudget": {"amount": bid..10000000000, "currency": "EUR"}, "startsAt"?, "endsAt"?}` (amounts are minor units; both pairs must have the same enabled currency) | `201` ad document, `status: "draft"`, with `bid` and `dailyBudget` as `{amount, currency}` pairs | `400 validation_error` (details per field), `400 currency_not_supported`, `400 currency_mismatch`, `400 invalid_target_url`, `400 image_not_found` (missing, or uploaded for another vendor), `400 image_mismatch` (size, type or magic bytes differ), `409 image_already_used`, `403 forbidden` |
| PATCH | `/api/ads/:adId` | owner vendor or admin | `{"status": "active\|paused\|archived"}` | `200` ad document | `404 ad_not_found` (also for another vendor's ad), `409 invalid_transition` |
| GET | `/api/ads/:adId/stats` | owner vendor or admin | `?from=YYYY-MM-DD&to=YYYY-MM-DD` (at most 90 days, default last 7) | `200 {"adId", "currency": "JPY", "days": [{"day": "2026-11-29", "impressions": 120, "clicks": 7, "spend": {"amount": 3500, "currency": "JPY"}, "ctr": 0.0583}], "totals": {"impressions", "clicks", "spend": {"amount", "currency"}, "ctr"}}` | `404 ad_not_found`, `400 invalid_range` |

`PATCH /api/ads/:adId` is not in HACKATHON.md. It is the minimum needed to turn a draft on and to stop an ad; only `status` can change in v1.

Stats read PostgreSQL for closed days (verified):

```sql
SELECT s.day, s.impressions, s.clicks, s.spend_amount, a.currency,
       CASE WHEN s.impressions > 0 THEN round(s.clicks::numeric / s.impressions, 4) END AS ctr
FROM shop.ad_daily_stats s
JOIN shop.ads a ON a.id = s.ad_id
WHERE s.ad_id = :ad_id AND s.day BETWEEN :from AND :to
ORDER BY s.day;
```

Verified: a JPY ad with `spend_amount` 3500 and 120 impressions returned `currency JPY` and `ctr 0.0583`; a day with 0 impressions returned a null `ctr`. Totals add days of one currency, so they need no conversion. Today and yesterday also come from `MGET ad_impressions:<adId>:<day> ad_clicks:... ad_spend:...`; when both sources have a day, each field takes the larger value (the same rule as the roll-up). Ownership is checked with `SELECT vendor_id FROM shop.ads WHERE id = :ad_id`.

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
  B->>API: GET /api/ads?context=category&value=category:<uuid> (cookies: guest, consent)
  API->>VS: ZRANGE ads:category:<id> +inf -inf BYSCORE REV LIMIT 0 20 WITHSCORES (leaf and parent)
  API->>VS: JSON.MGET ad:<uuid> ... $
  API->>VS: MGET ad_spend:<ad>:<day> ... (and ad_freq:<viewer>:<ad>:<day> only with personalization consent)
  API->>API: drop inactive, capped, out of budget, rank by relevance then bid in micro-EUR, sign token (ad, viewer, price, nonce, time)
  API-->>B: 200 ads with tokens
  B->>B: slot becomes visible
  B->>API: POST /api/ads/<adId>/impression (token)
  API->>API: verify HMAC, ad, viewer, age under 5 min
  API->>VS: EVALSHA ad_impression KEYS ad_token:<nonce> ad_impressions:... (+ ad_freq:... with consent)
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
  P->>VS: EVALSHA ad_project KEYS ad:<uuid> old and new sets ARGV versions doc score(micro-EUR from fx:rates) add/rem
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
| `fx:rates` missing or stale for an ad's currency | Cannot rank that ad against others; cannot project a new ad | Selection drops the ad (`reason=no_rate`); the projector keeps the event pending; alert on `fx_rates_age_seconds` (feature 17/02). Charging is unaffected (ad currency only) |
| Consent withdrawn between selection and impression | Impression arrives without consent | The cookie is read at the impression: no `ad_freq` write. The impression itself is still counted (billing, not tracking) |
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
- **Input.** Keywords are folded and reduced to Unicode letters and digits (`[^\W_]{2,32}`), so a key name never contains user punctuation, whitespace or control characters. Category IDs are parsed with `ids.parse_id` and checked against active categories.
- **Viewer identity.** `viewerId` comes from the session or the `__Host-guest` cookie, never from the request (feature 04, section 7).
- **Privacy.** Without `personalization` consent no key with a viewer ID is read or written by ads. With consent, frequency keys hold the viewer ID for 24 h only. The impression and click counters, the budget and `ad_token:<nonce>` carry no viewer. The token binds the viewer ID (guest or user) so a token can't be replayed by another browser; it lives in the browser and in no server-side store beyond the random nonce. The cookies `__Host-guest` (cart) and the session are strictly necessary and are not consent-gated. PostgreSQL stores no per-viewer ad data. Country-level context (`ctx.country`) is not used by ads in v1.
- **Money.** Amounts are integers in the ad's currency; the click path compares and charges in that one unit (`INCREX ... BYINT <price> UBOUND <budget>`), so there is no rounding in anything an advertiser pays. Conversion to micro-EUR is for ordering only.

## 8. Observability

- Metrics: `ad_selections_total{context,result="served|empty"}`, `ad_candidates_dropped_total{reason="inactive|capped|budget|schedule|no_rate"}`, `ad_impressions_total{result="recorded|repeat|invalid_token"}`, `ad_clicks_total{result="charged|free|repeat|no_impression|invalid_token"}`, `ad_spend_amount_total{currency}` (per currency; a cross-currency total is feature 08's job, with `fx:rates`), `ad_selections_total{consent="yes|no"}`, `ads_rollup_rows_total`, `ads_rollup_last_success_seconds`.
- Logs: `ads.selected` (sampled 1%, ad IDs only), `ads.click` with `adId`, `charged`; `ads.token_invalid` with the reason, never the token.
- Traces: span `ads.select` with `context`, `candidates`, `served`.

## 9. Test plan (TDD)

1. Unit: `keywords()` normalization and limits, including `test_keywords_are_folded_and_cjk_bigrammed` (`Écouteurs sans fil` gives `ecouteurs sans fil`; `无线蓝牙耳机` gives 5 bigrams; `耳` gives `[]`; `../; DROP` gives `["drop"]`); `valid_target_url()` accepts `/shop?sale=summer`, `/`, rejects `//evil.example`, `/\evil`, `https://evil.example`, `/a b`.
2. Unit: `sign_ad_token` / `verify_ad_token`: valid, expired, other ad, other viewer, tampered MAC, malformed.
3. Unit: ranking: relevance first, then bid, then ad ID. `test_bid_ranking_compares_currencies`: with the rates of `reference-data.sql` a USD `10` bid beats an INR `500` bid and a JPY `5` bid, although `500 > 10 > 5` as numbers; `bid_micro_eur(5, "JPY") > 0`. Hypothesis: `bid_micro_eur` is monotonic in the amount for each currency.
4. Integration (PG): the `schema.sql` `target_url` check rejects `//evil.example` and `/\evil.example` (`check_violation`).
5. Integration: `test_projector_writes_ad_and_targeting_sets`; `test_retargeting_removes_old_sets`; `test_pause_removes_from_all_sets`; `test_stale_event_is_ignored`; `test_concurrent_projection_retries` (`-1` path).
6. Integration: `test_category_context_selects_category_ads` (leaf and parent), `test_product_context_uses_product_category`, `test_search_context_selects_keyword_ads`, `test_home_context_uses_top_affinity_categories`, guest home returns `[]`.
7. Integration: `test_more_relevant_ad_wins_then_higher_bid`.
8. Integration: `test_selection_writes_nothing` (no counter keys after `GET /api/ads`).
9. Integration: `test_impression_and_click_counters`; `test_repeat_token_is_not_counted`; `test_click_without_impression_is_409`.
10. Integration: `test_viewer_sees_an_ad_at_most_3_times_a_day`: with `personalization` consent, after 3 recorded impressions the ad is no longer selected for that viewer; another viewer still gets it.
    `test_no_frequency_counter_without_consent`: without the cookie (or with `personalization` off) 5 impressions are all counted, `KEYS ad_freq:*` is empty and the ad is still selected; `test_selection_without_consent_reads_no_viewer_keys` (a `MONITOR` or command-stats check shows no key containing the viewer ID); `test_home_context_without_consent_uses_trending_categories` (and with consent uses the top affinity categories); the impression script returns `[1, 0]` without its third key.
11. Integration: `test_ad_stops_serving_when_budget_exhausted`. `test_budget_in_zero_and_three_decimal_currencies`: a JPY ad (`bid 5`, `budget 12`) and a KWD ad (`bid 5000`, `budget 12000` = 12.000 KWD) stop at 10 and 10000; `POST /api/ads` with a `bid` and `dailyBudget` in different currencies gives `400 currency_mismatch`, with a disabled currency `400 currency_not_supported`.
12. Concurrency: `test_spend_never_exceeds_budget_under_concurrency`: 50 threads click 50 tokens with price 5 and budget 120; spend is 120, 24 clicks charged.
13. Integration: `test_ads_outside_schedule_are_not_served`.
14. Integration: `test_vendor_creates_ad_for_own_vendor_only`: body `vendorId` ignored for vendors; `403` for customers; an image uploaded for another vendor gives `400 image_not_found`.
15. Integration (RustFS): `test_presigned_upload_rejects_other_length_type_or_vendor`; `test_create_rejects_wrong_magic_bytes` (`400 image_mismatch`); `test_create_with_used_image_key_is_409`; the read model `imageUrl` is `ASSETS_BASE_URL + "/" + image_key`.
16. Integration: `test_rollup_is_idempotent_and_never_lowers` (run twice, second with lower Valkey values).
17. Integration: `test_stats_merge_pg_and_today`, `test_ctr_is_clicks_over_impressions` (`null` for 0 impressions), `test_stats_return_ad_currency` (`spend` is `{amount, currency}` of the ad, totals included), another vendor's ad gives `404`.
18. Contract: every endpoint in section 4, including error bodies.

## 10. Issue breakdown

- [`docs/issues/05-ads/01-ad-creation-and-upload.md`](../../issues/05-ads/01-ad-creation-and-upload.md)
- [`docs/issues/05-ads/02-ad-projection-and-targeting-sets.md`](../../issues/05-ads/02-ad-projection-and-targeting-sets.md)
- [`docs/issues/05-ads/03-ad-selection.md`](../../issues/05-ads/03-ad-selection.md)
- [`docs/issues/05-ads/04-impressions-clicks-budget.md`](../../issues/05-ads/04-impressions-clicks-budget.md)
- [`docs/issues/05-ads/05-rollup-and-stats.md`](../../issues/05-ads/05-rollup-and-stats.md)

## 11. Open questions

- Is cost per click the billing model you want? Cost per impression would need fractions of a minor unit (a `_milli` counter) or a price per 1,000 impressions charged in batches.
- Should an advertiser be able to change the ad's currency? v1 says no (spend history stays in one unit). A new ad in another currency is the way.

### Proposals that need a schema change (not in v1)

Both are optional and not part of the issue drafts. They need an edit of `schema.sql` that this document does not make (the exact text is in the hand-off notes of the global-commerce pass).

**Target countries.** `ads.target_countries char(2)[] NOT NULL DEFAULT '{}'` with an empty array meaning "all countries":

```sql
  target_countries      char(2)[] NOT NULL DEFAULT '{}'
                        CHECK (cardinality(target_countries) <= 50 AND array_to_string(target_countries, '') ~ '^([A-Z]{2})*$'),
```

Verified on PostgreSQL 18 (as an `ALTER` on a copy of the schema): `{DE,FR}` is accepted; `{de}` gives `check_violation`; `{DEU}` gives `value too long for type character(2)`; `WHERE target_countries = '{}' OR 'DE' = ANY(target_countries)` selects the ads for a German viewer. An array can't carry a foreign key, so the API validates each code against enabled `countries`. The projector adds `targetCountries` to the read model. Selection step 3 then drops an ad with a non-empty list when `ctx.country` (feature 17/03) is not in it or is unknown. The country comes from the CloudFront header or the user's profile, never from the request body, and country-level data needs no consent. No new Valkey key.

**Per-locale creative title.** A table `ad_translations (ad_id, locale, title)`:

```sql
CREATE TABLE ad_translations (
  ad_id   uuid NOT NULL REFERENCES ads (id) ON DELETE CASCADE,
  locale  text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  title   text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  PRIMARY KEY (ad_id, locale)
);
```

Verified: creates and accepts `('de', 'Stühle im Angebot')`. The projector would write `titleI18n: {"de": "..."}` into `ad:<uuid>`, and selection returns the title by the same lookup as products (exact locale, then language, then `ads.title`). The image would still be one file per ad, so text inside the image is not translated.
