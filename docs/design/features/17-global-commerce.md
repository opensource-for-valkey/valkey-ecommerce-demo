# 17. Global commerce

> HACKATHON.md: no single challenge. This feature implements [ADR 0016](../adr/0016-global-commerce.md) and is used by every other feature. Depends on: 00-platform (settings, Valkey and PostgreSQL clients, job queue, CronJobs), 01-auth (sessions, CSRF). Used by: 01-auth, 02-catalog, 03-cart-coupons, 04-trending, 05-ads, 06-full-text-search, 07-vector-search, 08-analytics, 10-checkout, 11-delivery, 13-recommendations, 14-agentic-search.

## 1. Goal and scope

The shop works for a shopper in any enabled country: prices in the shopper's currency, tax and shipping by destination, text in the shopper's language, addresses and phone numbers in local formats, privacy choices respected, and personal data exportable and deletable. This feature owns the shared building blocks. The feature documents that use them own the flows.

| Block | Module (under `backend/src/shop/`) | Issue |
|-------|-----------------------------------|-------|
| Reference data (currencies, countries, tax, shipping) in Valkey, `GET /api/config`, `ref-sync` | `platform/reference.py`, `cron/ref_sync.py` | 17/01 |
| Money, conversion, discounts, tax arithmetic, `price_for_viewer`, `bid_micro_eur`, FX provider, `fx-sync` | `money.py`, `platform/fx.py`, `cron/fx_sync.py` | 17/02 |
| Viewer context and `GET/PUT /api/users/me/preferences` | `platform/viewer.py` | 17/03 |
| `TaxProvider`, table provider, shipping fee | `platform/tax.py` | 17/04 |
| `PaymentProvider`, mock provider, webhook signature check | `features/checkout/payments.py` (flow: [10-checkout](10-checkout.md)) | 17/05 |
| Embedding model switch and calibration harness | `backend/scripts/calibrate_embeddings.py`, `backend/tests/calibration/` | 17/06 |
| Consent cookie, `POST /api/consent`, `consent.allows` | `platform/consent.py` | 17/07 |
| Export, account deletion, `pii-purge` | `features/privacy/` | 17/08 |
| Storefront changes | `frontend/src/` | 17/09 |
| Postal code and phone validation | `platform/address_validation.py` | 17/10 |
| IP truncation, 30-day log retention | `platform/logprivacy.py`, OpenSearch policy | 17/11 |

Out of scope, and honest about it (section 11 repeats them as open items):

- **US sales tax** (state, county, city and product rules): needs a tax provider. `US` is seeded disabled.
- **Cross-border and carrier shipping**: only same-country last-mile delivery exists (ADR 0016 section 5).
- **Vendor-priced currencies**: every product has the base currency `CATALOG_CURRENCY`; `product_prices` only overrides.
- **EU One-Stop-Shop VAT, reverse charge, digital-goods rules.**
- **Erasure from backups**: a restored backup brings deleted people back until the deletion is replayed (section 6).
- **Real payment providers.** Only the `mock` adapter ships.

```mermaid
flowchart LR
  ECB[ECB feed] -->|fx-sync daily| PGF[(fx_rates)]
  PGF --> VF[(fx:rates)]
  PGR[(currencies countries tax_rates shipping_rates)] -->|ref-sync 5 min| VR[(ref:*)]
  VF --> REF[Reference cache 60 s]
  VR --> REF
  REF --> CFG[GET /api/config]
  REF --> VWR[viewer context]
  REF --> TAX[TaxProvider and shipping fee]
  REF --> ADDR[address validation]
  VWR --> PRICE[price_for_viewer]
  VF --> PRICE
  CK[__Host-consent cookie] --> CON[consent.allows]
  CON --> FEAT[features 04 05 08 13]
  USER[DELETE /api/users/me] --> OUTBOX[outbox user.deleted] --> PRIV[privacy consumer: Valkey and FalkorDB cleanup]
```

## 2. Requirements traceability

Every decision of ADR 0016, the section of this document that designs it, and the test that proves it. Tests named `test_*` were written and run for this design (section 9). Where another feature owns the test, the feature is named.

| ADR 0016 decision | Designed in | Test |
|-------------------|-------------|------|
| 1. Amounts are integer minor units plus currency; exponent from `currencies` (JPY 0, KWD 3) | 5.1 | `test_inr_899_to_jpy_and_usd`, `test_kwd_has_three_decimals`, `test_money_rejects_negative_float_bool` |
| 1. Conversion is lossy and one way | 5.1 | `test_round_trip_is_lossy`, `test_half_up_not_bankers` |
| 1. API pair `{"amount", "currency"}`, integers below 2^53 | 5.1, 5.3 | `test_price_for_viewer_converts_and_honours_overrides`, `test_config_contract` |
| 2. Viewer context precedence (currency, country, locale, timezone) | 5.4 | `test_explicit_currency_wins_and_invalid_is_skipped`, `test_user_country_beats_viewer_country_and_sets_locale_currency`, `test_accept_language_matching` |
| 2. `CloudFront-Viewer-Country` trusted only with `X-Origin-Verify` | 5.4, 7 | `test_cloudfront_country_is_ignored_without_origin_verify` |
| 2. `Content-Language`, `Vary` headers; cache keys include currency, locale, country | 5.4 | `test_anonymous_without_signals_gets_defaults` (headers); key format is tested in the features that cache |
| 3. Explicit price override, else converted base price | 5.1 | `test_price_for_viewer_converts_and_honours_overrides` |
| 3. FX rates: EUR pivot, daily `fx-sync`, ECB adapter, atomic write | 5.2 | `test_parse_real_feed`, `test_sync_writes_pg_and_valkey_and_keeps_aed_without_rate` |
| 3. Currency without a fresh rate is not offered, alert | 5.2 | `test_staleness_rule`, `test_fetch_rejects_old_feed` |
| 3. Search price filter bounds converted to catalog currency | owned by [06-full-text-search](06-full-text-search.md); uses `money.convert` | feature 06 |
| 4. Destination tax, inclusive or added, rounding formulas | 5.5 | `test_tax_examples`, `test_inclusive_tax_is_close_to_exact`, `test_tax_never_exceeds_base` |
| 4. Order `CHECK` on total with tax | 5.5 | `test_orders_pass_the_schema_check`, `test_check_rejects_exclusive_order_that_forgot_the_tax` |
| 4. No tax row or disabled country: `422 country_not_supported`; US seeded disabled | 5.5 | `test_region_fallback_and_unsupported` |
| 4. `TaxProvider` interface | 5.5 | `test_orders_pass_the_schema_check` (uses `TableTaxProvider` through the interface) |
| 5. Shipping fee and free-from per country, converted | 5.5 | `test_shipping_fee_boundaries_and_conversion` |
| 5. Last-mile only in zones, warehouses in the same country | owned by [11-delivery](11-delivery.md) | feature 11 |
| 6. Address fields, postal regex, E.164 phone | 5.10 | `test_valid`, `test_invalid` (`test_address_validation.py`) |
| 7. Multilingual embedding model, thresholds re-measured | 5.6 | `calibrate.py` run, table in 5.6 |
| 7. Folded text and CJK bigrams, one index per language | owned by [06-full-text-search](06-full-text-search.md) (`search/fold.py`) | feature 06 |
| 8. Consent purposes, cookie, `consent_events` | 5.7 | `test_cookie_round_trip_and_garbage`, `test_post_sets_cookie_and_records_events`, `test_default_is_no_consent_and_unknown_purpose_raises` |
| 8. Behaviour without consent | 5.7 (table) | features 04, 05, 08, 13 (tests named in the table) |
| 8. Export and deletion | 5.8 | `test_export_contains_the_users_data_and_no_password_hash`, `test_export_job_uploads_and_presigned_url_downloads`, `test_account_deletion_anonymises_and_keeps_orders`, `test_valkey_and_graph_cleanup` |
| 8. Orders kept, personal fields removed after `ORDER_RETENTION_YEARS` | 5.8 | `test_pii_purge_nulls_personal_fields_of_old_orders_only` |
| 8. IPs truncated, 30-day log retention | 5.11 | `test_truncate_ip`, `test_ipv4_property`, `test_ipv6_property`, ISM policy run in 5.11 |
| 8. Data residency in one region | 7 and 11 (documentation only, no code) | none |
| 9. `PaymentProvider`, SCA, webhook, hosted fields | 5.9 | `test_tokens_choose_outcome_and_3ds_flow`, `test_webhook_signature_rules`, `test_webhook_route_uses_raw_body_and_returns_401_on_bad_signature` |
| 10. Reporting currency amount at confirm | 5.1 (`convert`); the confirm transaction is in [10-checkout](10-checkout.md) | `test_conversion_is_monotonic`; feature 10 |
| 11. UTC everywhere | 5.2 (`as_of` is UTC midnight of the ECB date) | `test_parse_real_feed` |

## 3. Data model

### PostgreSQL

No new tables. This feature reads and writes tables that are already in [`schema.sql`](../schema.sql) and [`reference-data.sql`](../reference-data.sql):

| Table | Used for |
|-------|----------|
| `currencies` (`code`, `exponent`, `name`, `enabled`) | exponents, enabled set |
| `fx_rates` (`currency`, `per_pivot numeric(24,10)`, `as_of`, `source`, `updated_at`) | latest rate per currency; `updated_at` is the time of the last sync |
| `countries` (`default_currency`, `default_locale`, `enabled`, `postal_code_regex`) | viewer defaults, address checks |
| `tax_rates` (`country`, `region`, `name`, `rate_bps`, `inclusive`), `UNIQUE (country, region)` | tax |
| `shipping_rates` (`country`, `currency`, `fee_amount`, `free_from_amount`) | shipping fee |
| `product_prices` (`product_id`, `currency`, `amount`, `compare_at_amount`) | price overrides |
| `users` (`country`, `currency`, `locale`, `timezone`, `status`, `deleted_at`) | preferences, deletion |
| `addresses`, `notifications`, `user_preferences`, `agent_feedback` | export, deletion |
| `consent_events` (`subject`, `purpose`, `granted`, `policy_version`, `country`) | append-only consent proof |
| `orders`, `order_items`, `payments`, `deliveries`, `delivery_events`, `delivery_locations` | export, `pii-purge` |
| `outbox` | event `user.deleted` |

Verified on PostgreSQL 18.7 with both SQL files loaded: the `orders` `CHECK` accepts inclusive and exclusive taxes (section 5.5), `users` accepts the anonymised row (`CHECK` on `password_hash LIKE '$2b$%'`, `status = 'deleted'` with `deleted_at`), and the `lower(email)` unique index lets the same address register again after deletion.

### Valkey

Keys from [conventions](../conventions.md) section 6, with the commands the code sends (Valkey 9.2.0, GLIDE 2.6.0). Registry changes this feature needs are listed in section 11.

| Key | Written by | Commands and replies |
|-----|------------|----------------------|
| `fx:rates` (hash: `EUR`, `INR`, ..., `__asof`, `__synced`) | `fx-sync` | one atomic batch: `DEL fx:rates:new` (`0`), `HSET fx:rates:new EUR 1 INR 100.949 JPY 175.17 __asof 2026-12-02T00:00:00Z __synced 2026-12-02T16:05:00Z` (`5`), `RENAME fx:rates:new fx:rates` (`OK`). Readers never see a half-written hash: `RENAME` replaces the key in one step |
| `ref:currencies`, `ref:countries`, `ref:tax`, `ref:shipping` (JSON strings) | `ref-sync` | one atomic batch of four `SET key <json>` (`OK`); readers `MGET ref:currencies ref:countries ref:tax ref:shipping` (a missing key is nil: the reader treats it as `{}`) |
| `jobs:delayed` | consent withdrawal | `ZADD jobs:delayed <runAtMs> '{"queue":"recs","type":"forget_viewer","payload":{"viewerId":"guest:abc"},"attempt":1}'` (`1`) |
| `notifications:<userId>` | export job | `XADD notifications:<userId> MAXLEN ~ 200 * kind export.ready payload <json>`, then `EXPIRE ... 7776000` (`1`), `PUBLISH notify:<userId> export.ready` |
| `session:<hash>`, `user_sessions:<id>`, `user:<id>`, `cart:user:<id>`, `user_history:<id>`, `user_affinity:<id>`, `user_purchased:<id>`, `notifications:<id>`, `notifications_read:<id>`, `lock:checkout:<id>`, `login_attempts:<emailHash>`, `idem:<id>:*`, `ad_freq:user:<id>:*`, `recs_seen:user:<id>:*`, `recs:feed:user:<id>` (cache) | deletion consumer | `DEL`, and `SCAN <cursor> MATCH <pattern> COUNT 500` for the three patterns (section 5.8) |

