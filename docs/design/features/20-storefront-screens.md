# 20. Storefront screens for the Valkey features

> Not a HACKATHON.md challenge: gives the shopper-facing features without a screen a place in the React storefront. Depends on: 00-platform (notifications SSE), 05-ads, 07-vector-search, 13-recommendations, 14-agentic-search, 17-global-commerce (09 money, config and consent banner), 19-storefront-api (API client, adapters, catalog and search, trending).

## 1. Goal and scope

Feature 19 connects the storefront to auth, catalog, keyword search (with facets and suggestions, 19/02), cart, checkout, orders, delivery tracking and trending. Five backend features still have no screen, so the demo can't show them:

| Feature | Today in `frontend/` | This feature adds |
|---------|----------------------|-------------------|
| 13 Recommendations | `RecommendedOne.jsx` and `RecentlyViewedOne.jsx` render fixed slices of the static catalog | Rails fed by `/api/recommendations/*`: "Recommended for you", "Recently viewed", "Trending for you", and "Similar products" on the product page |
| 05 Ads | Banners and promotional blocks with fixed catalog products | Sponsored slots on the home, category, search and product pages that select ads, report one impression when seen and one click when clicked |
| 07 Vector search | None | A "Smart search" mode on the search results page (`/api/search/semantic`) and "More like this" from a result (`/api/products/:id/similar`) |
| 14 Agentic search | None | A chat panel: conversation, product cards from the structured results, clarification options, thumbs up/down feedback |
| 00 Notifications | None | A header bell with unread count, live entries over `GET /api/stream/notifications`, mark-as-read |

Every screen works in both modes of feature 19: `VITE_API_MODE=api` uses the backend, `VITE_API_MODE=mock` keeps the static CloudFront demo working with a mock adapter that returns the same shapes.

Out of scope: vendor, seller and staff screens (ad creation and stats, analytics, observability) are a separate feature; search by image (07 returns `501`, so no camera button is shown); streaming agent answers (14 has none); push notifications outside an open tab (Web Push); new backend endpoints. Feature 19's search box, facets and suggestions are not repeated here.

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Recommendations visible on the home and product pages | `RecommendationRail` with `kind = personalized\|recentlyViewed\|trendingForYou\|similar` (section 5.1) | `RecommendationRail.test.jsx` |
| Recommendations follow consent: no personal data without `personalization` | The rail shows the server's `personalized` flag; without consent the API stores nothing, "Recently viewed" is `[]` and the rail is hidden; the browser keeps no viewing history of its own | `test_recently_viewed_hidden_without_consent` |
| One view event per product page | Rails never send events; `ProductDetailsView` keeps the single `POST /api/events/view` of 19/06 | `test_rails_send_no_view_events` |
| Degraded backend hides a rail instead of showing an error | `items: []` or `degraded: true` → the section is not rendered | `test_rail_hidden_when_degraded` |
| Sponsored placements are labelled | `AdSlot` renders "Sponsored" / "Patrocinado" in every slot | `AdSlot.test.jsx` |
| One impression per ad shown, only when seen | `IntersectionObserver`, at least 50% visible for 1 s, then one `POST /api/ads/:adId/impression` per token | `test_impression_sent_once_after_one_second_half_visible` |
| A click is charged once and only after an impression | Click waits for the impression request to finish; the response's `targetUrl` is followed only if it is a same-site path | `test_click_after_impression_and_same_site_only` |
| Frequency caps and budgets are the server's | The slot renders what `GET /api/ads` returns, including an empty list; the client never caches ads across page views | `test_slot_refetches_on_navigation` |
| Semantic search reachable from the results page | `?mode=semantic` toggle on `/shop?q=`; ranked shortlist, no paging | `SemanticResults.test.jsx` |
| Similar products from a semantic result | "More like this" → `/shop?similarTo=product:<uuid>` → `GET /api/products/:id/similar?sameCategory=false` | `test_more_like_this_lists_neighbours` |
| No search-by-image entry point while it returns `501` | No camera button; nothing calls `/api/search/by-image` | `test_no_ui_calls_by_image` |
| Agent chat with product cards, clarification and feedback | `AgentPanel` (section 5.3) | `AgentPanel.test.jsx` |
| LLM text never rendered as HTML | Text nodes only; no `dangerouslySetInnerHTML` in `components/agent/` (lint rule) | `test_agent_text_is_not_html` |
| Prices are the server's | Cards use `price` and, in the agent panel, `priceText` from the response; no client conversion in API mode | `test_agent_card_uses_price_text` |
| Live notifications without polling | `EventSource('/api/stream/notifications')` in one tab per browser (Web Locks), replay with `Last-Event-ID` | `NotificationBell.test.jsx`, `test_one_stream_per_browser` |
| Unread count and mark-as-read | `GET /api/notifications`, `POST /api/notifications/read` with the newest entry ID | `test_mark_read_clears_badge_in_all_tabs` |
| Shopper text in the launch languages | Strings in `src/i18n/{en,es}.json` (17/09) | `test_every_new_string_has_en_and_es` |

