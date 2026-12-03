# ADR 0016: Global commerce: currencies, tax, languages, addresses, privacy

- Status: accepted (supersedes the money and tax parts of ADR 0013)
- Date: 2026-12-02

## Context

The first version of this design assumed India: prices in whole rupees, 18% GST included, `+91` phones, Hyderabad warehouses, UPI, English search. The shop has to work for shoppers anywhere: many currencies with different decimal places, tax rules that differ by country, many languages and scripts, address formats that differ, card rules such as 3-D Secure, and privacy laws (GDPR, UK GDPR, CCPA, India DPDP, Brazil LGPD) that restrict tracking.

This ADR makes those things **data and configuration**, not code, and states what v1 does and does not cover.

## Decisions

### 1. Money: integer minor units plus a currency, everywhere

- Every amount is an integer in the **minor unit** of its currency (`amount` 89900 with `currency` "INR" is ₹899.00; ¥1,560 is `1560` JPY; 12.345 KWD is `12345`). The exponent comes from `shop.currencies.exponent` (ISO 4217: JPY 0, USD 2, KWD 3; checked with Babel 2.19.0).
- API JSON carries the pair: `{"amount": 89900, "currency": "INR"}`. Integers stay below JavaScript's 2^53 limit.
- Every table with an amount has a `currency` column that references `currencies`. There is no default currency in any column.
- **Conversion is lossy and one way.** Converting INR 899.00 to EUR and back gave INR 899.46. So an order stores the converted unit prices it charged, and nothing ever converts back. Line totals are unit price × quantity; never convert a line total.
- This changes HACKATHON.md's contracts, where `89999` meant ₹89,999. The reference backend returns `8999900` with `"currency": "INR"`, which is also what HACKATHON.md's own "price in paise" comment shows. The static catalog JSON in `frontend/public/data/catalog/` keeps whole rupees until the storefront reads the API (issue 17/09).

### 2. Viewer context

Each request resolves `Context(country, currency, locale, timezone)` in `platform/viewer.py`:

| Field | Order of precedence |
|-------|---------------------|
| currency | `X-Currency` header or `?currency=` (must be enabled) → `users.currency` → default currency of the country → `DEFAULT_CURRENCY` (setting, default `USD`) |
| country | signed-in user's `users.country` → `CloudFront-Viewer-Country` (trusted only when the request carries a valid `X-Origin-Verify`, ADR 0011) → none |
| locale | `?locale=` → `users.locale` → best match of `Accept-Language` against `ENABLED_LOCALES` → country default locale → `DEFAULT_LOCALE` (`en`) |
| timezone | `users.timezone` → none (times are UTC in the API; the client formats them) |

Responses carry `Content-Language` and `Vary: Accept-Language, X-Currency`. Keys of the HTTP response cache (`cache:v1:...`) include currency, locale and country.

### 3. Prices

- A product has one **base price** in its `currency`. In v1 every product's base currency equals `CATALOG_CURRENCY` (a setting; `INR` for the seed catalog), which keeps price sorting and filtering in the search index meaningful. A vendor who prices in another base currency is future work (issue 16/backlog).
- `product_prices` can hold an **explicit price** in another currency. Otherwise the price is the base price converted with `fx:rates` (Valkey hash) at request time and rounded half up to the target minor unit. No charm pricing in v1.
- Search price filters convert the bounds into the catalog currency (round the lower bound down and the upper bound up), so a displayed override price can differ slightly from the converted price the filter used. The UI says "prices approximate in your currency" for filtered listings only.
- A cart has one currency, set when the first item is added. If the shopper changes currency, the cart is re-quoted and price locks are dropped.
- FX rates: table `fx_rates` (pivot **EUR**, `per_pivot`), refreshed daily by the `fx-sync` CronJob through an `FxProvider` interface. The default adapter reads the ECB reference rates (`eurofxref-daily.xml`: EUR base, about 30 currencies including USD, GBP, INR, JPY; it has no AED or SAR, so those currencies stay disabled until another provider fills them). Rates are copied to `fx:rates` in Valkey. A currency is not offered when the last **successful sync** is older than `FX_MAX_AGE_HOURS` (72). Age is measured from the sync, not the feed date: the ECB publishes on working days, so the feed date of a Friday is about 87 hours old on Monday morning and would wrongly drop every non-catalog currency.

