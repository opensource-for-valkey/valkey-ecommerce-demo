---
title: "[Global] Launch configuration: EUR, USD, MXN, INR, JPY; English and Spanish; machine-translated Spanish content"
labels: [backend, feature:global-commerce, i18n, tdd]
milestone: "M3 Search and discovery"
depends_on: ["17-global-commerce/01-reference-data-and-config", "17-global-commerce/02-money-and-fx", "02-catalog/04-product-writes", "06-full-text-search/07-language-indexes"]
estimate: 4
start: 2027-03-22
due: 2027-03-25
---
## Context

[ADR 0016, "Launch configuration"](../../design/adr/0016-global-commerce.md). Launch currencies EUR, USD, MXN, INR, JPY. Launch countries IN, DE, FR, JP, MX. Languages: English (primary) and Spanish. Everything except the Spanish content is data already in `reference-data.sql` and `.env`; this issue adds the Spanish content pipeline and checks the whole configuration end to end.

## Tests to write first (red)

- [ ] `test_launch_reference_data`: `reference-data.sql` gives exactly the enabled currencies `EUR, INR, JPY, MXN, USD` and the enabled countries `DE, FR, IN, JP, MX`; every enabled country has a `tax_rates` row (region `''`) and a `shipping_rates` row; every enabled country's default currency is enabled; every enabled currency has an `fx_rates` row.
- [ ] `test_fx_sync_covers_launch_currencies`: the ECB parser returns a rate for each of the five currencies (MXN is in the feed; a currency missing from the feed fails the sync with a clear message).
- [ ] `test_locale_resolution_launch`: `Accept-Language: es-MX,es;q=0.9` gives `es`; `de-DE` gives `en` (German is not enabled); `?locale=es` wins over the header.
- [ ] `test_mx_checkout_totals`: an order shipped to MX in MXN uses IVA 16% inclusive (`tax_amount = (base*1600 + 5800)//11600`), and the order satisfies the `orders` CHECK.
- [ ] `test_machine_translation_job`: with a scripted `FakeLLM`, `jobs:translate` writes a `product_translations` row (`locale = 'es'`, `machine_translated = true`) and a `category_translations` row; a second run changes nothing (idempotent on `(product_id, locale)` unless the English text changed).
- [ ] `test_translation_output_is_validated`: output that is empty, longer than 4x the input, or contains markup or a prompt-injection marker is rejected and the product keeps no `es` row (the API falls back to English).
- [ ] `test_reviewed_translation_is_not_overwritten`: a row with `machine_translated = false` is never replaced by the job.
- [ ] `test_spanish_search_launch`: after seeding, `idx:products_es` finds a product by its Spanish name, with and without accents (`camara` and `cámara`).
- [ ] `test_api_marks_machine_translation`: product detail in `es` returns `"translation": {"locale": "es", "machine": true}` for a machine row and `false` after review.

## Implementation (green)

- [ ] `clients/llm.py`: OpenAI-compatible chat client (`LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, timeouts); feature 14 reuses it.
- [ ] `jobs:translate` handler: prompt that treats product text as data, asks for JSON `{name, shortDescription, description, features[]}`, validates with Pydantic, writes through the catalog write service (outbox event, so the projector builds `product_i18n` and the Spanish search document).
- [ ] `flask translate backfill --locale es [--limit N]` enqueues jobs for products and categories without an `es` row.
- [ ] Admin endpoint `POST /api/admin/translations/<productId>/<locale>/approve` sets `machine_translated = false`.
- [ ] `.env.example`: `ENABLED_LOCALES=en,es`, `SEARCH_LANGUAGES=en,es`, `DEFAULT_LOCALE=en`, `DEFAULT_CURRENCY=USD`, `REPORTING_CURRENCY=EUR`.

## Acceptance criteria

- [ ] A fresh dev stack serves the seed catalog in English and Spanish, prices in all five currencies, and checkout for IN, DE, FR, JP and MX.
- [ ] 408 products and 48 categories have a Spanish row, each marked machine translated, and the review state is visible to an admin.
- [ ] A product with no Spanish row is shown in English, never blank.

## Out of scope

Human review of the translations (a content task); more languages (add the locale, the index and a translation run); dialect variants (`es-ES` versus `es-MX`).