## 3. Data model

### PostgreSQL

None.

### Valkey

None written directly. The screens read keys only through the endpoints of features 00, 05, 07, 13 and 14 (for example `notifications:<userId>`, `ad_token:<nonce>`, `recs:feed:<viewerId>`, `conversation:<conversationId>`).

### Browser storage

No secrets, tokens or personal data beyond what 17/09 already keeps. No viewing history is kept in the browser: with `personalization` consent the server keeps it (`user_history`, `session_history`), without it nobody does.

| Key | Storage | Contents | Why |
|-----|---------|----------|-----|
| `valkey-shop:agent:v1` | `sessionStorage` | `{conversationId}` | Resume the chat after a reload in the same tab; the server checks the owner and expires it after 30 min |
| `valkey-shop:notifications` | `BroadcastChannel` (not stored) | `{type: "entry"\|"read", id}` | The tab holding the stream shares entries and read markers with the others |

Ad tokens are held in component state only, never stored.

## 4. API

Only existing endpoints. The adapters are `src/api/adapters/{mock,api}/{recs,ads,semantic,agent,notifications}.js`, each with a contract test run against both.

| Screen | Method and path | Owner | Used fields |
|--------|-----------------|-------|-------------|
| Recommended for you | `GET /api/recommendations/personalized?limit=12[&productId=][&categoryId=]` | 13/04 | `personalized`, `items[].{productId,name,slug,price,image,source}`, `degraded` |
| Recently viewed | `GET /api/recommendations/recently-viewed?limit=12` | 13/03 | `personalized`, `items[].inStock` |
| Trending for you | `GET /api/recommendations/trending-for-you?window=24h&limit=12` | 13/03 | `categories`, `items` |
| Similar products (product page) | `GET /api/recommendations/similar/:productId?limit=10` | 13/06 | `items[].source` (`copurchase` shown as "Bought together") |
| Sponsored slot | `GET /api/ads?context=home\|category\|product\|search&value=...&slots=1..3` | 05/03 | `ads[].{id,title,imageUrl,targetUrl,token}` |
| | `POST /api/ads/:adId/impression` `{token}` | 05/04 | `recorded` |
| | `POST /api/ads/:adId/click` `{token}` | 05/04 | `targetUrl`, `recorded`; `409 impression_required` |
| Smart search | `GET /api/search/semantic?q=&category=&minPrice=&maxPrice=&limit=20` | 07/02 | `mode`, `results[]`, `503 embedding_unavailable` |
| More like this | `GET /api/products/:id/similar?limit=12&sameCategory=false` | 07/03 | `items[]` with `distance` |
| Agent chat | `POST /api/agent/search` `{conversationId?, message}` | 14/03 | `conversationId`, `turnIndex`, `response`, `results[].{productId,name,price,priceText,reason}`, `followUp`, `clarification`, `cached`, `degraded` |
| | `GET /api/agent/conversation/:id` | 14/03 | `turns[]` |
| | `POST /api/agent/feedback` `{conversationId, turnIndex, rating, comment?}` | 14/05 | `204` |
| Notifications | `GET /api/stream/notifications` (SSE, realtime process) | 00/08 | `id`, `event: notification`, `data.{kind,payload,createdAt}` |
| | `GET /api/notifications?limit=20` | 00/08 | `items[]`, `unread`, `lastReadId` |
| | `POST /api/notifications/read` `{lastId}` | 00/08 | `204` |