`fx:rates` holds numbers as strings with no exponent notation (`format(Decimal.normalize(), "f")`), so `Decimal(v)` reads them back exactly.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/config` | none | none | `200` config (below). `ETag`, `Cache-Control: public, max-age=60`. `304` with `If-None-Match` | none |
| GET | `/api/users/me/preferences` | session | none | `200 {"country", "currency", "locale", "timezone", "effective": {"country", "currency", "locale"}}`; stored values may be `null` | `401 unauthorized` |
| PUT | `/api/users/me/preferences` | session, CSRF | any of `country`, `currency`, `locale`, `timezone`. An absent key is unchanged, `null` clears (not for `locale`) | `200` as GET | `400 validation_error` (empty body, unknown key), `401`, `403 csrf_failed`, `422 country_not_supported`, `422 currency_not_offered`, `422 invalid_locale`, `422 invalid_timezone` |
| POST | `/api/consent` | none, or session + CSRF when signed in | `{"analytics": bool, "personalization": bool, "marketing": bool, "policyVersion": "2026-12-01"}`; all four keys required | `200 {... choices, "policyVersion", "recorded": n}` and `Set-Cookie: __Host-consent=...` | `400 validation_error`, `409 policy_version_mismatch` (`details.current`) |
| POST | `/api/users/me/export` | session, CSRF | none | `202 {"status": "queued"}`. The file arrives by notification (`export.ready`) | `401`, `429 export_in_progress` |
| DELETE | `/api/users/me` | session, CSRF | `{"password": "..."}` | `204`; the session cookie is cleared | `400 validation_error`, `401 invalid_credentials` (wrong password), `403 csrf_failed`, `409 account_not_deletable` (vendor, admin, already deleted) |
| GET | `/api/checkout/payment-methods` | session | `?country=&currency=` | owned by [10-checkout](10-checkout.md); built on `PaymentProvider.methods` (5.9) | |
| POST | `/api/payments/webhook/<provider>` | provider signature | provider event | owned by [10-checkout](10-checkout.md); signature check in 5.9 | `401 invalid_signature`, `404 unknown_provider` |

**`GET /api/config`** is the same for every visitor, so a CDN may cache it. Shape, from the test run against the demo data (five currencies have a rate on 2026-12-02):

```json
{
  "catalogCurrency": "INR",
  "defaultCurrency": "USD",
  "defaultLocale": "en",
  "locales": ["en", "en-IN", "en-GB", "de", "fr", "ja"],
  "currencies": [
    {"code": "EUR", "exponent": 2, "name": "Euro"},
    {"code": "GBP", "exponent": 2, "name": "Pound sterling"},
    {"code": "INR", "exponent": 2, "name": "Indian rupee"},
    {"code": "JPY", "exponent": 0, "name": "Japanese yen"},
    {"code": "USD", "exponent": 2, "name": "US dollar"}
  ],
  "countries": [
    {"code": "DE", "name": "Germany", "defaultCurrency": "EUR", "defaultLocale": "de", "postalCodeRegex": "^[0-9]{5}$"},
    {"code": "IN", "name": "India", "defaultCurrency": "INR", "defaultLocale": "en-IN", "postalCodeRegex": "^[1-9][0-9]{5}$"}
  ],
  "fxAsOf": "2026-12-02T00:00:00Z",
  "consentPolicyVersion": "2026-12-01"
}
```

(`countries` is shortened here; the test returned DE, FR, GB, IN and JP, and not US, which is disabled.) `currencies` lists only **offered** currencies: enabled, and either the catalog currency or holding a fresh rate (5.2). The exponent is in the list so the client never guesses it. The client formats country and currency names with `Intl.DisplayNames`. `postalCodeRegex` lets the browser warn early; the server check is the one that counts.

Error bodies follow the HACKATHON format `{"error", "message", "details"}`. Field errors from address validation use `details.fields`, for example `{"postalCode": "invalid_postal_code"}`.

## 5. Design

### 5.1 Money (`money.py`, issue 17/02)

Pure functions, no I/O, no Flask. A `Decimal` is used only inside `convert`; every function takes and returns `int`. Formatting is the client's job.

```python
PIVOT = "EUR"

class UnknownCurrency(ValueError):
    """The currency has no exponent or no fresh rate."""

@dataclass(frozen=True)
class Money:
    amount: int
    currency: str

    def __post_init__(self) -> None:
        if isinstance(self.amount, bool) or not isinstance(self.amount, int) or self.amount < 0:
            raise ValueError("amount must be a non-negative int in minor units")

    def to_json(self) -> dict[str, object]:
        return {"amount": self.amount, "currency": self.currency}

def exponent(currency: str, exponents: Mapping[str, int]) -> int:
    try:
        return exponents[currency]
    except KeyError:
        raise UnknownCurrency(currency) from None

def convert(amount: int, frm: str, to: str,
            per_pivot: Mapping[str, Decimal], exponents: Mapping[str, int]) -> int:
    """Convert minor units of `frm` into minor units of `to`, through the EUR pivot.

    Half up to the target minor unit. Lossy: never convert a result back.
    """
    if frm == to:
        return amount
    try:
        rate_from, rate_to = per_pivot[frm], per_pivot[to]
    except KeyError as e:
        raise UnknownCurrency(e.args[0]) from None
    major = Decimal(amount) / Decimal(10) ** exponent(frm, exponents)
    out = major / rate_from * rate_to * Decimal(10) ** exponent(to, exponents)
    return int(out.quantize(Decimal(1), rounding=ROUND_HALF_UP))

def percent_discount(subtotal: int, percent: int, max_discount: int | None = None) -> int:
    """Percentage coupons round down to a minor unit and never exceed the cap or the subtotal."""
    d = subtotal * percent // 100
    if max_discount is not None:
        d = min(d, max_discount)
    return min(d, subtotal)

def tax_inclusive(base: int, bps: int) -> int:
    """The tax portion already inside `base` (subtotal - discount + shipping)."""
    return (base * bps + (10000 + bps) // 2) // (10000 + bps)

def tax_exclusive(base: int, bps: int) -> int:
    """The tax added on top of `base`."""
    return (base * bps + 5000) // 10000

def order_total(subtotal: int, discount: int, shipping: int, tax: int, inclusive: bool) -> int:
    """Same formula as the CHECK in schema.sql `orders`."""
    return subtotal - discount + shipping + (0 if inclusive else tax)
```

Product prices for a viewer, and the ranking helper for ads:

```python
def price_for_viewer(price: Mapping[str, object], currency: str,
                     per_pivot: Mapping[str, Decimal], exponents: Mapping[str, int]) -> dict[str, object]:
    """Price of one product in the viewer's currency (`ctx.currency`).

    `price` is the product read model's price: {"amount", "currency", "compareAt"?, "overrides"?} where
    `overrides` maps a currency to {"amount", "compareAt"?} (rows of product_prices). An override wins;
    otherwise the base price (and compareAt) is converted. compareAt is None when absent.
    """
    base_cur, amount = price["currency"], price["amount"]
    compare = price.get("compareAt")
    ov = (price.get("overrides") or {}).get(currency)
    if ov is not None:
        return {"amount": ov["amount"], "currency": currency, "compareAt": ov.get("compareAt")}
    conv = lambda a: convert(a, base_cur, currency, per_pivot, exponents)
    return {"amount": conv(amount), "currency": currency, "compareAt": None if compare is None else conv(compare)}

def bid_micro_eur(amount: int, currency: str, per_pivot: Mapping[str, Decimal],
                  exponents: Mapping[str, int]) -> int:
    """Amount in millionths of a euro, for ranking ads bid in different currencies. Ranking only: never billed."""
    major = Decimal(amount) / Decimal(10) ** exponent(currency, exponents)
    try:
        rate = per_pivot[currency]
    except KeyError:
        raise UnknownCurrency(currency) from None
    return int((major / rate * 1_000_000).quantize(Decimal(1), rounding=ROUND_HALF_UP))
```

- Services call feature 02's `viewer_price` (`features/catalog/pricing.py`), which wraps this function and adds the fallback for a currency without a rate (it returns the base price with `priceSource: "base"`). `price_for_viewer` is the pure conversion core and assumes the rate exists: the viewer context only offers currencies whose rate was synced within `FX_MAX_AGE_HOURS`, so a missing rate is a bug there, not a fallback case.
- `price_for_viewer(price, ctx.currency, rates, exponents)` takes the price from the product read model (`overrides` are the `product_prices` rows, project them into the JSON document in feature 02). An override wins; otherwise the base price and `compareAt` are converted separately. A conversion error (`UnknownCurrency`) means the currency is not offered: the caller returns `422 currency_unavailable`.
- `bid_micro_eur` is for **ranking** ads whose bids are in different currencies (feature 05). Billing stays in the ad's currency.
- Converting `INR 899.00` gives `JPY 1,560` and `USD 9.67` with the 2026-12-02 rates; `INR 899.00 → EUR → INR` gives `INR 899.46`, which is why nothing converts back.
- Rounding is half up (`ROUND_HALF_UP`), not banker's rounding: `0.25 EUR` into a currency at rate 2 with 0 decimals is `1`, not `0`.

Properties checked with Hypothesis 6.170.27: the result is a non-negative `int` for every currency pair; `convert(x, a, a) == x`; conversion is monotonic in the amount; tax never exceeds the base; inclusive tax is within 0.5 minor units of the exact value `base * bps / (10000 + bps)`; tax is monotonic in the base; a percentage discount is at most the subtotal and the cap.

### 5.2 FX rates and `fx-sync` (`platform/fx.py`, `cron/fx_sync.py`, issue 17/02)

```mermaid
sequenceDiagram
  participant C as fx-sync CronJob
  participant E as ECB feed
  participant P as PostgreSQL
  participant V as valkey-state
  C->>E: GET eurofxref-daily.xml (https, 10 s timeout, size cap)
  E-->>C: XML, one dated Cube
  C->>C: parse with defusedxml, validate rates
  C->>P: BEGIN, upsert fx_rates for known currencies, COMMIT
  C->>V: MULTI, DEL fx:rates:new, HSET fx:rates:new, RENAME, EXEC
  C->>C: set gauge fx_rates_age_seconds to 0
```

The provider interface and the ECB adapter. The feed was fetched with `curl` on 2026-12-02 (HTTP 200, 1,547 bytes) and parsed: 29 currencies besides EUR, dated `2026-12-02`; `AED` and `SAR` are not in it. The parser gives the `INR 100.9490` and `JPY 175.17` of `reference-data.sql`.

```python
class FeedError(Exception):
    """The provider answered, but the data cannot be used. The job fails and alerts."""

@dataclass(frozen=True)
class FxSnapshot:
    as_of: datetime                 # effective time of the rates (UTC)
    rates: dict[str, Decimal]       # units of currency per 1 EUR, includes "EUR": 1
    source: str

class FxProvider(Protocol):
    name: str

    def fetch(self) -> FxSnapshot: ...

class EcbProvider:
    name = "ecb"

    def __init__(self, get: Callable[[str], bytes], now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)):
        self._get, self._now = get, now

    def fetch(self) -> FxSnapshot:
        snap = self.parse(self._get(ECB_URL))
        if self._now() - snap.as_of > ECB_MAX_FEED_AGE:
            raise FeedError(f"ECB feed is dated {snap.as_of.date()}, older than {ECB_MAX_FEED_AGE.days} days")
        return snap

    @staticmethod
    def parse(xml: bytes) -> FxSnapshot:
        try:
            root = ET.fromstring(xml)                     # defusedxml: no entities, no external DTDs
        except (ET.ParseError, DefusedXmlException) as e:
            raise FeedError(f"not XML: {e}") from e
        days = root.findall(f"./{ECB_NS}Cube/{ECB_NS}Cube[@time]")
        if len(days) != 1:
            raise FeedError(f"expected one dated Cube, found {len(days)}")
        try:
            day = datetime.strptime(days[0].get("time", ""), "%Y-%m-%d").date()
        except ValueError as e:
            raise FeedError("bad date") from e
        rates: dict[str, Decimal] = {"EUR": Decimal(1)}
        for c in days[0].findall(f"{ECB_NS}Cube"):
            code, raw = c.get("currency", ""), c.get("rate", "")
            if not re.fullmatch(r"[A-Z]{3}", code):
                raise FeedError(f"bad currency code {code!r}")
            try:
                rate = Decimal(raw)
            except InvalidOperation as e:
                raise FeedError(f"bad rate for {code}") from e
            if not rate.is_finite() or rate <= 0:
                raise FeedError(f"non-positive rate for {code}")
            rates[code] = rate
        if len(rates) < 10:
            raise FeedError("feed has fewer than 10 currencies")
        return FxSnapshot(datetime.combine(day, time(0), timezone.utc), rates, "ecb")
