---
title: "[Invoices] Retention: pii-purge step for documents, account deletion keeps documents, export lists them"
labels: [backend, feature:invoices, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["27-invoices/05-download-and-orders-page", "17-global-commerce/08-export-and-delete"]
estimate: 2
start: 2027-10-11
due: 2027-10-12
---
## Context

[Feature 27](../../design/features/27-invoices.md) section 5.5. After `ORDER_RETENTION_YEARS`: delete the PDF object first, then `buyer = {"country"}`, PDF columns NULL, `purged_at`, outbox `invoice.purged`. Account deletion keeps documents (legal obligation). The export adds the user's documents with a 24-hour presigned link each.

## Tests to write first (red)

- [ ] Integration (PG + RustFS) `test_purge_removes_buyer_and_pdf_after_retention_only` (an 8-year-old invoice purged, a recent one untouched, a second run touches nothing).
- [ ] Integration `test_purge_rerun_after_crash_between_delete_and_update`.
- [ ] Integration `test_deleted_account_keeps_invoices` (rows and objects stay; staff can still download).
- [ ] Integration `test_export_lists_invoices_with_links`.

## Implementation (green)

- [ ] `features/invoices/retention.py`, called from the `pii-purge` CronJob; export builder hook in `features/privacy/`.

## Acceptance criteria

- [ ] No buyer name or address survives in documents past the retention period.

## Out of scope

Legal-hold overrides.