The request and response bodies of `GET /api/notifications` and `POST /api/notifications/read` are listed in issue 00-platform/08 but not specified in feature 00. This feature assumes `GET` → `200 {"items": [{"id": "<streamEntryId or notification:<uuid>>", "kind", "payload", "createdAt"}], "unread": n, "lastReadId": "<entryId>|null"}` and `POST {"lastId": "<entryId>"}` → `204`; section 11 records the question.

Mock adapters return the same shapes: recommendations from the static catalog (popular per category, `personalized: false`, recently viewed empty); ads as an empty list (no house ads pretending to be sponsored, so nothing is reported); semantic search as the keyword match over the static catalog with `mode: "keyword"`; notifications from the order status changes `helper/orders.js` already simulates. The agent needs an LLM, so in mock mode the chat button is hidden.

## 5. Flows

### 5.1 Recommendation rails

`RecommendationRail({kind, productId, categoryId})` calls the adapter once per mount and per change of currency, locale or consent (the `ViewerContext` of 17/09 exposes all three), renders up to 12 product cards with the existing card component, and renders nothing when `items` is empty or `degraded` is true. Home page: "Recommended for you" replaces `RecommendedOne`'s fixed slice, "Recently viewed" replaces `RecentlyViewedOne`'s, "Trending for you" sits under the trending leaderboard of 19/06. Product page: "Similar products" below the details; `source: copurchase` items get a "Bought together" tag. A rail shows a small "Based on your activity" caption only when `personalized` is true, and a "Turn on personalised suggestions" link that reopens the consent banner (17/09) when it is false.

### 5.2 Sponsored slot

```mermaid
sequenceDiagram
  autonumber
  participant S as AdSlot
  participant O as IntersectionObserver
  participant API as api
  S->>API: GET /api/ads?context=category&value=category:<uuid>&slots=1
  API-->>S: 200 ads with token
  S->>O: observe slot, threshold 0.5
  O-->>S: 50% visible
  S->>S: start 1 s timer, cancel if it leaves the viewport
  S->>API: POST /api/ads/<adId>/impression (token), once per token
  API-->>S: 200 recorded
  Note over S: a click before the impression finishes waits for it
  S->>API: POST /api/ads/<adId>/click (token)
  API-->>S: 200 targetUrl
  S->>S: navigate only if targetUrl is a same-site path
```

The slot keeps the token in state for the life of the page view and asks for new ads on every route change, so the server's frequency caps and budgets decide what the next page shows. `400 invalid_ad_token` (token older than 5 minutes for an impression) drops the ad from the slot without retrying. `409 impression_required` on a click (impression lost) still navigates to the ad's `targetUrl` from the selection, without a second click call: the shopper gets the page and the vendor is not charged.

### 5.3 Agent panel

```mermaid
sequenceDiagram
  autonumber
  participant U as Shopper
  participant P as AgentPanel
  participant API as api
  U->>P: open panel
  P->>API: GET /api/agent/conversation/<id> (only if sessionStorage has one)
  API-->>P: 200 turns, or 404 then start fresh
  U->>P: type a question, 1 to 500 characters
  P->>API: POST /api/agent/search (conversationId, message)
  API-->>P: 200 response, results, followUp or clarification
  P-->>U: text, product cards, option buttons
  U->>P: thumbs up on turn 1
  P->>API: POST /api/agent/feedback (conversationId, turnIndex 1, rating 1)
  API-->>P: 204
```

Option buttons of a `clarification` send the option text as the next message. The send button is disabled while a request is open (one request per conversation at a time). Product cards link to the product page and have "Add to cart", which goes through the cart adapter of 19/03. The panel shows a "cached" chip when `cached` is true and a "limited answer" note when `degraded` is true.

### 5.4 Notifications in one tab per browser