Conversion, as implemented and tested:

```python
from decimal import Decimal, ROUND_HALF_UP

def convert(amount: int, frm: str, to: str, per_pivot: dict[str, Decimal], exp: dict[str, int]) -> int:
    major = Decimal(amount) / Decimal(10) ** exp[frm]
    out = major / per_pivot[frm] * per_pivot[to] * Decimal(10) ** exp[to]
    return int(out.quantize(Decimal(1), rounding=ROUND_HALF_UP))
```

With the 2026-12-02 ECB rates: INR 899.00 → JPY 1,560, → USD 9.67 (967 cents).

### 4. Tax

- Tax is **destination based**: the rate comes from `tax_rates` for the shipping address's `(country, region)`, falling back to `(country, '')`. A country with no row, or with `countries.enabled = false`, is not served: `422 country_not_supported`.
- Each row says whether prices **include** the tax (VAT/GST countries) or the tax is **added** at checkout (sales-tax countries). The listed price is the same number in both cases; only the label and the total differ.
- Taxable base = `subtotal - discount + shipping`. In basis points (`bps`), rounding half up:
  - inclusive: `tax = (base * bps + (10000 + bps) // 2) // (10000 + bps)`, already inside the total;
  - exclusive: `tax = (base * bps + 5000) // 10000`, added to the total.
- The order stores `tax_amount`, `tax_inclusive`, `tax_rate_bps`. The schema enforces `total = subtotal - discount + shipping + (tax if exclusive)`.
- Tax goes through a `TaxProvider` interface. v1 ships the table-based provider. **US sales tax** (state, county, city, product category) needs a provider such as Stripe Tax or TaxJar, so `US` is seeded disabled. Reverse charge for B2B, EU One-Stop-Shop and digital-goods rules are out of scope.
- The rates in `reference-data.sql` are demo values. An operator must verify them.

### 5. Shipping fees and delivery

- `shipping_rates` gives a flat fee and a free-over threshold per destination country, in that country's currency. When the order currency differs, both are converted.
- Last-mile delivery by our own agents exists only inside **delivery zones** (`delivery_zones.country`), served from **warehouses in the same country** (`warehouses.country`). The nearest warehouse is chosen among warehouses in the destination country (alert if over 50 km). A country with no zone and warehouse has no checkout (`422 address_not_serviceable`). Cross-border and carrier shipping are out of scope for v1 (backlog).

### 6. Addresses and phone numbers

- Address fields: `recipient_name`, `line1`, `line2`, `city`, `region`, `postal_code`, `country`, optional `phone`. `region` and `postal_code` may be empty (not every country has them). Latitude and longitude are optional and needed only for last-mile delivery.
- Validation: country must be enabled; `postal_code` is checked against `countries.postal_code_regex` when present; phone numbers are parsed with `phonenumbers` 9.0.44 using the address country as the default region and stored as **E.164** (`^\+[1-9][0-9]{6,14}$`).
- Names are free Unicode text. `last_name` may be empty. Emails are compared lower-cased (internationalised domain names are stored as the user typed them, in NFC).

### 7. Languages and search

