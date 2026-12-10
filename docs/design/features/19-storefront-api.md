# 19. Storefront on the API: replace the browser mocks

> Not a HACKATHON.md challenge: connects the React storefront to the backend. Depends on: 01-auth, 02-catalog, 03-cart-coupons, 04-trending, 06-full-text-search, 10-checkout, 11-delivery, 17-global-commerce (09 storefront money and config).

## 1. Goal and scope

The storefront (`frontend/`, Vite 8 + React 18, Vitest) currently simulates the backend in the browser so the demo works without servers:

| Mock (file) | What it simulates | Replaced by |
|-------------|-------------------|-------------|
| `helper/catalog.js` reads `public/data/catalog/*.json` | Catalog, categories, vendors | `GET /api/products`, `/api/categories`, `/api/vendors/:id/products` (feature 02) |
| `helper/shop.js` (`valkey-shop:v1`) | Cart, coupon `VALKEY10`, totals with fixed GST and delivery fee | `/api/cart*` (feature 03), tax and shipping from the API (17/04) |
| `helper/auth.js` (`valkey-shop:users:v1`, PBKDF2 in the browser) | Register, log in, lockout, sessions | `/api/auth/*` (feature 01) |
| `helper/orders.js` (`valkey-shop:accounts:v2`) | Profile, addresses, orders, order status from the clock | `/api/users/me*`, `/api/checkout/*`, `/api/orders*` (features 01, 10) |
| `components/OrderTracking.jsx` (car moved by a timer) | Live delivery tracking | `GET /api/delivery/:trackingId` and the SSE stream `/api/delivery/:trackingId/track` (feature 11) |
| `helper/leaderboard.js` (sorted sets simulated in memory) | Trending leaderboard | `GET /api/trending?window=1h|6h|24h`, `POST /api/events/view` (feature 04) |
| Header search box (no-op) | Search | `/api/search`, `/api/search/suggest` (feature 06) |

Each mock stays as the **offline mode** for the static CloudFront demo: `VITE_API_MODE=mock` keeps today's behaviour; `VITE_API_MODE=api` (default in development with the backend) uses the API. Both modes run the same component tests.

Out of scope: vendor and admin UIs, the agentic search UI (feature 14), payment provider widgets (17/05 returns a redirect URL the page follows).

## 2. Requirements traceability

| Requirement | Where | Test |
|-------------|-------|------|
| One HTTP client with credentials, CSRF and error mapping | `src/api/client.js` | `client.test.js` |
| No secrets or tokens in `localStorage` in API mode | Session is the `__Host-session` cookie; CSRF token in memory | `test_api_mode_stores_no_session_in_storage` |
| Mock and API modes behave the same for components | Adapter interface per domain (`auth`, `cart`, `orders`, `delivery`, `trending`, `catalog`) | `*.contract.test.js` run against both adapters |
| Prices come from the API with currency | `formatMoney({amount, currency})` (17/09) | `CartSection.test.jsx` |
| Live tracking without polling | `EventSource` on `/api/delivery/:id/track` with reconnect | `OrderTracking.test.jsx` |
| Trending updates as events arrive | Poll `/api/trending` every 10 s (response cache 10 s, feature 04) | `TrendingLeaderboard.test.jsx` |

## 3. Data model

No PostgreSQL or Valkey changes. The browser keeps only non-secret UI state in `localStorage`: chosen currency and language, the guest cart ID (until 03/04 merges it), and the mock-mode data.

## 4. API

Uses the endpoints of features 01, 02, 03, 04, 06, 10 and 11 unchanged. Development proxy in `vite.config.js`: `/api` → `http://127.0.0.1:8000` (Flask), so cookies are same-origin. In AWS, CloudFront routes `/api/*` to the backend (15-ci-cd/03).

## 5. Flows

```mermaid
sequenceDiagram
  participant P as React page
  participant C as api/client.js
  participant A as Flask api
  P->>C: cart.addItem(productId, 1)
  C->>A: POST /api/cart/items with X-CSRF-Token and cookie
  A-->>C: 200 cart with amount and currency
  C-->>P: cart
  Note over C,A: 401 clears the in-memory user and routes to /account?next=
```

## 6. Failure modes

| Failure | Behaviour |
|---------|-----------|
| API unreachable | Banner "We can't reach the shop right now"; cart and checkout buttons disabled; catalog falls back to the static JSON |
| `401` on a protected page | Same redirect as the mock: `/account?next=<path>` (`safeNext` allows same-site paths only) |
| `429` | Show `Retry-After` seconds on the form |
| SSE drops | `EventSource` reconnects with `Last-Event-ID`; after 3 failures the page polls `GET /api/delivery/:id` every 15 s |

## 7. Security

- `credentials: 'same-origin'`; never `include` to other origins. CSRF token from the login or `/api/auth/me` response, kept in memory only, sent as `X-CSRF-Token` on unsafe methods.
- The CloudFront CSP keeps `connect-src 'self'` (API and SSE are same-origin under `/api/*`).
- No eval: the production CSP has no `'unsafe-eval'` (a past crash came from `new Function`); CI greps the bundle for `new Function`.

## 8. Observability

The client sends `X-Trace-Id` when it has one from a previous response and logs failed calls with the trace ID to the console in development.

## 9. Test plan (TDD)

1. `client.test.js`: JSON errors become `ApiError {status, error, message, details}`; unsafe methods carry `X-CSRF-Token`; `401` triggers the sign-in redirect hook; `429` exposes `retryAfter`.
2. Contract tests per adapter (`auth.contract.test.js`, `cart.contract.test.js`, ...) written once and run against the mock adapter and against the API adapter with `fetch` stubbed by recorded responses from the backend's contract tests.
3. Component tests switch adapters with a provider; no component imports a mock directly.
4. End-to-end (Playwright, CI job with the Docker Compose stack): register → add to cart → checkout → order visible → tracking shows a moving marker → sign out.

## 10. Issue breakdown

- [`19-storefront-api/01`](../../issues/19-storefront-api/01-api-client-and-auth.md) API client, adapters and sign-in
- [`19-storefront-api/02`](../../issues/19-storefront-api/02-catalog-and-search.md) Catalog and search from the API
- [`19-storefront-api/03`](../../issues/19-storefront-api/03-cart-and-coupons.md) Cart and coupons
- [`19-storefront-api/04`](../../issues/19-storefront-api/04-checkout-orders-profile.md) Checkout, orders and profile
- [`19-storefront-api/05`](../../issues/19-storefront-api/05-delivery-tracking-sse.md) Live delivery tracking over SSE
- [`19-storefront-api/06`](../../issues/19-storefront-api/06-trending-and-e2e.md) Trending leaderboard and the end-to-end test

## 11. Open questions

None.
