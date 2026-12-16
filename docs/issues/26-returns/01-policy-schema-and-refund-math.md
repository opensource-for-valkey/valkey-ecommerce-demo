---
title: "[Returns] Return windows per country, returns/return_items/refunds schema, refund amounts on the shared allocation module (same math as credit notes)"
labels: [backend, feature:returns, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["00-platform/02-postgres-migrations", "17-global-commerce/01-reference-data-and-config", "17-global-commerce/04-tax-and-shipping"]
estimate: 3
start: 2027-07-22
due: 2027-07-26
---
## Context

[Feature 26](../../design/features/26-returns.md) section 3.

- `countries.return_window_days` and `products.returnable` are new columns, alongside the new tables `returns`, `return_items` and `refunds`, and `'return'` in the outbox aggregates.
- `features/returns/amounts.py` builds each refund from the shared pure module `shop/allocation.py`: `allocate`, `invoice_lines` and `credit_share`, exactly as specified in [27-invoices](../../design/features/27-invoices.md) sections 3.3 and 3.4. Feature 27's credit notes use the same functions, so a refund and its credit note can't diverge by rounding.
- If 27/02 has not landed yet, this issue creates `shop/allocation.py` with 27's code and asserts; otherwise it imports it.
- Shipping and its tax are refunded once, when every unit is back.

## Tests to write first (red)

- [ ] Unit:
  - `test_discount_shares_sum_to_discount_on_full_return`;
  - `test_ineligible_lines_get_no_discount`;
  - `test_refund_equals_credit_note_amounts`: each step's amount and tax equal `issue_credit_note`'s computation from `credit_share` and `invoice_lines` for the same lines and shipping flag;
  - 27's asserts in section 3.3 pass against `shop/allocation.py`;
  - `test_single_unit_refund_inclusive_tax` (INR 18 % inclusive);
  - `test_exclusive_tax_refund_adds_tax_share`;
  - `test_shipping_refunded_only_on_full_return`;
  - `test_zero_value_order_refunds_zero`.
- [ ] Hypothesis `test_cumulative_refunds_never_exceed_total_and_equal_it_when_all_returned`: random lines and coupon eligibility, a discount up to the eligible subtotal, shipping, inclusive or exclusive tax at 0 to 5000 bps, JPY, INR and KWD exponents, and random split sequences. Check:
  - every step is ≥ 0;
  - the running sum is at most `total_amount`;
  - the final sum equals `total_amount`;
  - the tax portions sum to `tax_amount`;
  - shipping is refunded once;
  - `tax <= amount` at every step.
- [ ] Migration:
  - `return_items` rejects `resellable_quantity > received_quantity` and a `line_no` that is not in the order;
  - `returns` rejects `rejected` without `reject_reason`, and `received` without `refund_amount`;
  - `refunds` rejects `succeeded` without `provider_refund_ref` and a second row for one return;
  - `outbox` accepts `aggregate = 'return'`.
- [ ] Reference data `test_return_windows_seeded` (`DE` 14, `MX` 30, `IN` 7) and `test_ref_countries_doc_has_return_window_days`.

## Implementation (green)

- [ ] Alembic revision with the SQL from feature 26 section 3 and `touch_row` triggers on the three new tables; `reference-data.sql` `UPDATE` rows for the windows.
- [ ] `shop/allocation.py` (shared with feature 27; create it if absent) and `features/returns/amounts.py` (`OrderAmounts`, `RefundAmounts`, `refund_for`).
- [ ] `ref-sync` (17/01) includes `returnWindowDays` in `ref:countries`; `GET /api/config` exposes it per enabled country.
- [ ] Conventions section 4: ID domain `return` (`refund` is added by feature 27; reuse it for `refunds` rows and the provider idempotency key `refund:<uuid>`).

## Acceptance criteria

- [ ] `scripts/docs/check-design.sh` passes with the updated `schema.sql`; the property test runs 2,000 examples in under 5 s.

## Out of scope

Endpoints (26/02 to 26/04).
