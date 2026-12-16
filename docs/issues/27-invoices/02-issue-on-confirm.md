---
title: "[Invoices] invoices consumer: issue on order.confirmed with gapless numbers, line allocation and tax in the issuer's currency"
labels: [backend, feature:invoices, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["27-invoices/01-legal-entities-and-series", "10-checkout/03-payment-and-confirm", "00-platform/05-outbox-relay", "00-platform/07-job-queue", "17-global-commerce/02-money-and-fx", "17-global-commerce/04-tax-and-shipping"]
estimate: 5
start: 2027-07-15
due: 2027-07-21
---
## Context

[Feature 27](../../design/features/27-invoices.md) sections 3.3 and 5.1. Consumer group `invoices` on `events:order` (dedicated blocking client); idempotent through `UNIQUE (order_id, source_ref)`, so no `dedupe:` key. Number from the `invoice_series` row lock, `issued_at = clock_timestamp()` after the lock. Discount allocated to coupon-eligible lines (deal lines excluded unless `couponsAllowed`, feature 24), tax to all lines plus shipping. Enqueues `jobs:invoices` render after commit.

## Tests to write first (red)

- [ ] Unit `test_allocate_*` (asserts of section 3.3) and hypothesis `test_allocation_sums_to_order_totals`.
- [ ] Integration `test_confirmed_order_gets_one_invoice_under_redelivery` (same event 3 times, two consumers).
- [ ] Concurrency `test_50_parallel_issues_number_1_to_50_without_gaps` with `issued_at` increasing with the number.
- [ ] Integration `test_document_kind_follows_destination_country` (`IN` invoice, `MX` receipt).
- [ ] Integration `test_usd_order_to_germany_states_vat_in_eur` (`local_tax_amount`, `fx_rate` stored).
- [ ] Integration `test_stale_fx_delays_issue` (job retried, nothing issued, alert metric).
- [ ] Integration `test_snapshot_survives_vendor_rename` (lines keep the vendor name of the issue date).
- [ ] Integration `test_deal_lines_get_no_coupon_share`.
- [ ] Integration `test_render_job_enqueued_after_commit`.

## Implementation (green)

- [ ] `features/invoices/{allocate,issue,consumer}.py`; group created by `flask streams init`; outbox `invoice.issued`.
- [ ] Order response (feature 10) gains `invoice` (`id`, `displayNumber`, `pdfReady`).

## Acceptance criteria

- [ ] Every confirmed order has exactly one document whose lines add up to the order totals.

## Out of scope

PDF (04), download (05).