```mermaid
sequenceDiagram
  autonumber
  participant T1 as Tab 1 (holds the lock)
  participant T2 as Tab 2
  participant RT as realtime
  participant API as api
  T1->>T1: navigator.locks.request notifications-stream
  T1->>API: GET /api/notifications?limit=20
  T1->>RT: EventSource /api/stream/notifications
  RT-->>T1: id 1765-0, event notification
  T1->>T2: BroadcastChannel entry 1765-0
  T2->>T2: badge plus one
  T2->>API: POST /api/notifications/read lastId 1765-0
  T2->>T1: BroadcastChannel read 1765-0
  Note over T1,T2: closing tab 1 releases the lock, tab 2 takes it and opens the stream
```

The bell exists only for signed-in shoppers; signing out closes the stream and releases the lock. The browser's `EventSource` reconnects by itself and sends `Last-Event-ID`, so the realtime service replays the gap from the stream (00 section 5). After three failed reconnects within a minute the holder closes the stream and polls `GET /api/notifications` every 30 s, and tries the stream again after 5 minutes. When the page has been hidden for 5 minutes the holder closes the stream and reopens it when the page is visible again: the realtime pod holds about 60 streams (00-platform/08 acceptance), so idle tabs must not keep them. Entries are rendered from `kind`: `order.confirmed`, `order.cancelled`, `order.refunded` link to `/orders/<id>`; `delivery.<status>` links to `/track/<trackingId>`. Unknown kinds show a generic "Order update" text, so a new kind never breaks the bell.

## 6. Consistency, concurrency and failure modes