- Product text lives in `products` (language `default_locale`) and `product_translations`; categories in `category_translations`. The API picks the first of: exact locale, language only, `default_locale`.
- **Embeddings use a multilingual model**: `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (384 dimensions, so the index `DIM` does not change). Measured distance to the English query "wireless noise cancelling headphones": German translation 0.240, Chinese 0.308, French 0.253, Arabic 0.431, unrelated text ("garden hose 25 metres") 0.981. The English-only `all-MiniLM-L6-v2` scored the same translations at 0.92 to 1.10, no better than unrelated text, so it can't serve a global catalog. **Every distance threshold in the docs was measured with the English model and must be re-measured** (semantic cache radius `SEMCACHE_MAX_DISTANCE`, the similar-products cut-off); issue 17/06 has the calibration test.
- **Text search needs help for some scripts** (checked on Search 1.3.0):
  - There is no word segmentation for Chinese, Japanese or Korean. A document "无线蓝牙耳机 降噪" is indexed as the token `无线蓝牙耳机`, so the query `耳机` finds nothing.
  - There is no accent folding in an English index: `ecouteurs` does not find `écouteurs` (also not in a French index; `écouteur` does).
  - Fix: the search document carries folded copies, `nameFolded` and `descriptionFolded`: NFKD normalised, accents removed, lower-cased, and every run of CJK characters turned into **overlapping character bigrams** (`蓝牙耳机` becomes `蓝牙 牙耳 耳机`). The query builder applies the same transform to the user's query and searches the native and the folded field. Verified: `耳机`, `蓝牙耳机`, `イヤホン`, `이어폰`, `ecouteurs` and `Écouteurs` all find their document, and `garden` does not match them. A single CJK character matches nothing, so the minimum is two characters.
- One text index per language: `idx:products` is the default-locale index; each language in `SEARCH_LANGUAGES` adds `idx:products_<lang>` (`LANGUAGE` is per index in Search 1.3, 12 languages) over translated search documents. Semantic and hybrid search always use the one multilingual vector index. Languages outside the 12 get no stemming but still get folded matching. Search does not mix languages inside one query.
- Full-page translations of the UI are a frontend task (issue 17/09). Right-to-left languages need `dir="rtl"`.

### 8. Privacy and consent

- Purposes: `analytics`, `personalization`, `marketing`. **Everything except strictly necessary data is off until the visitor opts in**, in every country (one rule, the strictest common one). `POST /api/consent` records the choice in the cookie `__Host-consent` (readable by the frontend, `Secure; SameSite=Lax; Path=/`, 180 days) and, append-only, in `consent_events` with the policy version.
- Strictly necessary and always on: session, CSRF, the guest cart cookie `__Host-guest`, rate limiting, security logs.
- Without `personalization`: ads are contextual (page category and keywords) with no per-viewer frequency cap; recommendations use only non-personal data (trending, similar products, co-purchase); `user_history`, `user_affinity` and `session_history` are not written; `events:interaction` entries carry an empty `viewerId`, and trending counters still count. Without `analytics`: the active-user HyperLogLog and cart-abandonment metrics skip the viewer (they undercount; documented).
- **Access and deletion**: `POST /api/users/me/export` queues a job that writes a JSON file (profile, addresses, orders, consent history, notifications) to a private object `exports/<userId>/<uuidv7>.json` and notifies the user with a presigned URL valid for 24 hours. `DELETE /api/users/me` (password re-entry, CSRF) anonymises the account: status `deleted`, email replaced by `deleted-<uuid>@deleted.invalid`, names and phone cleared, addresses, preferences and notifications deleted, sessions revoked, Valkey keys of the user deleted, the FalkorDB `User` node removed with `DETACH DELETE`. Orders and payments stay for tax and accounting law, with their address snapshot, until the `pii-purge` CronJob nulls the personal fields after `ORDER_RETENTION_YEARS` (default 7).
- Logs: IP addresses are truncated (IPv4 to /24, IPv6 to /48) before they reach OpenSearch; OpenSearch indices live 30 days. Valkey keys with raw IPs (`rl:ip:...`) live at most 15 minutes.
- Data residency: v1 runs in one AWS region (us-east-1, because the CloudFront WAF lives there). Personal data of EU and UK residents is then stored in the United States, which needs a lawful transfer mechanism (the EU-US Data Privacy Framework or standard contractual clauses) in the operator's privacy policy. Choosing a different region is a CDK context value; a multi-region design is future work (ADR 0011).

### 9. Payments

- `PaymentProvider` interface: create a payment for an order in its currency, return its status (`pending`, `requires_action`, `captured`, `failed`), handle the provider webhook (`POST /api/payments/webhook/<provider>`, signature checked), refund. `requires_action` covers 3-D Secure / SCA (PSD2). `GET /api/checkout/payment-methods?country=&currency=` lists the methods the provider offers for that country and currency (card, wallets, UPI, iDEAL, SEPA and so on). `payments.method` is provider-defined text.
- Card data never reaches our servers: the provider's hosted fields or redirect collect it (PCI DSS SAQ A). v1 ships the `mock` provider; Stripe or Adyen adapters come later.

### 10. Reporting across currencies

Orders store `reporting_currency` and `reporting_total_amount` (converted with the rate in force at confirmation, `fx_as_of`), set in the confirm transaction. Revenue metrics, leaderboards and dashboards use `REPORTING_CURRENCY` (setting, default `EUR`, the pivot) and also a per-currency breakdown. Ads bill in the advertiser's currency; the daily roll-up keeps that currency.

### 11. Time

All times are UTC in PostgreSQL and the API. "Daily" counters (ad budgets, frequency caps, metrics) use the UTC date. Display time zones are a client concern (`users.timezone`).

## Launch configuration

Chosen by the owner on 2026-12-02. It is data (`reference-data.sql`, `.env`), so changing it needs no code:

| Setting | Launch value |
|---------|--------------|
| Currencies | EUR, USD, MXN, INR, JPY (EUR is the FX pivot and the reporting currency; USD is the default for unknown viewers; INR is the catalog currency of the seed) |
| Countries | IN, DE, FR, JP, MX (US needs a tax provider; GB is off because GBP is not a launch currency) |
| Languages | English (primary, default locale) and Spanish. `ENABLED_LOCALES=en,es`, `SEARCH_LANGUAGES=en,es` (`idx:products` for English, `idx:products_es` for Spanish) |
| Tax | IN GST 18%, DE VAT 19%, FR VAT 20%, JP 10%, MX IVA 16%, all inclusive (demo values to verify) |

A locale outside `ENABLED_LOCALES` is never offered: a German visitor gets English until German is enabled. Spanish content for 408 products and 48 categories is produced by a machine-translation job and marked `machine_translated` until reviewed (issue 17/12). In Mexico `es-MX` formats pesos as `$99.50`, which looks like dollars, so the storefront shows the currency code whenever the viewer's currency is not the locale's own.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Keep whole-rupee amounts and add a currency column | Wrong for yen (0 decimals), dinar (3 decimals) and every currency with cents. |
| One price per currency only (no conversion) | Every vendor would have to maintain a price list for every currency; conversion with explicit overrides covers both. |
| Convert at checkout only | The shopper would see a different price in the cart and at payment. |
| Always collect consent only in the EU | Consent rules differ per state and change; one strict rule is safer than a country table that goes stale. |
| `LANGUAGE`-specific analyzers for CJK | Search 1.3 has none; bigrams give substring search with no dictionary. |
| One index per language including vectors | Triples vector memory; a multilingual embedding makes one vector index enough. |

## Consequences

- Almost every feature document changes: money units, tax, shipping, addresses, coupons, ads, analytics, delivery scope, search documents, consent. The feature documents were updated in the same pass; section numbers in conventions mention this ADR.
- The seed catalog stays in INR (base currency) and is converted for other currencies. Prices that were ₹49 shipping and ₹999 free-over now live in `shipping_rates` (4900 and 99900 minor units).
- Existing GitHub issues were rewritten from the updated drafts (`scripts/create-issues.sh --relink`).
- New operating work: keep `fx-sync` healthy (alert when the last successful sync is older than 72 hours), keep `tax_rates` and `shipping_rates` correct, keep a privacy policy version.

```mermaid
flowchart LR
  REQ[Request] --> CTX[viewer context: country, currency, locale]
  CTX --> PRICE[price: override or converted base price]
  FX[(fx:rates, EUR pivot)] --> PRICE
  PRICE --> CART[cart in one currency]
  CART --> CHK[checkout]
  ADDR[address country + region] --> TAX[tax_rates: inclusive or added]
  ADDR --> SHIP[shipping_rates + zones + warehouses in country]
  CHK --> TAX
  CHK --> SHIP
  TAX --> ORD[order: amounts in minor units + tax fields]
  SHIP --> ORD
  ORD --> REP[reporting amount in REPORTING_CURRENCY]
```