```

The job. PostgreSQL first, in one transaction, then the Valkey hash in one atomic batch. Currencies the feed has but `currencies` does not are skipped; currencies in `currencies` that the feed lacks keep whatever row they had (none for `AED`, `KWD`), so they have no rate:

```python
def sync_fx(provider: FxProvider, pg, valkey, now: datetime) -> dict[str, int]:
    """fx-sync CronJob body. `pg` is a psycopg connection, `valkey` a glide_sync client.

    PostgreSQL first (one transaction), then the Valkey hash (one atomic batch). If Valkey fails the job
    fails and retries; PostgreSQL stays the source of truth.
    """
    from glide_sync import Batch
    snap = provider.fetch()
    with pg.transaction():
        known = {r[0] for r in pg.execute("SELECT code FROM shop.currencies")}
        usable = {c: r for c, r in snap.rates.items() if c in known}
        skipped = sorted(set(snap.rates) - known)
        pg.cursor().executemany(UPSERT, [(c, r, snap.as_of, provider.name, now) for c, r in usable.items()])
        rows = pg.execute("SELECT currency, per_pivot FROM shop.fx_rates").fetchall()
    batch = Batch(is_atomic=True)
    batch.delete([FX_KEY + ":new"])
    mapping = {c.strip(): format(r.normalize(), "f") for c, r in rows}
    mapping["__asof"] = snap.as_of.isoformat().replace("+00:00", "Z")
    mapping["__synced"] = now.isoformat().replace("+00:00", "Z")
    batch.hset(FX_KEY + ":new", mapping)
    batch.rename(FX_KEY + ":new", FX_KEY)
    valkey.exec(batch, raise_on_error=True)
    return {"written": len(usable), "all_rows": len(rows), "not_in_catalog": len(skipped)}

def load_rates(valkey) -> tuple[dict[str, Decimal], datetime | None, datetime | None]:
    """Read fx:rates into Decimals; returns (rates, synced_at, as_of). Empty when the key is missing."""
    raw = valkey.hgetall(FX_KEY)
    h = {k.decode(): v.decode() for k, v in raw.items()}
    synced, as_of = h.pop("__synced", None), h.pop("__asof", None)
    parse = lambda v: datetime.fromisoformat(v.replace("Z", "+00:00")) if v else None
    return {c: Decimal(v) for c, v in h.items()}, parse(synced), parse(as_of)

def offered_currencies(enabled: Iterable[str], rates: Mapping[str, Decimal], synced_at: datetime | None,
                       catalog_currency: str, now: datetime, max_age_hours: int = 72) -> list[str]:
    """Enabled currencies a shopper may pick: the catalog currency always, others only with a fresh rate."""
    fresh = synced_at is not None and now - synced_at <= timedelta(hours=max_age_hours)
    return [c for c in enabled
            if c == catalog_currency or (fresh and c in rates and catalog_currency in rates)]
```

Staleness rule, which differs from the wording "rate older than 3 days" in ADR 0016 section 3 on one point (decided here):

- **The age is the time since the last successful sync (`__synced`), not the date inside the feed.** The ECB publishes on TARGET working days at about 16:00 CET. Rates dated Friday are replaced on Monday at about 15:00 UTC, which is 87 hours after the feed date's midnight. Measured against the feed date, every currency except the catalog currency would vanish on Monday mornings. Measured against the sync time, a weekend is fine because the job still runs and gets Friday's file.
- The adapter refuses a feed dated more than 5 days before now (`ECB_MAX_FEED_AGE`, enough for a Christmas weekend). The job then fails and alerts, and rates age.
- A currency is **offered** when it is enabled and is the catalog currency, or the hash holds a rate for it and for the catalog currency and `now - __synced <= FX_MAX_AGE_HOURS` (72). The catalog currency is always offered because it needs no conversion.
- Alerts: gauge `fx_rates_age_seconds` (seconds since `__synced`, exported by the business collector of feature 08), counter `fx_sync_runs_total{result="ok|error"}`. Prometheus rule: `fx_rates_age_seconds > 172800` warns at 48 hours, `> 259200` pages at 72 hours (the moment currencies disappear).
- A cart or checkout in a currency that is no longer offered gets `422 currency_unavailable` and the shopper must pick another currency (features 03 and 10).

Tests: `test_staleness_rule` (71 hours fresh, 73 hours stale, no hash at all), `test_fetch_rejects_old_feed` (6 days rejected, 4 days accepted), `test_parse_rejects_bad_feeds` (not XML, no Cube, zero rate, non-numeric rate, lower-case code, and an XML entity declaration, which defusedxml refuses).

### 5.3 Reference data, `ref-sync` and `GET /api/config` (`platform/reference.py`, issue 17/01)

`ref-sync` (every 5 minutes) turns the four reference tables into four JSON documents and stores them in one atomic batch. The API process reads them with one `MGET` and keeps them in memory for 60 seconds, so a change reaches every pod after at most 5 minutes plus 60 seconds. Tax and shipping rows change rarely; this delay is accepted.

```python
def build_ref_docs(pg) -> dict[str, dict[str, Any]]:
    cur = {r[0]: {"exponent": r[1], "name": r[2], "enabled": r[3]}
           for r in pg.execute("SELECT code, exponent, name, enabled FROM shop.currencies ORDER BY code")}
    cou = {r[0]: {"name": r[1], "defaultCurrency": r[2], "defaultLocale": r[3], "enabled": r[4], "postalCodeRegex": r[5]}
           for r in pg.execute("SELECT code, name, default_currency, default_locale, enabled, postal_code_regex "
                               "FROM shop.countries ORDER BY code")}
    tax: dict[str, dict[str, Any]] = {}
    for c, region, name, bps, incl in pg.execute(
            "SELECT country, region, name, rate_bps, inclusive FROM shop.tax_rates ORDER BY country, region"):
        tax.setdefault(c, {})[region] = {"name": name, "rateBps": bps, "inclusive": incl}
    ship = {r[0]: {"currency": r[1], "fee": r[2], "freeFrom": r[3]}
            for r in pg.execute("SELECT country, currency, fee_amount, free_from_amount "
                                "FROM shop.shipping_rates ORDER BY country")}
    return dict(zip(REF_KEYS, (cur, cou, tax, ship)))

def ref_sync(pg, valkey) -> int:
    """ref-sync CronJob body: copy the four reference tables to Valkey in one atomic batch."""
    from glide_sync import Batch
    docs = build_ref_docs(pg)
    batch = Batch(is_atomic=True)
    for key, doc in docs.items():
        batch.set(key, json.dumps(doc, separators=(",", ":"), sort_keys=True))
    valkey.exec(batch, raise_on_error=True)
    return len(docs)

@dataclass
class Reference:
    """Reads ref:* and fx:rates; keeps them in process memory for CACHE_SECONDS."""
    valkey: Any
    settings: Settings
    clock: Callable[[], float] = time.monotonic
    _at: float = field(default=-1e9, init=False)
    currencies: dict = field(default_factory=dict, init=False)
    countries: dict = field(default_factory=dict, init=False)
    tax: dict = field(default_factory=dict, init=False)
    shipping: dict = field(default_factory=dict, init=False)
    rates: dict[str, Decimal] = field(default_factory=dict, init=False)
    synced_at: datetime | None = field(default=None, init=False)
    as_of: datetime | None = field(default=None, init=False)

    def refresh(self, now: datetime) -> "Reference":
        if self.clock() - self._at < CACHE_SECONDS:
            return self
        vals = self.valkey.mget(list(REF_KEYS))
        docs = [json.loads(v) if v else {} for v in vals]
        self.currencies, self.countries, self.tax, self.shipping = docs
        self.rates, self.synced_at, self.as_of = load_rates(self.valkey)
        self._at = self.clock()
        return self

    def exponents(self) -> dict[str, int]:
        return {c: d["exponent"] for c, d in self.currencies.items()}

    def offered(self, now: datetime) -> list[str]:
        enabled = sorted(c for c, d in self.currencies.items() if d["enabled"])
        return offered_currencies(enabled, self.rates, self.synced_at,
                                  self.settings.catalog_currency, now, self.settings.fx_max_age_hours)

    def enabled_countries(self) -> list[str]:
        return sorted(c for c, d in self.countries.items() if d["enabled"])

def build_config(ref: Reference, now: datetime) -> dict[str, Any]:
    s = ref.settings
    offered = ref.offered(now)
    return {
        "catalogCurrency": s.catalog_currency,
        "defaultCurrency": s.default_currency if s.default_currency in offered else s.catalog_currency,
        "defaultLocale": s.default_locale,
        "locales": list(s.enabled_locales),
        "currencies": [{"code": c, "exponent": ref.currencies[c]["exponent"], "name": ref.currencies[c]["name"]}
                       for c in offered],
        "countries": [{"code": c, "name": d["name"], "defaultCurrency": d["defaultCurrency"],
                       "defaultLocale": d["defaultLocale"], "postalCodeRegex": d["postalCodeRegex"]}
                      for c, d in sorted(ref.countries.items()) if d["enabled"]],
        "fxAsOf": ref.as_of.isoformat().replace("+00:00", "Z") if ref.as_of else None,
        "consentPolicyVersion": s.consent_policy_version,
    }
```

Settings used: `CATALOG_CURRENCY`, `DEFAULT_CURRENCY`, `DEFAULT_LOCALE`, `ENABLED_LOCALES`, `FX_MAX_AGE_HOURS`, `CONSENT_POLICY_VERSION` (conventions section 9). When Valkey is empty (first start), the API refuses to start serving prices: `/readyz` reports `ref_data` as failing until `ref-sync` has run once (the deploy job runs it, like `ratelimit-sync`).

### 5.4 Viewer context and preferences (`platform/viewer.py`, issue 17/03)

ADR 0016 section 2 as code. Every candidate is checked against the enabled sets and skipped when it is not valid, so a stale `X-Currency` kept in the browser's storage never breaks requests. The response header `X-Currency` always names the currency actually used, so the client can notice and update its selector.

```python
def match_locale(tag: str, enabled: tuple[str, ...]) -> str | None:
    """Exact (case-insensitive) match, else the bare language if enabled, else an enabled locale of that language."""
    low = {e.lower(): e for e in enabled}
    t = tag.lower().replace("_", "-")
    if t in low:
        return low[t]
    lang = t.split("-")[0]
    if lang in low:
        return low[lang]
    return next((e for e in enabled if e.lower().split("-")[0] == lang), None)

def best_accept_language(header: str, enabled: tuple[str, ...]) -> str | None:
    for tag, q in parse_accept_header(header, LanguageAccept):
        if q > 0 and tag != "*" and (m := match_locale(tag, enabled)):
            return m
    return None

def trusted_viewer_country(req: Request, secret: str) -> str | None:
    """CloudFront-Viewer-Country counts only when the request carries the origin-verify secret (ADR 0011)."""
    sent = req.headers.get("X-Origin-Verify", "")
    if not secret or not hmac.compare_digest(sent.encode(), secret.encode()):
        return None
    c = req.headers.get("CloudFront-Viewer-Country", "").upper()
    return c if len(c) == 2 and c.isalpha() else None

def resolve_context(req: Request, user: UserPrefs | None, ref: Reference, now: datetime) -> Context:
    s = ref.settings
    offered = set(ref.offered(now))

    country = (user.country if user and user.country else None) or trusted_viewer_country(req, s.origin_verify_secret)
    if country not in ref.countries:
        country = None

    country_cur = ref.countries[country]["defaultCurrency"] if country else None
    candidates = [req.args.get("currency"), req.headers.get("X-Currency"),
                  user.currency if user else None, country_cur, s.default_currency, s.catalog_currency]
    currency = next(c.upper() for c in candidates if c and c.upper() in offered) if offered else s.catalog_currency

    locale = None
    for cand in (req.args.get("locale"), user.locale if user else None):
        if cand and (locale := match_locale(cand, s.enabled_locales)):
            break
    if not locale and (al := req.headers.get("Accept-Language")):
        locale = best_accept_language(al, s.enabled_locales)
    if not locale and country:
        locale = match_locale(ref.countries[country]["defaultLocale"], s.enabled_locales)
    locale = locale or s.default_locale

    return Context(country, currency, locale, user.timezone if user else None)
```

The Flask hooks and the preferences views:

```python
def init_viewer(app: Flask) -> None:
    @app.before_request
    def _resolve() -> None:
        now = datetime.now(timezone.utc)
        ref = current_app.extensions["shop_ref"].refresh(now)
        user = current_app.extensions["shop_users"].current(request)
        g.user, g.viewer = user, resolve_context(request, user, ref, now)

    @app.after_request
    def _headers(resp):
        v = getattr(g, "viewer", None)
        if v:
            resp.headers["Content-Language"] = v.locale
            resp.headers["X-Currency"] = v.currency
            resp.headers["Vary"] = ", ".join(sorted({*(x.strip() for x in resp.headers.get("Vary", "").split(",") if x.strip()),
                                                    "Accept-Language", "X-Currency"}))
        return resp

@bp.get("/api/users/me/preferences")
def get_preferences():
    if g.user is None:
        return jsonify(error="unauthorized", message="sign in first", details={}), 401
    return jsonify(_view(g.user, g.viewer))