| Failure | Behaviour |
|---------|-----------|
| Recommendations `degraded: true`, `items: []` or a `5xx` | Rail not rendered; no error banner (13 section 6) |
| Consent changes while the page is open | Rails refetch; the personalized feed may come from the 60 s cache for up to a minute (13), which the shopper doesn't see as wrong |
| Ad selection fails or returns nothing | Slot collapses to zero height, no layout shift: the slot reserves height only after the response |
| Impression request lost | No retry with the same token after a `400`; a network error retries once after 2 s (the server's single-use token makes a duplicate count `recorded: false`) |
| Two clicks in quick succession | The first click disables the link until navigation; the server's token is single-use anyway |
| Semantic search `503 embedding_unavailable` | The page switches to keyword results for the same query and shows "Smart search is unavailable, showing keyword results" |
| Agent `429` | Shows the `Retry-After` seconds and disables send until then |
| Agent `404 conversation_not_found` (expired after 30 min) | Clears `sessionStorage`, starts a new conversation, resends the message once |
| Agent `503` or timeout (30 s) | Message stays in the input; "Try again" button |
| SSE stream drops | Browser reconnect with `Last-Event-ID`; after three failures, polling (section 5.4) |
| Tab holding the lock crashes | The Web Lock is released with the tab; another tab takes it |
| Browser without Web Locks or `BroadcastChannel` | Each tab polls `GET /api/notifications` every 60 s instead of streaming |

## 7. Security

- All calls go through `api/client.js` (19/01): `credentials: 'same-origin'`, CSRF token in memory on unsafe methods, CSP `connect-src 'self'` unchanged (SSE is same-origin under `/api/stream/*`).
- Agent text (`response`, `reason`, `followUp`, clarification options) is rendered as React text nodes only. ESLint `react/no-danger` is an error in `src/components/agent/` and `src/components/notifications/`; a test renders a response containing `<img src=x onerror=alert(1)>` and finds no `img` element. Links in agent results are built from `productId` and `slug`, never from LLM text.
- Ad `targetUrl` and `imageUrl` come from the server, which already enforces the same-site rule (05 section 7). The client checks again with `safeNext` from 19/01 (`/` followed by neither `/` nor `\`) before navigating; anything else is dropped and logged in development.
- The ad token and the conversation ID are not secrets that grant access to anything else: the token is bound to the viewer and single-use, the conversation is owner-checked. The conversation ID lives in `sessionStorage` (cleared with the tab), never in `localStorage` or a URL.
- No client-side analytics beacon is added. Impression and click calls are the ad product itself and are sent regardless of `analytics` consent, as feature 05 specifies; frequency capping is the server's decision from `personalization` consent.
- Notification payloads contain order and tracking IDs only, no address or amount beyond what the order page shows.

## 8. Observability

- Every request carries `X-Trace-Id` from the last response (19 section 8); failed calls log the trace ID to the console in development only.
- No new backend metrics: the screens show up in existing ones (`ad_impressions`, `ad_clicks`, recommendations and agent request metrics, SSE connection gauges of 00 and 08). The Grafana dashboard of feature 08 is the place to watch them while demoing.
- In development, each rail, slot and the agent panel can show a small "Valkey" disclosure with the keys behind the response when the API adds a `debug` block (same rule as the trending panel of 19/06: shown only when the response carries it).

## 9. Test plan (TDD)

Vitest and React Testing Library for components, contract tests per adapter run against the mock adapter and against the API adapter with `fetch` stubbed by recorded backend responses (19 section 9). Web Locks and `BroadcastChannel` are stubbed with small fakes in `src/test/`.

1. Contract tests: `recs.contract.test.js`, `ads.contract.test.js`, `semantic.contract.test.js`, `agent.contract.test.js`, `notifications.contract.test.js`, each written once, run against both adapters.
2. `RecommendationRail.test.jsx`: each `kind` calls its endpoint; hidden when empty or degraded; refetches on currency, locale and consent change; "Bought together" tag on `copurchase`; no view events.
3. `AdSlot.test.jsx` with a fake `IntersectionObserver` and fake timers: no impression below 50% or under 1 s; exactly one impression per token; click waits for the impression; same-site check; `409` path; refetch on route change; "Sponsored" label.
4. `SemanticResults.test.jsx`: toggle keeps `q` and filters; `503` falls back to keyword; "More like this"; no element calls `/api/search/by-image`.
5. `AgentPanel.test.jsx`: send, render results with `priceText`, clarification buttons, feedback once per turn, `429`, `404` restart, resume from `sessionStorage`, HTML in text stays text, hidden in mock mode.
6. `NotificationBell.test.jsx`: one stream per browser with two fake tabs, badge sync over `BroadcastChannel`, mark-as-read, fallback to polling after three failures, stream closed after 5 minutes hidden, closed on sign-out, unknown kind.
7. `test_every_new_string_has_en_and_es`.
8. Playwright (extends `e2e/shop.spec.ts` of 19/06): accept personalization → view three chairs → "Recommended for you" shows chairs; a seeded ad is seen and clicked and its stats count one impression and one click; ask the agent "a desk lamp under 30 dollars" and add a result to the cart; after checkout the bell shows "Order confirmed" without a reload.

## 10. Issue breakdown

- [`20-storefront-screens/01`](../../issues/20-storefront-screens/01-recommendation-rails.md) Recommendation rails on the home and product pages
- [`20-storefront-screens/02`](../../issues/20-storefront-screens/02-sponsored-ad-slots.md) Sponsored ad slots with visibility-based impressions and single-use clicks
- [`20-storefront-screens/03`](../../issues/20-storefront-screens/03-smart-search-and-more-like-this.md) Smart search mode and "More like this"
- [`20-storefront-screens/04`](../../issues/20-storefront-screens/04-agent-chat-panel.md) Agent chat panel with product cards and feedback
- [`20-storefront-screens/05`](../../issues/20-storefront-screens/05-notification-bell.md) Notification bell over SSE, one stream per browser
- [`20-storefront-screens/06`](../../issues/20-storefront-screens/06-screens-e2e.md) End-to-end test of the new screens

```mermaid
flowchart LR
  S19["19-storefront-api 01, 02, 06"] --> R1["20/01 rails"] & A2["20/02 ad slots"] & V3["20/03 smart search"] & G4["20/04 agent panel"] & N5["20/05 bell"]
  R1 & A2 & V3 & G4 & N5 --> E6["20/06 e2e"]
```

## 11. Open questions

1. The shapes of `GET /api/notifications` and `POST /api/notifications/read` are not in feature 00's API section. Section 4 assumes a shape; feature 00 should record it (or correct this document) before 20/05 starts.
2. Should the static CloudFront demo show house ads (clearly marked "Demo ad") instead of an empty slot? This design says no, so nothing in mock mode looks like a paid placement.
