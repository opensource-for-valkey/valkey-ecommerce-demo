---
title: "[Global] Storefront: API prices with Intl, currency and language selectors, consent banner, RTL"
labels: [backend, frontend, feature:global, tdd]
milestone: "M3 Search and discovery"
depends_on: ["17-global-commerce/01-reference-data-and-config", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/07-consent", "02-catalog/02-catalog-read-api"]
estimate: 3
start: 2027-04-01
due: 2027-04-05
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.12. The storefront formats prices in whole rupees with a fixed `en-IN` formatter and has constants for delivery (`49`, `999`) and GST (`0.18`). It must show the API's `{amount, currency}`, let the shopper choose a currency and a language, ask for consent and support right-to-left languages. Baseline before this issue: the storefront runs on Vite 8 and Vitest; `npm test` passes (6 files, 27 tests) and `helper/currency.js` already converts the INR catalog to USD, EUR, MXN, INR and JPY with fixed demo rates. This issue replaces those rates with the API's prices.

## Tests to write first (red)

- [ ] `money.test.js`: `formatMoney({amount: 1560, currency: 'JPY'}, 'ja-JP', 0)` gives `￥1,560`; INR `89900` with exponent 2 and `en-IN` gives `₹899.00`; EUR `12999` in `de-DE` gives `129,99 €`; KWD `12345` with exponent 3 gives `12.345`; an exponent from the config overrides `Intl`'s own default.
- [ ] `config.test.js`: `ConfigProvider` fetches `/api/config` once, exposes currencies, locales and countries, persists the choice in `localStorage`, sends `X-Currency` and `Accept-Language` on API calls, and falls back to built-in `en`/`INR` when `fetch` returns a non-object (the existing `App.test.js` stubs it with `[]`).
- [ ] `LocaleSwitcher.test.js`: options come from `/api/config`; choosing a currency updates every price on the page; signed in, it calls `PUT /api/users/me/preferences`.
- [ ] `ConsentBanner.test.js`: shown when `__Host-consent` is missing or its `v` differs from `consentPolicyVersion`; hidden after a choice; "Reject all" and "Accept all" both call `POST /api/consent`; the footer link reopens it.
- [ ] `rtl.test.js`: locale `ar` sets `document.documentElement.dir = 'rtl'` and `lang = 'ar'` and swaps the stylesheet link to `bootstrap.rtl.min.css`; `de` sets `ltr`.
- [ ] `catalog.test.js`: the static catalog bridge multiplies whole rupees by 100 and the cart totals in `shop.test.js` still pass with minor units.
- [ ] Existing suites `App.test.js`, `helper/shop.test.js`, `helper/catalog-data.test.js` stay green.

## Implementation (green)

- [ ] New: `src/helper/money.js`, `src/helper/config.js`, `src/components/LocaleSwitcher.jsx`, `src/components/ConsentBanner.jsx`, `src/helper/i18n.js`, `public/assets/css/bootstrap.rtl.min.css` (copied from the installed `bootstrap` 5.3.9 `dist/css`).
- [ ] Changed: `src/index.js` (providers), `src/helper/catalog.js` (replace `formatPrice`, static bridge to minor units), `src/helper/shop.js` (remove `FREE_DELIVERY_FROM`, `DELIVERY_FEE`, `GST_RATE`; `DEMO_RULES` for static mode), `src/components/CartSection.jsx`, `ShopSection.jsx`, `WishListSection.jsx`, `ProductDetailsView.jsx` (use `formatMoney`), `HeaderOne.jsx`, `HeaderTwo.jsx`, `HeaderThree.jsx` (replace the dummy language and currency state), `DeliveryOne.jsx`, `PromotionalThree.jsx`, `ShippingOne.jsx`, `ShippingTwo.jsx`, `ShippingThree.jsx`, `TopVendorsOne.jsx`, `VendorsList.jsx`, `FooterOne.jsx` (no fixed rupee or Hyderabad text), `Checkout.jsx` (country, region, postal code, phone fields with `postalCodeRegex` and per-field server errors), `public/index.html` (stylesheet `id`).
- [ ] Packages (versions from the npm registry on 2026-12-03): `i18next` 27.2.10, `react-i18next` 18.0.3. Everything else is built in: `Intl.NumberFormat`, `Intl.DisplayNames`, `Intl.PluralRules`.
- [ ] Translations: `en` and one more language shipped; the rest are content work.

## Acceptance criteria

- [ ] No component formats a price with a fixed currency or a fixed locale.
- [ ] Switching currency or language updates the page without reload and survives a reload.
- [ ] The Jest suite passes and the new tests are included in it.
- [ ] With the API down, the static catalog still renders in INR.

## Notes

- Mexican Spanish formats pesos as `$99.50`, which reads as dollars. Whenever the viewer's currency is not the locale's own currency, show the ISO code (`MXN 99.50`, `Intl.NumberFormat` with `currencyDisplay: "code"`). Test with `es-MX` and USD, and `en-US` and MXN.
- Launch languages are English and Spanish; a machine-translated product shows a small "machine translation" label with a link to the English text.

## Out of scope

Wiring checkout to the API (feature 10 frontend issue), translating all UI text and the catalog, a currency-aware price filter UI (06/03), server-side rendering.
