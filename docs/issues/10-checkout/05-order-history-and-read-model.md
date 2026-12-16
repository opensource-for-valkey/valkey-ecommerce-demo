---
title: "[Checkout] Order history and details from PostgreSQL, order:<uuid> summary read model"
labels: [backend, feature:checkout, postgres, valkey, tdd]
milestone: "M4 Checkout and delivery"
depends_on: ["10-checkout/03-payment-and-confirm", "00-platform/06-projector", "17-global-commerce/02-money-and-fx"]
estimate: 2
start: 2027-04-30
due: 2027-05-03
---
## Context

`10-checkout.md` sections 3 and 4. `GET /api/orders` uses keyset pagination on `orders_user_created_idx (user_id, id DESC)` and shows confirmed, shipped and delivered orders by default (`status=all` for everything). `GET /api/orders/:id` is owner or admin only. The projector writes `order:<uuid>` (no address, no payment data, `confirmedAtTs` once confirmed) for `idx:orders` (feature 08).

## Tests to write first (red)

- [ ] `test_order_history_paginates_newest_first` (25 orders, `limit=10`, three pages, opaque cursor).
- [ ] `test_pending_hidden_by_default_and_shown_with_status_all`.
- [ ] `test_other_users_order_is_404`, `test_admin_can_read_any_order`.
- [ ] `test_order_contract` (HACKATHON shape with money as `{amount, currency}` pairs, the `tax` object `{amount, inclusive, rateBps, name}` and no `taxIncluded`, `shippingCountry`, `locale`, `payment.status`, `delivery` null until feature 11).
- [ ] `test_order_read_model_has_no_address_or_payment` and follows `version`; it carries `currency`, `shippingCountry`, `tax`, `taxInclusive`, `taxRateBps` and, once confirmed, `reportingCurrency` and `reportingTotal`.
- [ ] `test_history_shows_each_order_in_its_own_currency` (a EUR and an INR order for one user keep their currency).

## Implementation (green)

- [ ] `features/orders/api.py`, `repo.py`; projector handler for `order.*` events.

## Acceptance criteria

- [ ] `EXPLAIN` of the history query uses `orders_user_created_idx` (asserted in the test).

## Out of scope

- Search over orders (feature 08 owns `idx:orders`).