@bp.put("/api/users/me/preferences")
def put_preferences():
    """Absent key: unchanged. null: cleared. A CSRF check (feature 01) runs before this view."""
    if g.user is None:
        return jsonify(error="unauthorized", message="sign in first", details={}), 401
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or not body or set(body) - {"country", "currency", "locale", "timezone"}:
        return jsonify(error="validation_error", message="send country, currency, locale and/or timezone", details={}), 400
    now = datetime.now(timezone.utc)
    ref: Reference = current_app.extensions["shop_ref"].refresh(now)
    s, out = ref.settings, {}
    for key, val in body.items():
        if val is None:
            if key == "locale":
                return _err("invalid_locale", "locale cannot be cleared", "locale")
            out[key] = None
        elif not isinstance(val, str):
            return _err(f"invalid_{key}", f"{key} must be a string", key)
        elif key == "country":
            if not ref.countries.get(val.upper(), {}).get("enabled"):
                return _err("country_not_supported", f"{val} is not enabled", key)
            out[key] = val.upper()
        elif key == "currency":
            if val.upper() not in ref.offered(now):
                return _err("currency_not_offered", f"{val} is not offered", key)
            out[key] = val.upper()
        elif key == "locale":
            if not (m := match_locale(val, s.enabled_locales)):
                return _err("invalid_locale", f"{val} is not enabled", key)
            out[key] = m
        else:
            try:
                ZoneInfo(val)
            except (ZoneInfoNotFoundError, ValueError, OSError):
                return _err("invalid_timezone", f"{val} is not an IANA time zone", key)
            out[key] = val
    user = current_app.extensions["shop_users"].update(g.user.id, **out)
    g.user = user
    g.viewer = resolve_context(request, user, ref, now)
    return jsonify(_view(user, g.viewer))
```

Results from the test run (Flask test client, PostgreSQL and Valkey loaded with the demo data, `Settings(enabled_locales=("en","en-IN","en-GB","de","fr","ja"))`):

| Request | Context |
|---------|---------|
| no headers | country none, `USD`, `en`; headers `Content-Language: en`, `X-Currency: USD`, `Vary` contains `Accept-Language` and `X-Currency` |
| `CloudFront-Viewer-Country: JP`, no `X-Origin-Verify` | country none (header ignored) |
| the same with the right `X-Origin-Verify` | `JP`, `JPY`, `ja` |
| above plus `X-Currency: gbp` | `GBP`; `?currency=EUR` beats the header; `X-Currency: AED` (not offered) falls back to `JPY` |
| signed-in user with country `DE`, timezone `Europe/Berlin` | `DE`, `EUR`, `de`, `Europe/Berlin`, even when CloudFront says `JP` |
| `Accept-Language: de-AT,de;q=0.9,en;q=0.5` | `de`; `fr-CA` gives `fr`; `en-US` gives `en`; `pt-BR,en-GB;q=0.8` gives `en-GB`; `zh-CN` gives nothing and the next rule applies |
| `?locale=fr` with `Accept-Language: ja` | `fr` |

`Content-Language` carries the viewer locale, not the language of every field: a product with no translation in that locale falls back to the default locale (ADR 0016 section 7), and the response then says the viewer locale anyway. Clients that care read the per-field `locale` that feature 02 adds when a fallback happened.

### 5.5 Tax and shipping (`platform/tax.py`, issue 17/04)

The interface matches what [10-checkout](10-checkout.md) section 4 calls: `TaxProvider.quote(country, region, base, currency)` returns `(rate_bps, inclusive, name, amount)`.

```python
class CountryNotSupported(Exception):
    """422 country_not_supported: country disabled, or no tax row, or no shipping row."""

class TaxQuote(NamedTuple):
    rate_bps: int
    inclusive: bool
    name: str
    amount: int

class TaxProvider(Protocol):
    def quote(self, country: str, region: str, base: int, currency: str) -> TaxQuote:
        """`base` = subtotal - discount + shipping, in minor units of `currency`."""
        ...

class TableTaxProvider:
    """Reads the `ref:tax` and `ref:countries` documents (same shape as build_ref_docs)."""

    def __init__(self, tax: Mapping[str, Mapping[str, Any]], countries: Mapping[str, Mapping[str, Any]]):
        self._tax, self._countries = tax, countries

    def quote(self, country: str, region: str, base: int, currency: str) -> TaxQuote:
        if not self._countries.get(country, {}).get("enabled"):
            raise CountryNotSupported(country)
        rows = self._tax.get(country, {})
        row = rows.get(region) or rows.get("")        # (country, region), then (country, '')
        if row is None:
            raise CountryNotSupported(country)
        bps, incl = row["rateBps"], row["inclusive"]
        amount = tax_inclusive(base, bps) if incl else tax_exclusive(base, bps)
        return TaxQuote(bps, incl, row["name"], amount)

def shipping_fee(country: str, net: int, order_currency: str, shipping: Mapping[str, Mapping[str, Any]],
                 per_pivot: Mapping[str, Decimal], exponents: Mapping[str, int]) -> int:
    """Flat fee of the destination country in `order_currency`; 0 when net (subtotal - discount) reaches free_from.

    Fee and threshold are converted separately, and the threshold is compared in the order currency.
    """
    row = shipping.get(country)
    if row is None:
        raise CountryNotSupported(country)
    fee, free_from = row["fee"], row["freeFrom"]
    if row["currency"] != order_currency:
        fee = convert(fee, row["currency"], order_currency, per_pivot, exponents)
        free_from = None if free_from is None else convert(free_from, row["currency"], order_currency, per_pivot, exponents)
    return 0 if free_from is not None and net >= free_from else fee
```

Verification. The cases of the table in [10-checkout](10-checkout.md) section 4 were run through `TableTaxProvider`, `money.tax_*` and `order_total`, and each row was inserted into `orders` on PostgreSQL 18.7 (`test_orders_pass_the_schema_check`). All six rows give the same tax and total as that table:

| Case | Currency | Base | Rate | Tax | Total |
|------|----------|-----:|------|----:|------:|
| India, with coupon, free shipping | INR | 179910 | 18 % inclusive | 27444 | 179910 |
| India, shipping 4900 | INR | 94800 | 18 % inclusive | 14461 | 94800 |
| Germany | EUR | 12999 | 19 % inclusive | 2075 | 12999 |
| Japan, zero decimals | JPY | 3500 | 10 % inclusive | 318 | 3500 |
| United States, California (test row, `US` enabled) | USD | 5099 | 7.25 % exclusive | 370 | 5469 |
| Kuwait, three decimals (test row) | KWD | 13500 | 5 % exclusive | 675 | 14175 |

An exclusive order whose `total_amount` forgot the tax (`5099` instead of `5469`) was refused with `CheckViolation`. Region fallback: `DE`/`BY` finds the country row (19 %); `US`/`CA` finds its own row (7.25 %); `US`/`NY` with no `''` row raises `CountryNotSupported`; disabled `CA` and unknown `ZZ` raise it too.

Shipping fee checks (`test_shipping_fee_boundaries_and_conversion`, rates of 2026-12-02): India `99899` pays `4900` and `99900` pays `0`; a UK address with an order in USD pays `519` (3.99 GBP) and ships free from `5208` (40.00 GBP is 52.0765 USD, rounded half up); Japan free from `5000` yen; a row with `free_from_amount` NULL is never free; a country without a row raises `CountryNotSupported`.

The rates in `reference-data.sql` are demo values. An operator verifies each one before enabling a country (ADR 0016 section 4).

### 5.6 Embedding model and calibration (issue 17/06)

Decision (ADR 0016 section 7): `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, 384 dimensions, so index `DIM` and storage do not change. This feature owns the measurement, not the search code.

**Calibration set** `backend/tests/calibration/queries.jsonl`, one JSON object per line:

```json
{"id": "sofa-de", "lang": "de", "query": "braunes Ledersofa für zwei Personen", "relevant": ["product:01947dd8-32ac-76b1-a5ff-1dba96b09e28"]}
```

`relevant` lists the product IDs a shopper typing that query would accept. Rules: at least 8 queries per enabled search language, written by a native speaker (the set used for the numbers below was written by the author of this document and is a smoke set, not a benchmark), no query copied from a product name.

**Harness** `backend/scripts/calibrate_embeddings.py`. For every model it embeds the whole catalog with feature 07's `product_text`, embeds each query, and prints per language: recall at 1 and 5, how often the top result is in the right category (`cat@1`), and distance percentiles for the relevant product and for the nearest wrong product. Distance is cosine distance, the metric of `idx:products`.

```python
def product_text(p: dict, brand: str, leaf_category: str) -> str:
    name = p["name"]
    if brand and name.lower().startswith(brand.lower()):
        name = name[len(brand):].lstrip(" ,-:")
    return f"{name}. Category: {leaf_category}. {p['description']}"

def evaluate(ids: list[str], cat_of: list[str], doc_vecs: np.ndarray, queries: list[dict], q_vecs: np.ndarray, ks=(1, 5)) -> dict:
    index = {pid: i for i, pid in enumerate(ids)}
    dist = 1.0 - q_vecs @ doc_vecs.T                      # (queries, products)
    by_lang: dict[str, dict[str, list]] = defaultdict(lambda: {"hit": defaultdict(list), "rel": [], "irr": []})
    for q, d in zip(queries, dist):
        rel = {index[r] for r in q["relevant"]}
        order = np.argsort(d)
        slot = by_lang[q["lang"]]
        for k in ks:
            slot["hit"][k].append(bool(rel & set(order[:k].tolist())))
        rel_cats = {cat_of[i] for i in rel}
        slot["hit"]["cat1"].append(cat_of[int(order[0])] in rel_cats)      # top result is in the right category
        slot["rel"].append(float(min(d[i] for i in rel)))
        slot["irr"].append(float(min(d[i] for i in range(len(ids)) if i not in rel)))   # nearest wrong product
    out = {}
    for lang, s in by_lang.items():
        rel, irr = np.array(s["rel"]), np.array(s["irr"])
        out[lang] = {"n": len(rel), **{f"recall@{k}": float(np.mean(s["hit"][k])) for k in ks}, "cat@1": float(np.mean(s["hit"]["cat1"])),
                     "rel_p50": float(np.percentile(rel, 50)), "rel_p90": float(np.percentile(rel, 90)),
                     "irr_p10": float(np.percentile(irr, 10)), "irr_p50": float(np.percentile(irr, 50))}
    return out
```

**Measured** on 2026-12-03: the 408-product catalog, 8 products, 7 languages (56 queries), `fastembed` 0.9.1 on a 16-core machine. `R@1` and `R@5` count only the one listed product. `rel` is the cosine distance to it; `wrong` is the distance to the nearest other product.

`paraphrase-multilingual-MiniLM-L12-v2` (384 dimensions, query embedding p50 3.0 ms, p99 6.8 ms):

| lang | R@1 | R@5 | cat@1 | rel p50 | rel p90 | wrong p10 | wrong p50 |
|------|----:|----:|------:|--------:|--------:|----------:|----------:|
| en | 0.38 | 0.75 | 0.75 | 0.276 | 0.420 | 0.253 | 0.298 |
| ar | 0.12 | 0.50 | 0.50 | 0.391 | 0.545 | 0.286 | 0.334 |
| de | 0.38 | 0.75 | 0.38 | 0.401 | 0.567 | 0.307 | 0.389 |
| es | 0.38 | 0.38 | 0.62 | 0.399 | 0.533 | 0.279 | 0.330 |
| fr | 0.50 | 0.75 | 0.75 | 0.353 | 0.479 | 0.295 | 0.334 |
| ja | 0.12 | 0.38 | 0.75 | 0.467 | 0.681 | 0.293 | 0.358 |
| zh | 0.38 | 0.62 | 0.62 | 0.385 | 0.529 | 0.329 | 0.369 |

`all-MiniLM-L6-v2` (the English model, 384 dimensions, p50 2.4 ms): English R@1 0.88, R@5 1.00, cat@1 1.00; every other language R@5 between 0.00 (ar, ja, zh) and 0.38 (fr); relevant distances 0.80 to 0.95 for non-English queries.

`paraphrase-multilingual-mpnet-base-v2` (768 dimensions, p50 10.3 ms, p99 24.2 ms), measured as an alternative:

| lang | R@1 | R@5 | cat@1 | rel p50 | rel p90 |
|------|----:|----:|------:|--------:|--------:|
| en | 0.75 | 1.00 | 0.88 | 0.268 | 0.354 |
| ar | 0.12 | 0.38 | 0.62 | 0.328 | 0.470 |
| de | 0.50 | 0.75 | 0.75 | 0.354 | 0.427 |
| es | 0.62 | 0.75 | 0.88 | 0.313 | 0.384 |
| fr | 0.50 | 0.75 | 0.75 | 0.356 | 0.394 |
| ja | 0.38 | 0.75 | 0.75 | 0.392 | 0.523 |
| zh | 0.50 | 0.75 | 0.88 | 0.340 | 0.447 |

What the numbers say, and what they do not:

1. The English model is useless outside English on this set, as ADR 0016 found. The multilingual MiniLM works for the other languages (R@5 0.38 to 0.75).
2. **The multilingual MiniLM is worse at English than the English model** (R@1 0.38 against 0.88, cat@1 0.75 against 1.00). Switching costs English shoppers ranking quality. `FT.HYBRID` (text arm plus vector arm) softens this for English, because the text arm is exact. The mpnet model recovers most of the English quality (R@1 0.75, R@5 1.00) at 768 dimensions and about 3.4 times the query latency. This is an open decision (section 11).
3. **No single distance threshold separates right from wrong.** For the MiniLM, the relevant product sits at a median distance of 0.28 to 0.47, and the nearest wrong product at a median of 0.30 to 0.39: the ranges overlap in every language. Cut-offs such as `SEMCACHE_MAX_DISTANCE` and the similar-products 0.5 must not be carried over from the English model. The similar-products cut-off compares product to product (same language), which this set does not measure: issue 17/06 adds a product-to-product part before feature 07 and 14 set their numbers.
4. Eight products and one query per language and product is a small sample. The harness exists so a team can run it on its own catalog and languages. The figures here describe this set only.

Acceptance of the model switch is a team decision after running the harness on a real set; the issue lists the gates (section 10).

### 5.7 Consent (`platform/consent.py`, issue 17/07)

Purposes: `analytics`, `personalization`, `marketing`. Default for every visitor in every country: all three off. Cookie `__Host-consent`, `Secure; SameSite=Lax; Path=/; Max-Age=15552000` (180 days), **not** `HttpOnly` (the banner reads it), no `Domain` (a `__Host-` prefix forbids it). Value, readable by the frontend:

```text
__Host-consent=analytics=1&personalization=0&marketing=0&v=2026-12-01
```

A cookie whose `v` differs from `CONSENT_POLICY_VERSION`, or that fails to parse, counts as "no consent" (the banner asks again). The cookie records the visitor's choice. It is not a security token: a visitor who forges it only changes what is collected about themselves.

```python
def encode(choices: Mapping[str, bool], policy_version: str) -> str:
    """analytics=1&personalization=0&marketing=0&v=2026-12-01 (the frontend reads this cookie too)."""
    return urlencode([*((p, int(bool(choices[p]))) for p in PURPOSES), ("v", policy_version)])

def decode(value: str | None) -> tuple[dict[str, bool], str] | None:
    if not value or len(value) > 200:
        return None
    try:
        q = parse_qs(value, strict_parsing=True, max_num_fields=8)
        if set(q) != {*PURPOSES, "v"} or any(len(v) != 1 for v in q.values()):
            return None
        if any(q[p][0] not in ("0", "1") for p in PURPOSES):
            return None
        return {p: q[p][0] == "1" for p in PURPOSES}, q["v"][0]
    except ValueError:
        return None

@dataclass(frozen=True)
class Consent:
    analytics: bool = False
    personalization: bool = False
    marketing: bool = False

    def has(self, purpose: str) -> bool:
        if purpose not in PURPOSES:
            raise ValueError(f"unknown purpose {purpose!r}")
        return getattr(self, purpose)

def allows(request_or_ctx, purpose: str) -> bool:
    """`g.consent` (a Consent) or a Flask Request. Workers pass the consent snapshot stored in the event."""
    if isinstance(request_or_ctx, Consent):
        return request_or_ctx.has(purpose)
    return has(request_or_ctx, purpose)

def has(req: Request, purpose: str, policy_version: str | None = None) -> bool:
    """True only when the visitor opted in to `purpose` under the current policy version. Default: False."""
    if purpose not in PURPOSES:
        raise ValueError(f"unknown purpose {purpose!r}")
    state = decode(req.cookies.get(COOKIE))
    if state is None:
        return False
    choices, v = state
    want = policy_version or current_app.config["CONSENT_POLICY_VERSION"]
    return v == want and choices[purpose]

def record_events(pg, subject: str, choices: Mapping[str, bool], previous: Mapping[str, bool] | None,
                  policy_version: str, country: str | None) -> int:
    """Append one row per purpose whose answer changed (all three on the first answer). Never UPDATE or DELETE."""
    rows = [(subject, p, bool(choices[p]), policy_version, country)
            for p in PURPOSES if previous is None or previous.get(p) != choices[p]]
    pg.cursor().executemany(INSERT, rows)
    return len(rows)
```

`POST /api/consent` sets the cookie and appends to `consent_events` (one row per purpose whose answer changed since the previous cookie, all three on the first answer; rows are never updated or deleted, and survive account deletion because the subject is pseudonymous). Withdrawing `personalization` triggers `recs.forget_viewer` at once and again after 60 seconds through `jobs:delayed`, because a request that started before the withdrawal can still write after it. Feature 13 implements `forget_viewer`; this feature calls it through the `shop_recs` extension.

```python
def enqueue_delayed(valkey, type_: str, payload: dict, delay_seconds: int, queue: str = "recs") -> None:
    """ZADD jobs:delayed <runAtMs> <json>: the scheduler loop moves it to jobs:<queue> when due (00-platform)."""
    run_at = int(time.time() * 1000) + delay_seconds * 1000
    job = json.dumps({"queue": queue, "type": type_, "payload": payload, "attempt": 1}, separators=(",", ":"))
    valkey.zadd("jobs:delayed", {job: run_at})

def on_personalization_withdrawn(recs: Recs, valkey, viewer_id: str) -> None:
    """Forget now, and again after 60 s: a request that started before the withdrawal may still write."""
    recs.forget_viewer(viewer_id)
    enqueue_delayed(valkey, "forget_viewer", {"viewerId": viewer_id}, FORGET_DELAY_SECONDS)

def record_login_consent(pg, user_id: str, req: Request, policy_version: str, country: str | None) -> int:
    """At login or registration: if the cookie carries a choice for the current policy, store it for the
    account (`user:<uuid>` rows) so purchase-derived features know it. Only answers that differ are written."""
    state = decode(req.cookies.get(COOKIE))
    if state is None or state[1] != policy_version:
        return 0
    subject = f"user:{user_id}"
    latest = dict(pg.execute("""SELECT DISTINCT ON (purpose) purpose, granted FROM shop.consent_events
                                WHERE subject = %s ORDER BY purpose, id DESC""", (subject,)).fetchall())
    return record_events(pg, subject, state[0], latest or None, policy_version, country)

@bp.post("/api/consent")
def post_consent():
    body = request.get_json(silent=True)
    ok = (isinstance(body, dict) and set(body) == {*PURPOSES, "policyVersion"}
          and all(isinstance(body[p], bool) for p in PURPOSES))
    if not ok:
        return jsonify(error="validation_error", message="send analytics, personalization, marketing (booleans) and policyVersion",
                       details={}), 400
    if body["policyVersion"] != current_app.config["CONSENT_POLICY_VERSION"]:
        return jsonify(error="policy_version_mismatch", message="reload the page to see the current policy",
                       details={"current": current_app.config["CONSENT_POLICY_VERSION"]}), 409
    prev = decode(request.cookies.get(COOKIE))
    previous = prev[0] if prev and prev[1] == body["policyVersion"] else None      # a new policy version asks again
    choices = {p: body[p] for p in PURPOSES}
    with current_app.config["PG_FACTORY"]() as pg:
        n = record_events(pg, g.viewer_id, choices, previous, body["policyVersion"], g.viewer.country)
    if prev and previous and previous["personalization"] and not choices["personalization"]:
        on_personalization_withdrawn(current_app.extensions["shop_recs"], current_app.extensions["shop_state"], g.viewer_id)
    resp = jsonify(choices | {"policyVersion": body["policyVersion"], "recorded": n})
    resp.set_cookie(COOKIE, encode(choices, body["policyVersion"]), max_age=MAX_AGE,
                    secure=True, httponly=False, samesite="Lax", path="/")      # __Host- needs Secure, Path=/, no Domain
    return resp
```

`g.consent` is set on every request by `init_consent(app)`. Features call `consent.allows(g.consent, "personalization")`, or `allows(request, ...)`. Workers have no request: producers store the answer in the event (for example `order.confirmed` carries `consent.personalization`) and the consumer calls `allows(Consent(...), purpose)`.

At login and registration, `record_login_consent` copies the cookie's answers into `user:<uuid>` rows when they differ from the account's latest rows, so purchase-derived features (`user_purchased`, affinity) can read the account's consent from PostgreSQL. Without that call a guest who consented before signing in would never be recognised as consenting.

