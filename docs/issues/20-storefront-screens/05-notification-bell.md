---
title: "[Screens] Notification bell: SSE on /api/stream/notifications in one tab per browser, unread count, mark as read"
labels: [frontend, feature:storefront-screens, tdd]
milestone: "M6 Complete shop"
depends_on: ["19-storefront-api/04-checkout-orders-profile", "00-platform/08-notifications-sse", "00-platform/10-notification-consumer"]
estimate: 3
start: 2027-09-06
due: 2027-09-08
---
## Context

[Feature 20](../../design/features/20-storefront-screens.md) sections 5.4 and 6, [feature 00](../../design/features/00-platform.md) section 5 (Notifications). Signed-in shoppers get a bell in the header. One tab per browser holds the `EventSource` (Web Lock `notifications-stream`) and shares entries and read markers with the other tabs over `BroadcastChannel`, because a realtime pod holds about 60 streams. Reconnects use `Last-Event-ID`; after three failures within a minute the holder polls `GET /api/notifications` every 30 s. Assumed shapes of `GET /api/notifications` and `POST /api/notifications/read` are in feature 20 section 4; confirm them with 00-platform/08 before starting.

## Tests to write first (red)

- [ ] `adapters/notifications.contract.test.js` (mock and API): `list(limit)` returns `{items: [{id, kind, payload, createdAt}], unread, lastReadId}`; `markRead(lastId)`; `subscribe(onEntry)` returns an unsubscribe function; the mock emits entries for the order status changes of `helper/orders.js`.
- [ ] `NotificationBell.test.jsx` with fake `EventSource`, Web Locks and `BroadcastChannel`:
  - [ ] Badge shows `unread`; a live entry adds one and shows a toast.
  - [ ] `test_one_stream_per_browser`: two tabs open one `EventSource`; closing the holder makes the other open it.
  - [ ] `test_mark_read_clears_badge_in_all_tabs`: opening the dropdown sends `POST /api/notifications/read` with the newest `id`.
  - [ ] `test_falls_back_to_polling_after_three_failures` and retries the stream after 5 minutes.
  - [ ] `test_stream_closed_after_five_minutes_hidden` and reopened when visible.
  - [ ] `test_closed_on_sign_out` and `test_no_bell_for_guests` (no request to `/api/stream/notifications`).
  - [ ] `test_kind_links`: `order.confirmed` → `/orders/<id>`, `delivery.in_transit` → `/track/<trackingId>`; an unknown kind shows "Order update".
  - [ ] `test_polls_without_web_locks`: without `navigator.locks` each tab polls every 60 s and opens no stream.

## Implementation (green)

- [ ] `src/api/adapters/{mock,api}/notifications.js`; `src/components/notifications/{NotificationBell,NotificationList}.jsx`; `useNotificationStream` hook with the lock, channel, visibility and fallback logic.
- [ ] Bell in `HeaderOne`, `HeaderTwo`, `HeaderThree`; strings in `en.json` and `es.json`.

## Acceptance criteria

- [ ] With two tabs open, completing a checkout in one shows "Order confirmed" in both within 2 s without a reload, and the dev stack's realtime pod shows one SSE connection for the browser.

## Out of scope

Web Push for closed tabs; notification preferences beyond `users.preferences.notifications`.
