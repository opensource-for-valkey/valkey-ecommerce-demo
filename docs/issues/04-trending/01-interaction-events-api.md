---
title: "[Trending] Interaction events API: validate views, append to events:interaction"
labels: [backend, feature:trending, valkey, tdd]
milestone: "M2 Catalog and cart"
depends_on: ["00-platform/03-valkey-clients", "00-platform/05-outbox-relay", "00-platform/06-projector", "02-catalog/01-product-read-model", "17-global-commerce/03-viewer-context", "17-global-commerce/07-consent"]
estimate: 5
start: 2027-02-18
due: 2027-02-24
---
## Context

`docs/design/features/04-trending.md` sections 3 and 4. The API validates each view event and appends it to `events:interaction`. It writes no counter: the `trending`, `recs` and `analytics` consumer groups do. Add-to-cart and purchase events are never taken from the client: `add_to_cart` entries come from the cart service (feature 03, which calls `interactions.record()` from this issue), purchases from `order.confirmed`. `POST /api/events/add-to-cart` and `/purchase` stay for the HACKATHON contract and append nothing.

The viewer ID goes into the entry only when the visitor has granted `personalization` (cookie `__Host-consent`, read through `platform.consent` from 17-global-commerce/07-consent; ADR 0016 section 8). Without it `viewerId` is the empty string and the trending counters still count: `04-trending.md` section 3, "Consent and the viewer ID".

Consumer groups are not created here. The pre-deploy Job `flask streams init` (00-platform, as `ops`) creates `trending`, `recs` and `analytics` on `events:interaction` with ID `0` and `MKSTREAM` before `api` and the workers start; tests call the same `streams init` after `FLUSHALL`.

## Tests to write first (red)

- [ ] `test_view_event_is_appended_with_server_timestamp`: `POST /api/events/view {"productId": "product:<uuid>"}` returns `202`; the stream entry has fields `type view productId categoryId viewerId ts`, `categoryId` from `JSON.GET product:<uuid> $.categoryId`, `ts` within 1 s of server time even when the body sends a `ts`.
- [ ] `test_add_to_cart_endpoint_appends_nothing`: `POST /api/events/add-to-cart {"productId": ...}` and `POST /api/recommendations/events {"type": "add_to_cart", ...}` return `202 {"accepted": true}`; `XLEN events:interaction` unchanged.
- [ ] Unit: `interactions.record("add_to_cart", product_id, viewer_id)` appends the same field set as a view, with `type add_to_cart` (the call the cart service makes).
- [ ] `test_groups_start_at_zero`: after `streams init`, an entry appended before any consumer reads is delivered to `trending`, `recs` and `analytics`.
- [ ] `test_unknown_or_malformed_product_is_rejected`: `400 invalid_id` for `product:not-a-uuid` and for a UUIDv4; `404 product_not_found` when the read model is missing. Nothing appended (`XLEN` unchanged).
- [ ] `test_viewer_id_from_session_or_guest_cookie`: with `personalization` consent, signed in gives `user:<uuid>`; anonymous gives `guest:<guestId>` and sets the `__Host-guest` cookie when absent.
- [ ] `test_view_without_consent_has_empty_viewer_id`: no `__Host-consent` cookie, a cookie with `personalization` off, a malformed cookie and a cookie of an older policy version each give an entry with `viewerId` empty (the other fields unchanged); the `__Host-guest` cookie is still issued (strictly necessary, it holds the cart).
- [ ] `test_view_with_consent_has_viewer_id`.
- [ ] `test_empty_viewer_id_is_delivered_by_xreadgroup`: the field is an empty string, not missing.
- [ ] `test_signed_in_event_requires_csrf_header`.
- [ ] `test_purchase_endpoint_never_increments`: `POST /api/events/purchase {"orderId": ...}` for the caller's confirmed order returns `202 {"accepted": true, "countedFrom": "order.confirmed"}` and appends nothing; another user's order returns `404 order_not_found`; no session returns `401`.
- [ ] `test_events_still_accept_when_valkey_state_is_down`: `202`, error logged, request under 300 ms.

## Implementation (green)

- [ ] Use `platform/viewer.py` (17-global-commerce/03-viewer-context): `current_viewer()` returns `user:<uuid>` or `guest:<guestId>`, issuing the guest cookie (`secrets.token_urlsafe(16)`, `Secure; HttpOnly; SameSite=Lax; Path=/`, 30 days).
- [ ] `features/interactions/service.py`: `record(type, product_id, viewer, consent)` with `XADD events:interaction MAXLEN ~ 1000000 * type <type> productId <id> categoryId <leaf> viewerId <viewer id or empty> ts <server time>`; the only writer of the stream, used by the view route here and by the cart service (feature 03). It calls `consent.allows("personalization")` itself so no caller can forget the check.
- [ ] `features/trending/api.py`: the three `POST /api/events/*` routes, Pydantic request models; `add-to-cart` and `purchase` validate and return `202` without appending.
- [ ] No group creation at start-up. The groups on this stream (`trending`, `recs`, `analytics`, no `projector`) are in the 00-platform consumer-group table that `flask streams init` reads.
- [ ] Metrics `interaction_events_total{type}`, `interaction_events_rejected_total{reason}`.

## Acceptance criteria

- [ ] p99 latency of `POST /api/events/view` under 10 ms in the integration test (one `JSON.GET`, one `XADD`).
- [ ] No client-supplied timestamp, viewer ID or category reaches the stream, and no client request appends an `add_to_cart` or purchase entry.
- [ ] No entry ever holds a viewer ID without `personalization` consent.

## Out of scope

- Rate-limit rules for `/api/events` (feature 12).
- Counters (issue 02).
- Emitting `add_to_cart` from `POST /api/cart/items` (feature 03).
- The consent cookie, `POST /api/consent` and `consent_events` (17-global-commerce/07-consent).
- Skipping empty viewer IDs in the `recs` and `analytics` consumers (13-recommendations/01, 08-analytics).