What each feature does without consent (the other features' documents have the tests):

| Purpose | Feature | Without the purpose |
|---------|---------|---------------------|
| `personalization` | [04-trending](04-trending.md) | `events:interaction` entries have an empty `viewerId`; trending counters still count (`test_view_without_consent_has_empty_viewer_id`) |
| `personalization` | [05-ads](05-ads.md) | contextual selection; no `ad_freq:<viewerId>:...` counter, so no per-viewer cap |
| `personalization` | [13-recommendations](13-recommendations.md) | no `user_history`, `session_history`, `user_affinity`; recommendations use trending, similar and co-purchase; `recs.forget_viewer` on withdrawal; no `User` edges in the graph |
| `analytics` | [08-analytics](08-analytics.md) | `active_users:*`, `metrics:carts:*` and `metrics:buyers:*` skip the viewer; the numbers undercount |
| `marketing` | none in v1 | recorded and enforced by `allows`; no v1 feature sends marketing messages |
| (none, always on) | 01, 03, 10, 12 | session, CSRF, `__Host-guest` cart cookie, rate limiting, security logs, orders and payments |

### 5.8 Export, deletion and `pii-purge` (`features/privacy/`, issue 17/08)

**Export** (`POST /api/users/me/export`). The API takes `lock:job:export:<userId>` (`SET NX EX 900`), enqueues `jobs:export` and answers `202`. While the lock exists a second request gets `429 export_in_progress`. The job builds the JSON, uploads `exports/<userId>/<uuidv7>.json` to the private bucket (S3 encrypts new objects by default), creates a presigned `GET` valid 24 hours with `ResponseContentDisposition: attachment`, writes the notification `export.ready {url, expiresAt}` and releases the lock. `exports/` has no CloudFront behaviour, and a lifecycle rule expires its objects after 7 days.

The document has these top-level keys: `exportVersion`, `generatedAt`, `user` (no `password_hash`), `addresses`, `orders` (with `items`, `payments`, `shippingAddress` snapshot; money as `{amount, currency}`), `consentEvents`, `notifications`, `agentPreferences`, `agentFeedback`. Verified: it contains none of `password` or `$2b$`, the address and order totals match the rows, the upload to RustFS 1.0.7 works, the presigned URL downloads the file, and the same object without the signature is refused.

**Deletion** (`DELETE /api/users/me`, password re-entry, CSRF). Only role `customer` can delete itself. The service checks the password (bcrypt, feature 01), then runs one PostgreSQL transaction, then revokes the user's sessions in the same request so the cookie stops working at once. Everything else runs from the outbox event `user.deleted`, so a crash after the commit loses nothing.

```sql
SELECT lower(email), avatar_key FROM shop.users
 WHERE id = %s AND status IN ('active','disabled') AND role = 'customer' FOR UPDATE;   -- no row: 409 account_not_deletable
UPDATE shop.users SET
  email = 'deleted-' || id || '@deleted.invalid', password_hash = '$2b$12$' || repeat('0', 53),
  first_name = '', last_name = '', phone = NULL, avatar_key = NULL,
  country = NULL, currency = NULL, locale = 'en', timezone = NULL, preferences = '{"notifications": false}',
  status = 'deleted', deleted_at = now(), last_login_at = NULL
WHERE id = %s RETURNING version;
DELETE FROM shop.addresses WHERE user_id = %s;
DELETE FROM shop.user_preferences WHERE user_id = %s;
DELETE FROM shop.notifications WHERE user_id = %s;
UPDATE shop.agent_feedback SET user_id = NULL, comment = NULL WHERE user_id = %s;
INSERT INTO shop.outbox (aggregate, aggregate_id, event_type, version, payload)
VALUES ('user', %s, 'user.deleted', %s, '{"userId": "...", "avatarKey": "...", "emailHash": "<sha256 of lower(email)>"}');
```

Verified on PostgreSQL 18.7 (`test_account_deletion_anonymises_and_keeps_orders`): the user row is anonymised and passes every `CHECK`; addresses, preferences and notifications are gone; the order, its address snapshot and the consent rows stay; the outbox row has version 2 and the avatar key; the same e-mail address registers again (the unique index is on the anonymised address); a second deletion is refused; an admin cannot delete itself.

The `privacy` consumer group on `events:user` handles `user.deleted`, idempotently (`dedupe:privacy:<outboxId>`):

```python
def valkey_keys_of(user_id: str, email_hash: str) -> dict[str, list[str]]:
    """Exact keys and SCAN patterns removed by the `privacy` consumer group. viewerId is 'user:<uuid>'."""
    v = f"user:{user_id}"
    return {
        "recs_exact": [f"user_history:{user_id}", f"user_affinity:{user_id}", f"user_purchased:{user_id}"],
        "state_exact": [f"user:{user_id}", f"cart:{v}", f"user_sessions:{user_id}", f"notifications:{user_id}",
                        f"notifications_read:{user_id}", f"lock:checkout:{user_id}", f"login_attempts:{email_hash}"],
        "state_scan": [f"idem:{user_id}:*", f"ad_freq:{v}:*", f"recs_seen:{v}:*"],
        "cache_exact": [f"recs:feed:{v}"],
    }

def forget_user(state, falkor_graph, user_id: str) -> int:
    """`recs.forget_user` (feature 13): history, affinity, purchased set and the FalkorDB User node. Idempotent."""
    n = state.delete(valkey_keys_of(user_id, "")["recs_exact"])
    falkor_graph.query("MATCH (u:User {id: $uid}) DETACH DELETE u", {"uid": user_id})
    return n

def purge_valkey(state, cache, falkor_graph, user_id: str, email_hash: str) -> dict[str, int]:
    """Idempotent. Sessions first (so the cookie stops working), then keys, then the graph node."""
    deleted = 0
    sessions = state.hkeys(f"user_sessions:{user_id}")
    if sessions:
        deleted += state.delete([b"session:" + s for s in sessions])
    k = valkey_keys_of(user_id, email_hash)
    deleted += forget_user(state, falkor_graph, user_id)
    deleted += state.delete(k["state_exact"])
    for pattern in k["state_scan"]:
        cursor = b"0"
        while True:
            cursor, keys = state.scan(cursor, match=pattern, count=500)
            if keys:
                deleted += state.delete(keys)
            if cursor == b"0":
                break
    cache_deleted = cache.delete(k["cache_exact"])
    return {"stateKeys": deleted, "cacheKeys": cache_deleted}
```

`forget_user` is the function feature 13 calls as `recs.forget_user`. After the Valkey part the consumer deletes the avatar object `avatarKey` from S3. Verified against Valkey 9.2.0 and FalkorDB 6.2.1: with two users in the graph and 16 state keys plus one cache key for the first, the first user's keys and `User` node are gone, the other user's keys, the shared session `h3`, the unrelated trending key and the `Product` node remain, and a second run deletes nothing.

**`pii-purge`** (daily CronJob). Orders and payments stay for accounting law until `ORDER_RETENTION_YEARS` (7). After that only the personal fields go:

```python
def pii_purge(pg, years: int) -> list[int]:
    """`pii-purge` CronJob body (daily). Returns rows touched per statement."""
    return [pg.execute(sql, {"y": years}).rowcount for sql in PII_PURGE]
```

```sql
UPDATE shop.orders SET shipping_address = jsonb_build_object('country', shipping_country)
 WHERE created_at < now() - make_interval(years => 7)
   AND shipping_address <> jsonb_build_object('country', shipping_country);
UPDATE shop.deliveries d SET drop_lat = 0, drop_lng = 0 FROM shop.orders o
 WHERE o.id = d.order_id AND o.created_at < now() - make_interval(years => 7) AND (d.drop_lat <> 0 OR d.drop_lng <> 0);
UPDATE shop.delivery_events e SET lat = NULL, lng = NULL FROM shop.deliveries d, shop.orders o
 WHERE e.delivery_id = d.id AND o.id = d.order_id AND o.created_at < now() - make_interval(years => 7)
   AND (e.lat IS NOT NULL OR e.lng IS NOT NULL);
DELETE FROM shop.delivery_locations l USING shop.deliveries d, shop.orders o
 WHERE l.delivery_id = d.id AND o.id = d.order_id AND o.created_at < now() - make_interval(years => 7);
```

Verified (`test_pii_purge_nulls_personal_fields_of_old_orders_only`): an 8-year-old order's address becomes `{"country": "IN"}`, its delivery drop point becomes `0, 0` (the columns are `NOT NULL`, so `0, 0` is the "removed" marker), its events lose their coordinates, its pings are deleted, its totals stay; a recent order is untouched; the second run touches no rows.

### 5.9 Payment provider (`features/checkout/payments.py`, issue 17/05)

Interface and mock exactly as [10-checkout](10-checkout.md) section 5.2 uses them. Checkout owns the order and payment rows and the confirm transaction.

```python
class PaymentProvider(Protocol):
    name: str

    def methods(self, country: str, currency: str) -> list[Method]: ...
    def create_payment(self, order_id: str, amount: int, currency: str, method: str,
                       token: str, return_url: str) -> PaymentResult: ...
    def retrieve(self, provider_ref: str) -> PaymentResult: ...
    def verify_webhook(self, headers: Mapping[str, str], raw_body: bytes, now: int) -> WebhookEvent: ...
    def refund(self, provider_ref: str) -> None: ...

@dataclass(frozen=True)
class Method:
    id: str                       # stored in payments.method: ^[a-z0-9_]{2,40}$
    label: str
    requires_action: Literal["no", "possible", "always"] = "no"

@dataclass(frozen=True)
class PaymentResult:
    provider_ref: str
    status: Status
    amount: int
    currency: str
    action: dict[str, str] | None = None        # {"type": "redirect", "url": ...} for 3-D Secure / SCA

@dataclass(frozen=True)
class WebhookEvent:
    event_id: str
    provider_ref: str
    status: Status

def sign(secret: str, t: int, raw_body: bytes) -> str:
    return hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()

class MockProvider:
    """Test provider. The token comes from the provider's hosted fields in a real integration (PCI SAQ A);
    here `tok_ok`, `tok_fail`, `tok_3ds` and `tok_late` choose the outcome. No card number is ever seen."""

    name = "mock"
    EUR_METHODS = (Method("sepa_debit", "SEPA direct debit"), Method("ideal", "iDEAL"))

    def __init__(self, secret: str):
        if len(secret) < 16:
            raise ValueError("MOCK_WEBHOOK_SECRET must have at least 16 characters")
        self._secret = secret
        self._payments: dict[str, PaymentResult] = {}
        self._refunded: set[str] = set()

    def methods(self, country: str, currency: str) -> list[Method]:
        out = [Method("card", "Card", "possible")]
        if country == "IN" and currency == "INR":
            out.append(Method("upi", "UPI"))
        if currency == "EUR":
            out.extend(self.EUR_METHODS)
        return out

    def create_payment(self, order_id, amount, currency, method, token, return_url) -> PaymentResult:
        if amount <= 0:
            raise PaymentError("amount must be positive")
        if not return_url.startswith("https://"):
            raise PaymentError("return_url must be https")
        ref = "mock_" + secrets.token_hex(8)
        if token == "tok_ok":
            r = PaymentResult(ref, "captured", amount, currency)
        elif token == "tok_3ds":
            r = PaymentResult(ref, "requires_action", amount, currency,
                              {"type": "redirect", "url": f"https://mock.pay.invalid/3ds/{ref}"})
        elif token == "tok_late":
            r = PaymentResult(ref, "pending", amount, currency)
        else:                                            # tok_fail and anything unknown
            r = PaymentResult(ref, "failed", amount, currency)
        self._payments[ref] = r
        return r

    def retrieve(self, provider_ref: str) -> PaymentResult:
        try:
            return self._payments[provider_ref]
        except KeyError:
            raise PaymentError("unknown payment") from None

    def complete_action(self, provider_ref: str, status: Status, now: int) -> tuple[dict[str, str], bytes]:
        """Moves a 3-D Secure or late payment to its final status and returns the signed webhook that reports it."""
        old = self.retrieve(provider_ref)
        self._payments[provider_ref] = PaymentResult(provider_ref, status, old.amount, old.currency)
        body = json.dumps({"eventId": "evt_" + secrets.token_hex(6), "transactionId": provider_ref,
                           "status": status}, separators=(",", ":")).encode()
        return {SIGNATURE_HEADER: f"t={now},v1={sign(self._secret, now, body)}"}, body

    def verify_webhook(self, headers, raw_body: bytes, now: int) -> WebhookEvent:
        raw = headers.get(SIGNATURE_HEADER, "")
        try:
            parts = dict(p.split("=", 1) for p in raw.split(","))
            t = int(parts["t"])
            given = parts["v1"]
        except (ValueError, KeyError):
            raise InvalidSignature("malformed signature header") from None
        if abs(now - t) > MAX_SKEW_SECONDS:
            raise InvalidSignature("timestamp outside the 300 s window")
        if not hmac.compare_digest(given.encode(), sign(self._secret, t, raw_body).encode()):
            raise InvalidSignature("bad signature")
        try:
            d: dict[str, Any] = json.loads(raw_body)
            ev = WebhookEvent(str(d["eventId"]), str(d["transactionId"]), d["status"])
        except (ValueError, KeyError, TypeError):
            raise InvalidSignature("bad body") from None
        if ev.status not in ("pending", "requires_action", "captured", "failed"):
            raise InvalidSignature("bad status")
        return ev

    def refund(self, provider_ref: str) -> None:
        self.retrieve(provider_ref)
        self._refunded.add(provider_ref)
```

Verified (`test_payments.py`, 5 tests):

- `methods`: `IN`/`INR` gives `card`, `upi`; `DE`/`EUR` gives `card`, `sepa_debit`, `ideal`; `JP`/`JPY` and `IN`/`USD` give `card` only. These are test data; a real provider answers for its own account.
- Tokens: `tok_ok` is `captured`, `tok_fail` `failed`, `tok_late` `pending`, `tok_3ds` `requires_action` with `action = {"type": "redirect", "url": ...}`. `complete_action(ref, "captured", now)` returns the signed webhook that reports the final status, and `retrieve` then says `captured`.
- Signature `X-Mock-Signature: t=<unix>,v1=<hex>` with HMAC-SHA256 over `"<t>." + raw body`: a valid signature 300 seconds old passes, 301 seconds is refused; a body changed by one byte, a missing header, a malformed header and a different secret are refused; the comparison is `hmac.compare_digest`. The secret must have at least 16 characters (`MOCK_WEBHOOK_SECRET`).
- `refund` is idempotent on `provider_ref` and fails for an unknown reference. A non-`https` return URL and a zero amount are refused.
- The Flask route reads `request.get_data()` (the raw bytes, before any JSON parsing), answers `401 invalid_signature`, `404 unknown_provider` and `204`.

Card data never reaches this code: the browser sends an opaque token from the provider's hosted fields (PCI DSS SAQ A). The webhook trusts nothing in its body: checkout calls `retrieve(provider_ref)` and acts on that answer.

### 5.10 Address validation (`platform/address_validation.py`, issue 17/10)

Pydantic checks types and lengths first (feature 01 lists them). This module checks what depends on the country: the country is enabled, the postal code matches `countries.postal_code_regex`, the phone parses and is valid for the country as default region. It returns the **normalised** postal code and the E.164 phone, and collects every failing field.

```python
E164 = re.compile(r"^\+[1-9][0-9]{6,14}$")

class AddressInvalid(Exception):
    """`errors` maps an API field name to a code: country_not_supported, invalid_postal_code, invalid_phone."""

    def __init__(self, errors: dict[str, str]):
        super().__init__(errors)
        self.errors = errors

@dataclass(frozen=True)
class Checked:
    country: str
    postal_code: str
    phone: str | None

def _postal_form(country: str, value: str) -> str:
    """Canonical spelling before the regex runs: upper case, single spaces, and the usual separator."""
    v = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value)).strip().upper()
    if country == "GB" and re.fullmatch(r"[A-Z0-9]{5,7}", v.replace(" ", "")):
        v = v.replace(" ", "")
        return v[:-3] + " " + v[-3:]
    if country == "CA" and re.fullmatch(r"[A-Z][0-9][A-Z][0-9][A-Z][0-9]", v.replace(" ", "")):
        v = v.replace(" ", "")
        return v[:3] + " " + v[3:]
    if country == "JP" and re.fullmatch(r"[0-9]{7}", v):
        return v[:3] + "-" + v[3:]
    return v

def check_address(country: str, postal_code: str, phone: str | None,
                  countries: Mapping[str, Mapping[str, Any]]) -> Checked:
    """`countries` is the ref:countries document. Raises AddressInvalid with every failing field."""
    row = countries.get(country)
    if row is None or not row["enabled"]:
        raise AddressInvalid({"country": "country_not_supported"})
    errors: dict[str, str] = {}

    pc = postal_code
    regex = row["postalCodeRegex"]
    if len(pc) > 20 or any(unicodedata.category(c).startswith("C") for c in pc):
        errors["postalCode"] = "invalid_postal_code"
    elif regex:
        pc = _postal_form(country, pc)
        if not re.fullmatch(regex, pc):                # empty string fails too: a country with a regex needs a code
            errors["postalCode"] = "invalid_postal_code"
    else:
        pc = pc.strip()                                # no regex: free text, up to 20 characters

    e164 = None
    if phone not in (None, ""):
        try:
            if len(phone) > 30:
                raise phonenumbers.NumberParseException(phonenumbers.NumberParseException.TOO_LONG, "too long")
            n = phonenumbers.parse(phone, country)
            if not phonenumbers.is_valid_number(n):
                raise phonenumbers.NumberParseException(phonenumbers.NumberParseException.NOT_A_NUMBER, "invalid")
            e164 = phonenumbers.format_number(n, phonenumbers.PhoneNumberFormat.E164)
            if not E164.fullmatch(e164):
                raise phonenumbers.NumberParseException(phonenumbers.NumberParseException.NOT_A_NUMBER, "not E.164")
        except phonenumbers.NumberParseException:
            errors["phone"] = "invalid_phone"
    if errors:
        raise AddressInvalid(errors)
    return Checked(country, pc, e164)
```

Run with the demo `ref:countries` regexes (`test_address_validation.py`, 26 cases):

| Country | Input | Result |
|---------|-------|--------|
| DE | `10115`, phone `030 1234567` | `10115`, `+49301234567` |
| DE | phone `+81 3-1234-5678` | `+81312345678` (a `+` prefix overrides the default region) |
| GB | `sw1a1aa`, phone `020 7946 0958` | `SW1A 1AA`, `+442079460958` |
| IN | `500001`, phone `098765 43210` | `500001`, `+919876543210` |
| JP | `1000001` | `100-0001` (also accepts `100-0001`); phone `03-1234-5678` gives `+81312345678` |
| US (enabled for the test) | `94105-1234`, phone `(202) 456-1111` | accepted, `+12024561111` |
| CA (enabled for the test) | `k1a0b1` | `K1A 0B1` |
| AE (no regex) | `any free text`, or empty | accepted as typed |
| DE | `1011`, `SW1A 1AA`, empty, `10115\x00`, `10115\n10115` | `invalid_postal_code` |
| IN | `050001` (leading zero) | `invalid_postal_code` |
| JP | `10001` | `invalid_postal_code` |
| FR | phone `12345`, `abc`, or 30 digits | `invalid_phone` |
| IN | `5000` and phone `12345` | both errors in one `AddressInvalid` |
| AU (disabled), ZZ | any | `country_not_supported` |

The regexes come from the database and are written by operators, and the input is at most 20 characters, so a pathological pattern cannot be triggered by a shopper. `re.fullmatch` is used so a trailing newline cannot slip past `$`. The first field error stops nothing: all errors come back together.

### 5.11 Log privacy (`platform/logprivacy.py`, issue 17/11)

IP addresses are personal data. Before a log event leaves the process (the `logs:app` stream, then OpenSearch), every IP field is truncated: IPv4 to its /24, IPv6 to its /48, written as a network (`203.0.113.0/24`). Anything unparseable becomes an empty string, never the raw text.

```python
def truncate_ip(value: str | None) -> str:
    """IPv4 to its /24, IPv6 to its /48, written as a network ('203.0.113.0/24'). '' for anything unparseable.

    An IPv4-mapped IPv6 address (::ffff:203.0.113.9) is treated as IPv4. A zone id (fe80::1%eth0) is dropped.
    """
    if not value:
        return ""
    try:
        ip = ipaddress.ip_address(value.strip().split("%", 1)[0])
    except ValueError:
        return ""
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    prefix = 24 if ip.version == 4 else 48
    return str(ipaddress.ip_network(f"{ip}/{prefix}", strict=False))

def truncate_event(event: dict[str, Any]) -> dict[str, Any]:
    """Returns a copy of a structured log event with every IP field truncated (nested dicts included)."""
    out: dict[str, Any] = {}
    for k, v in event.items():
        norm = k.replace("_", "").replace("-", "").lower()
        if norm in IP_FIELDS and isinstance(v, str):
            # X-Forwarded-For is a comma list: truncate every element
            out[k] = ",".join(truncate_ip(p) for p in v.split(","))
        elif isinstance(v, dict):
            out[k] = truncate_event(v)
        else:
            out[k] = v
    return out

class IpTruncationFilter(logging.Filter):
    """Attach to the handler that feeds `logs:app`. Records keep their `extra` fields in record.__dict__."""

    def filter(self, record: logging.LogRecord) -> bool:
        for k, v in list(record.__dict__.items()):
            if k.replace("_", "").lower() in IP_FIELDS and isinstance(v, str):
                setattr(record, k, ",".join(truncate_ip(p) for p in v.split(",")))
        return True
```

Verified (`test_logprivacy.py`, 17 tests): `203.0.113.77` gives `203.0.113.0/24`; `2001:db8:abcd:12:3456:789a:bcde:f012` gives `2001:db8:abcd::/48`; `::ffff:203.0.113.9` is treated as IPv4; a zone id (`fe80::1%eth0`) is dropped; `999.1.1.1`, `1.2.3` and `not an ip` give `''`; a comma list (`X-Forwarded-For`) is truncated element by element; nested dicts are handled. Hypothesis properties: for any IPv4 address the result is a /24 containing it, for any IPv6 address a /48 containing it (or IPv4 for mapped addresses). The `IpTruncationFilter` is attached to the handler that feeds `logs:app`, so the unit that formats the line already sees the short form.

Retention: an OpenSearch Index State Management policy deletes `logs-app-*` indexes after 30 days. Run against OpenSearch 3.10.1 (security plugin off for the test): the policy was created, and an index `logs-app-2026.12.03` created afterwards was attached to it by `ism_template` and reported `enabled: true`. The 30-day deletion itself was not waited for.

```json
{"policy": {
  "description": "Delete application log indexes after 30 days (ADR 0016 section 8)",
  "default_state": "hot",
  "states": [
    {"name": "hot", "actions": [], "transitions": [{"state_name": "delete", "conditions": {"min_index_age": "30d"}}]},
    {"name": "delete", "actions": [{"delete": {}}], "transitions": []}
  ],
  "ism_template": [{"index_patterns": ["logs-app-*"], "priority": 100}]
}}
```

[09-observability](09-observability.md) currently says 14 days; the longer of the two is not required by anything, so the lead decides which number stays (section 11). The Valkey keys named after a raw IP (`rl:ip:...`) already live at most 15 minutes (feature 12).

### 5.12 Frontend plan (issue 17/09)

Baseline: the Jest suite passes (3 suites, 11 tests, `CI=true npx react-scripts test --watchAll=false`). The storefront reads static JSON in whole rupees and formats with `new Intl.NumberFormat('en-IN', {currency: 'INR', maximumFractionDigits: 0})` in `helper/catalog.js`. Changes, in this order:

1. **Money model.** `helper/money.js` (new): `formatMoney({amount, currency}, locale, exponent)` using `new Intl.NumberFormat(locale, {style: 'currency', currency, minimumFractionDigits: exponent, maximumFractionDigits: exponent}).format(amount / 10 ** exponent)`. The exponent comes from `/api/config`, never from `Intl`'s own default. Checked in Node 22: `ja-JP` JPY 1560 gives `￥1,560`; `en-IN` INR 89900 minor units gives `₹899.00`; `de-DE` EUR 12999 gives `129,99 €`; KWD 12345 with three digits gives `12.345`. Amounts stay below 2^53, so the division is exact enough for display.
2. **Config and locale state.** `helper/config.js` (new): `ConfigProvider` fetches `/api/config` once, exposes `useConfig()` and `useLocale()` (locale, currency, country, `dir`), persists the choice in `localStorage` and sends it as `X-Currency` and `Accept-Language` on API calls. `index.js` wraps `<App />` in it.
3. **Static catalog bridge.** Until the API serves products, `helper/catalog.js` keeps loading `public/data/catalog/*.json` (whole rupees, `price.currency: 'INR'`) and converts to minor units on load (`amount * 100`, the `CATALOG_CURRENCY` exponent) so every component sees one model. `formatPrice` is replaced by `formatMoney`; the five files that call it change: `helper/catalog.js`, `components/CartSection.jsx`, `components/ShopSection.jsx`, `components/WishListSection.jsx`, `components/ProductDetailsView.jsx`. In the static mode other currencies are shown as "approximate" by converting with a small fixed table; with the API, the server's price is shown as is.
4. **Constants out.** `helper/shop.js` loses `FREE_DELIVERY_FROM` (999), `DELIVERY_FEE` (49), `GST_RATE` (0.18) and the `DEMO_COUPONS` rupee text. Totals come from the cart quote of feature 03 and the checkout totals of feature 10. In static mode the same constants move into one `DEMO_RULES` object for `IN`. Files that print rupee text: `components/DeliveryOne.jsx`, `PromotionalThree.jsx`, `ShippingOne.jsx`, `ShippingTwo.jsx`, `ShippingThree.jsx`, `TopVendorsOne.jsx`, `VendorsList.jsx`, and "Hyderabad" in `ProductDetailsView.jsx` and `FooterOne.jsx`: texts take the amount from the shipping rule and the city from the viewer's country, or are removed.
5. **Selectors.** The headers keep dummy `selectedLanguage` and `selectedCurrency` state (`components/HeaderOne.jsx`, and the same in `HeaderTwo.jsx`, `HeaderThree.jsx`). They become `components/LocaleSwitcher.jsx` (new), filled from `/api/config` (`currencies`, `locales`), writing `PUT /api/users/me/preferences` when signed in and `localStorage` otherwise. Language and currency names come from `Intl.DisplayNames`.
6. **Language and RTL.** `<html lang>` and `dir` follow the locale (`ar`, `he`, `fa`, `ur` give `rtl`). `public/index.html` loads `assets/css/bootstrap.min.css`; add `bootstrap.rtl.min.css` (shipped inside the installed `bootstrap` 5.3.9 package under `dist/css/`) as `public/assets/css/bootstrap.rtl.min.css` and swap the `<link>` when `dir` is `rtl`. UI text goes through `i18next` 27.2.10 and `react-i18next` 18.0.3 (current on the npm registry, 2026-12-03; peer dependency `react >= 18` is met by React 18.2; both declare Node >= 22 for their own tooling, which the Node 22 build here satisfies). Plural and number rules use the browser's `Intl.PluralRules`. Translations start with `en` and one more language; the rest are content work.
7. **Consent banner.** `components/ConsentBanner.jsx` (new) reads `__Host-consent` with `document.cookie`, shows when it is missing or its `v` differs from `consentPolicyVersion` in the config, and calls `POST /api/consent`. "Reject all" and "Accept all" have equal weight. The footer link "Privacy choices" reopens it.
8. **Checkout form.** The address form of `components/Checkout.jsx` (today a placeholder with "United states (US)") gets country (from `/api/config`), region and postal code with `postalCodeRegex`, and a phone field; server errors from `details.fields` are shown per field. The wiring to the API belongs to feature 10's frontend issue.
9. **Tests.** Existing: `helper/shop.test.js` (cart totals and the coupon box: these keep passing with the model change because the tests use whole-rupee fixtures; the fixture helper multiplies by 100), `helper/catalog-data.test.js` (static data checks, unchanged), `App.test.js` (stubs `fetch` with `[]`: `ConfigProvider` must tolerate a non-object reply and fall back to the built-in `en`/`INR` config). New: `money.test.js` (the four formats above), `config.test.js`, `ConsentBanner.test.js`, `LocaleSwitcher.test.js`.

### 5.13 Placement in the process

`init_viewer`, `init_consent` and the config blueprint register in `create_app` in that order (viewer first, because `post_consent` reads `g.viewer`). The `/api/config`, `/api/consent` and `/api/payments/webhook/*` routes get their own rate-limit rules (feature 12). The webhook route is excluded from the session and CSRF middleware.

## 6. Consistency, concurrency and failure modes

| Situation | Behaviour |
|-----------|-----------|
| ECB unreachable, slow or returns bad XML | `fx-sync` fails after a 10 s timeout, `fx_sync_runs_total{result="error"}` increases, the old rates stay. Currencies disappear 72 hours after the last good sync, not before. The job retries on the next run (daily; run it hourly if you want a faster recovery: `concurrencyPolicy: Forbid` makes that safe) |
| Valkey write fails after the PostgreSQL commit | The job exits non-zero. `fx_rates` is ahead of `fx:rates` until the next run. The API only reads Valkey, so shoppers see the old rates, which is consistent |
| Two `fx-sync` jobs at once | Forbidden by `concurrencyPolicy`. If it happened, both write the same feed: last `RENAME` wins, no mixed hash |
| `ref-sync` has not run, or a key is missing | The reader treats a missing document as `{}`. With no currencies, `offered` is empty and the API falls back to the catalog currency; `/readyz` reports `ref_data` failing |
| Pods disagree for up to 5 min + 60 s after a tax or shipping edit | Accepted. A checkout stores the tax it used on the order, so nothing is recomputed later |
| Currency becomes not offered with carts open in it | Re-quote fails: `422 currency_unavailable`; the SPA offers the cart in another currency. Price locks are dropped on a currency change (feature 03) |
| Country disabled while an order is `pending` | The order keeps its reservation and can still be paid: tax and totals were fixed at start. New checkouts for that country fail with `422 country_not_supported` |
| Consent cookie cleared or blocked | Default is "no consent". Nothing is collected, and the banner shows again |
| Consent withdrawn while a request is in flight | `forget_viewer` runs immediately and again 60 s later (`jobs:delayed`), which closes the window of one slow request |
| Two `POST /api/consent` at once | Both append rows. The latest `id` wins in the reading query (`DISTINCT ON ... ORDER BY id DESC`); the cookie holds the last response the browser stored |
| Process dies between the deletion commit and the Valkey cleanup | The outbox row is already committed; the `privacy` consumer runs it later. Sessions were revoked in the request itself. Every cleanup step is idempotent (second run deletes nothing) |
| A write races the cleanup (for example a late `user_history` write after deletion) | The 60 s retry is for consent. For deletion the `privacy` consumer deletes again after 60 s through `jobs:delayed` (`forget_user` is idempotent) |
| Export job fails | Retried by the queue up to 5 times, then `jobs:export:dead`; the lock expires after 15 minutes; the shopper can ask again |
| Export URL leaks | It is a bearer link valid 24 hours for one file. The notification stream is per user and only the session owner reads it. Not for shared computers: say so on the page |
| Backup restore after a deletion | PostgreSQL returns the person. Mitigation (not built): keep an append-only erasure log (`userId`, time) in a separate S3 object that backups do not cover, and replay it right after any restore. Recorded in section 11 |

## 7. Security

- **Origin trust.** `CloudFront-Viewer-Country` is believed only with a valid `X-Origin-Verify` (constant-time compare with `ORIGIN_VERIFY_SECRET`, ADR 0011). Otherwise a client could pick its country, which sets currency and locale defaults. Country does not set tax: tax comes from the shipping address.
- **Inputs.** Currency, country, locale and timezone are checked against the enabled sets or `zoneinfo` before use (`../etc/passwd` is rejected as a timezone). Invalid `X-Currency` is ignored, not echoed. Preferences use `extra`-key rejection.
- **XML.** The ECB feed is parsed with `defusedxml` 0.7.1 (a DOCTYPE with an entity is refused), fetched over HTTPS with a timeout and a size cap, and its rates must be finite and positive.
- **Webhook.** HMAC-SHA256, constant-time compare, 300-second window, raw bytes. No card data, no wallet IDs.
- **Deletion.** Re-authentication with the password (bcrypt, 72-byte rule from conventions section 8), CSRF, rate limit. The anonymised password hash is a well-formed `$2b$12$0000...` that no password matches; the account also cannot log in because its status is `deleted`.
- **Export.** The bucket is private; objects are reachable only by presigned URL; the URL carries `attachment` disposition; objects expire after 7 days. The export contains personal data, so the notification payload with the URL is excluded from logs (the redaction list of feature 09 covers `url` fields named `*Url` in notification payloads: add `payload.url`).
- **Consent cookie** is readable by scripts by design. It contains no identifier.
- **Logs.** Truncated IPs only; `emailHash` instead of e-mail; no phone numbers or addresses. See 5.11.
- **Data residency.** v1 runs in one region (ADR 0016 section 8). EU and UK personal data stored in `us-east-1` needs a transfer mechanism in the operator's privacy policy. The code does nothing about this: it is a legal and operations item.
- **Reference data in Valkey.** Written only by the `worker` role (CronJobs). The `app-api` role already has `~*` and reads them (00-platform section 7); no ACL change.

## 8. Observability

- Metrics: `fx_rates_age_seconds`, `fx_sync_runs_total{result}`, `ref_sync_runs_total{result}`, `config_requests_total{status}`, `viewer_currency_total{currency}` (resolved currency, bounded by the enabled set), `consent_posts_total{analytics,personalization,marketing}` (label values `0` or `1`), `consent_withdrawals_total{purpose}`, `export_jobs_total{result}`, `account_deletions_total{result}`, `pii_purge_rows_total{table}`, `payment_webhooks_total{provider,result}`.
- Log events: `fx.sync.ok` (`written`, `asOf`), `fx.sync.failed` (`reason`), `ref.sync.ok`, `consent.recorded` (`recorded`), `privacy.export.ready` (`userId`, `bytes`), `privacy.delete.done` (`userId`, `stateKeys`, `cacheKeys`), `privacy.pii_purge` (rows per statement), `payment.webhook.rejected` (`provider`, `reason`). None carries a name, e-mail, address, phone or full IP.
- Trace spans: `fx.sync`, `ref.sync`, `viewer.resolve`, `privacy.build_export`, `privacy.anonymise`, `privacy.purge_valkey`.
- Alerts: `fx_rates_age_seconds` as in 5.2; `ref_sync_runs_total{result="error"}` for 2 consecutive runs; `export_jobs_total{result="error"}` rate above 0 for 15 minutes.

## 9. Test plan (TDD)

Tests in the order they should be written. The names are the ones run for this design. Environment: Python 3.12 venv with the packages of section 12 (the project itself uses 3.14), PostgreSQL 18.7 database `global_e`, Valkey 9.2.0 on port 6416, FalkorDB 6.2.1, RustFS 1.0.7, OpenSearch 3.10.1. Result: 108 tests passed.

1. Unit, issue 17/02 (`test_money.py`): `test_inr_899_to_jpy_and_usd`, `test_round_trip_is_lossy`, `test_kwd_has_three_decimals`, `test_half_up_not_bankers`, `test_unknown_currency`, `test_money_rejects_negative_float_bool`, Hypothesis `test_same_currency_is_identity`, `test_conversion_is_non_negative_int`, `test_conversion_is_monotonic`, `test_tax_never_exceeds_base`, `test_inclusive_tax_is_close_to_exact`, `test_tax_is_monotonic_in_base`, `test_discount_bounds`, `test_tax_examples`, `test_price_for_viewer_converts_and_honours_overrides`, `test_bid_micro_eur_ranks_across_currencies`.
2. Unit, 17/02 (`test_fx.py`): `test_parse_real_feed` (the saved ECB file), `test_fetch_rejects_old_feed`, `test_parse_rejects_bad_feeds` (6 cases), `test_staleness_rule`.
3. Integration, 17/02 (`test_fx_sync.py`): `test_sync_writes_pg_and_valkey_and_keeps_aed_without_rate` (second run is idempotent).
4. Integration, 17/01 (`test_config.py`): `test_config_contract` (currency list, JPY exponent 0, US not listed, `fxAsOf`, `ETag` and `304`).
5. Contract, 17/03 (`test_viewer.py`): `test_anonymous_without_signals_gets_defaults`, `test_cloudfront_country_is_ignored_without_origin_verify`, `test_explicit_currency_wins_and_invalid_is_skipped`, `test_user_country_beats_viewer_country_and_sets_locale_currency`, `test_accept_language_matching`, `test_accept_language_header_in_request`, `test_preferences_require_login`, `test_put_preferences_validates_against_enabled_sets`.
6. Integration, 17/04 (`test_tax_shipping.py`): six `test_orders_pass_the_schema_check` cases, `test_check_rejects_exclusive_order_that_forgot_the_tax`, `test_region_fallback_and_unsupported`, `test_shipping_fee_boundaries_and_conversion`.
7. Unit and contract, 17/05 (`test_payments.py`): `test_methods_by_country_and_currency`, `test_tokens_choose_outcome_and_3ds_flow`, `test_webhook_signature_rules`, `test_refund_is_idempotent_and_validates_input`, `test_webhook_route_uses_raw_body_and_returns_401_on_bad_signature`.
8. Unit, 17/10 (`test_address_validation.py`): `test_valid` (11 cases), `test_invalid` (15 cases).
9. Unit, 17/11 (`test_logprivacy.py`): `test_truncate_ip` (13 cases), `test_ipv4_property`, `test_ipv6_property`, `test_event_and_forwarded_for`, `test_logging_filter`.
10. Integration, 17/07 (`test_consent.py`): `test_cookie_round_trip_and_garbage`, `test_default_is_no_consent_and_unknown_purpose_raises`, `test_post_sets_cookie_and_records_events`, `test_withdraw_is_recorded_and_cookie_flips`, `test_stale_policy_version_cookie_counts_as_no_consent`, `test_validation`, `test_g_consent_is_set_on_every_request`, `test_withdrawing_personalization_forgets_now_and_in_60_seconds`, `test_allows_accepts_request_or_consent_snapshot`, `test_login_writes_user_rows_from_the_cookie`.
11. Integration, 17/08 (`test_privacy.py`): `test_export_contains_the_users_data_and_no_password_hash`, `test_export_job_uploads_and_presigned_url_downloads`, `test_account_deletion_anonymises_and_keeps_orders`, `test_vendor_or_admin_cannot_self_delete`, `test_valkey_and_graph_cleanup`, `test_pii_purge_nulls_personal_fields_of_old_orders_only`.
12. Calibration, 17/06: run `calibrate_embeddings.py` on `queries.jsonl` (section 5.6). Not a pass/fail unit test until the team sets its gates.
13. Frontend, 17/09: `money.test.js`, `config.test.js`, `ConsentBanner.test.js`, `LocaleSwitcher.test.js`, and the three existing suites stay green.

Not yet written: the Flask views for export and deletion (`POST /api/users/me/export`, `DELETE /api/users/me`) and the `privacy` consumer loop; their service functions are what the tests above exercise. The issues list the HTTP-level tests.

## 10. Issue breakdown

Drafts in [`docs/issues/17-global-commerce/`](../../issues/17-global-commerce/):

| Draft | Milestone |
|-------|-----------|
| [01-reference-data-and-config](../../issues/17-global-commerce/01-reference-data-and-config.md) | M1 |
| [02-money-and-fx](../../issues/17-global-commerce/02-money-and-fx.md) | M1 |
| [03-viewer-context](../../issues/17-global-commerce/03-viewer-context.md) | M1 |
| [04-tax-and-shipping](../../issues/17-global-commerce/04-tax-and-shipping.md) | M1 |
| [10-address-validation](../../issues/17-global-commerce/10-address-validation.md) | M1 |
| [07-consent](../../issues/17-global-commerce/07-consent.md) | M2 |
| [11-log-privacy](../../issues/17-global-commerce/11-log-privacy.md) | M2 |
| [06-embedding-calibration](../../issues/17-global-commerce/06-embedding-calibration.md) | M3 |
| [09-frontend-global](../../issues/17-global-commerce/09-frontend-global.md) | M3 |
| [05-payment-provider](../../issues/17-global-commerce/05-payment-provider.md) | M4 |
| [08-export-and-delete](../../issues/17-global-commerce/08-export-and-delete.md) | M5 |

## 11. Open questions

1. **English quality after the model switch.** On the 8-query English set the multilingual MiniLM has R@1 0.38 against 0.88 for the English model; the mpnet multilingual model gets 0.75 at 768 dimensions and 3.4 times the latency (5.6). Decide after running the harness on a real set: stay with MiniLM (384 dimensions, cheapest), or move to mpnet (changes `DIM` to 768 and the index name, ADR 0007).
2. **Export is a `POST` with CSRF.** A job-starting `GET` could be triggered by a cross-site link (`SameSite=Lax` sends the cookie on top-level navigation), so it is a `POST` that needs `X-CSRF-Token`, like every unsafe method (conventions section 8). Decided; the lock `lock:job:export:<userId>` still limits it to one job at a time.
3. **Registry and shared-file changes** this feature needs: `fx:rates` gets a second metadata field `__synced` and a build key `fx:rates:new`; consumer group `privacy` on `events:user` with `dedupe:privacy:<outboxId>`; `lock:job:export:<userId>` as an in-flight marker; `phonenumbers` 9.0.44 and `defusedxml` 0.7.1 in the version table; feature 09's retention text says 14 days against 30 here; the delayed-job entry format `{"queue", "type", "payload", "attempt"}` must match 00-platform's scheduler loop.
4. **Erasure from backups** (6). Build the replay log, or document that deleted people reappear in restored data until the deletion is run again.
5. **US sales tax.** Needs a provider (Stripe Tax, TaxJar). The `TaxProvider` interface is the seam; US stays disabled until then.
6. **Cross-border shipping** and vendor-priced currencies stay in the backlog (feature 16).
7. **VAT One-Stop-Shop and reverse charge** for sellers above the EU threshold: not modelled.
8. **`marketing` purpose**: gates the newsletter ([feature 29](29-newsletter-contact.md): subscribe refuses without it with `409 marketing_consent_required`; withdrawal unsubscribes the signed-in user). The export also lists reviews, wishlist and alerts (22, 23), invoices (27), seller applications, newsletter and contact messages (28, 29); account deletion keeps invoices for `ORDER_RETENTION_YEARS` and deletes `email_messages` rows of the user (25).
9. **Weekend and holiday FX.** The 72-hour rule is measured from the sync time (5.2). If a deployment needs the feed's own date to count, raise `FX_MAX_AGE_HOURS` to 120.
10. **Translations of the UI** beyond `en` and one more language are content work, not engineering.

## 12. Packages used and verified

Verified against PyPI JSON or `pip` on 2026-12-03 for this design: `Flask` 3.1.3, `phonenumbers` 9.0.44, `hypothesis` 6.170.27, `pytest` 9.2.0, `psycopg[binary]` 3.3.9, `valkey-glide-sync` 2.6.0 (import `glide_sync`), `babel` 2.19.0, `defusedxml` 0.7.1, `boto3` 1.44.15, `falkordb` 1.8.2, `fastembed` 0.9.1, `numpy` 2.5.5. The tests ran on Python 3.12, because that is what the machine has; the project target is Python 3.14 (`uuid.uuid7()` in the export job is 3.14 only: the test uses a `uuid4` fallback). Frontend packages: `i18next` 27.2.10 and `react-i18next` 18.0.3 (`registry.npmjs.org`, `npm view` did not answer on this machine).
