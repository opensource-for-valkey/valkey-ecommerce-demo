---
title: "[Invoices] PDF render job: fpdf2 with Noto fonts, private documents/ prefix, render lock, unrendered sweep, invoice.ready notification"
labels: [backend, feature:invoices, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["27-invoices/02-issue-on-confirm", "00-platform/08-notifications-sse"]
estimate: 4
start: 2027-08-12
due: 2027-08-17
---
## Context

[Feature 27](../../design/features/27-invoices.md) section 5.2. `jobs:invoices` type `render`: `SET lock:job:invoice-render:<id> <worker> NX PX 120000`, skip if `pdf_key` is set, render in the order's locale, upload to `documents/invoices/<YYYY>/<invoiceUuid>.pdf` in `S3_BUCKET_ASSETS`, `UPDATE ... WHERE pdf_key IS NULL`, outbox `invoice.rendered`, `DELEX ... IFEQ`. Hourly `invoice-render-sweep` requeues rows in `invoices_unrendered_idx` older than 5 minutes.

## Tests to write first (red)

- [ ] Integration (RustFS) `test_render_uploads_pdf_and_sets_key` (object `ContentType` `application/pdf`, `pdf_sha256` matches the object).
- [ ] Integration `test_render_lock_prevents_double_render`.
- [ ] Integration `test_render_sweep_requeues_missed_jobs`.
- [ ] Unit `test_pdf_text_contains_number_lines_and_tax` (text extracted from the bytes: number, issuer tax ID, each line, tax name and rate, totals, local-currency tax when present) in `en` and `es`.
- [ ] Unit `test_pdf_renders_japanese_and_devanagari_names` (fallback fonts, no missing-glyph boxes).
- [ ] Integration `test_s3_down_retries_then_dead_letters`.
- [ ] Integration `test_invoice_ready_notification_has_no_url`.

## Implementation (green)

- [ ] `features/invoices/render.py`, `labels/{en,es}.json`, fonts under `features/invoices/fonts/` (OFL licence file included); `fpdf2` in `pyproject.toml` (version pinned after checking PyPI; add it to conventions section 1).
- [ ] CronJob `invoice-render-sweep`.

## Acceptance criteria

- [ ] A confirmed order's PDF is in the private bucket within seconds and the shopper is notified.

## Out of scope

Download (05).
