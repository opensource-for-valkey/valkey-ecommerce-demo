---
title: "[Trending] Interaction events API: validate views, append to events:interaction"
labels: [backend, feature:trending, valkey, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/03-valkey-clients", "00-platform/05-outbox-relay", "00-platform/06-projector", "02-catalog/01-product-read-model"]
---
## Context

`docs/design/features/04-trending.md` sections 3 and 4. The API validates each view event and appends it to `events:interaction`. It writes no counter: the `trending`, `recs` and `analytics` consumer groups do. Add-to-cart and purchase events are never taken from the client: `add_to_cart` entries come from the cart service (feature 03, which calls `interactions.record()` from this issue), purchases from `order.confirmed`. `POST /api/events/add-to-cart` and `/purchase` stay for the HACKATHON contract and append nothing.

Consumer groups are not created here. The pre-deploy Job `flask streams init` (00-platform, as `ops`) creates `trending`, `recs` and `analytics` on `events:interaction` with ID `0` and `MKSTREAM` before `api` and the workers start; tests call the same `streams init` after `FLUSHALL`.

## Tests to write first (red)

- [ ] `test_view_event_is_appended_with_server_timestamp`: `POST /api/events/view {"productId": "product:<uuid>"}` returns `202`; the stream entry has fields `type view productId categoryId viewerId ts`, `categoryId` from `JSON.GET product:<uuid> $.categoryId`, `ts` within 1 s of server time even when the body sends a `ts`.
- [ ] `test_add_to_cart_endpoint_appends_nothing`: `POST /api/events/add-to-cart {"productId": ...}` and `POST /api/recommendations/events {"type": "add_to_cart", ...}` return `202 {"accepted": true}`; `XLEN events:interaction` unchanged.
- [ ] Unit: `interactions.record("add_to_cart", product_id, viewer_id)` appends the same field set as a view, with `type add_to_cart` (the call the cart service makes).
- [ ] `test_groups_start_at_zero`: after `streams init`, an entry appended before any consumer reads is delivered to `trending`, `recs` and `analytics`.
- [ ] `test_unknown_or_malformed_product_is_rejected`: `400 invalid_id` for `product:not-a-uuid` and for a UUIDv4; `404 product_not_found` when the read model is missing. Nothing appended (`XLEN` unchanged).
- [ ] `test_viewer_id_from_session_or_guest_cookie`: signed in gives `user:<uuid>`; anonymous gives `guest:<guestId>` and sets the `__Host-guest` cookie when absent.
- [ ] `test_signed_in_event_requires_csrf_header`.
- [ ] `test_purchase_endpoint_never_increments`: `POST /api/events/purchase {"orderId": ...}` for the caller's confirmed order returns `202 {"accepted": true, "countedFrom": "order.confirmed"}` and appends nothing; another user's order returns `404 order_not_found`; no session returns `401`.
- [ ] `test_events_still_accept_when_valkey_state_is_down`: `202`, error logged, request under 300 ms.

## Implementation (green)

- [ ] `platform/viewer.py`: `current_viewer()` returns `user:<uuid>` or `guest:<guestId>`, issuing the guest cookie (`secrets.token_urlsafe(16)`, `Secure; HttpOnly; SameSite=Lax; Path=/`, 30 days).
- [ ] `features/interactions/service.py`: `record(type, product_id, viewer_id)` with `XADD events:interaction MAXLEN ~ 1000000 * type <type> productId <id> categoryId <leaf> viewerId <viewer> ts <server time>`; the only writer of the stream, used by the view route here and by the cart service (feature 03).
- [ ] `features/trending/api.py`: the three `POST /api/events/*` routes, Pydantic request models; `add-to-cart` and `purchase` validate and return `202` without appending.
- [ ] No group creation at start-up. The groups on this stream (`trending`, `recs`, `analytics`, no `projector`) are in the 00-platform consumer-group table that `flask streams init` reads.
- [ ] Metrics `interaction_events_total{type}`, `interaction_events_rejected_total{reason}`.

## Acceptance criteria

- [ ] p99 latency of `POST /api/events/view` under 10 ms in the integration test (one `JSON.GET`, one `XADD`).
- [ ] No client-supplied timestamp, viewer ID or category reaches the stream, and no client request appends an `add_to_cart` or purchase entry.

## Out of scope

- Rate-limit rules for `/api/events` (feature 12).
- Counters (issue 02).
- Emitting `add_to_cart` from `POST /api/cart/items` (feature 03).
