---
title: "[Invoices] Legal entities, invoice rules per country, gapless series and the immutable invoices tables"
labels: [backend, feature:invoices, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["00-platform/02-postgres-migrations", "17-global-commerce/01-reference-data-and-config"]
estimate: 2
start: 2027-07-12
due: 2027-07-13
---
## Context

[Feature 27](../../design/features/27-invoices.md) section 3. Tables `legal_entities`, `invoice_rules`, `invoice_series`, `invoices`, `invoice_lines`, triggers `invoices_immutable` and `invoice_lines_immutable`, outbox aggregate `invoice`. Demo reference data: one fictional ValkeyLand entity per enabled country (`IN`, `DE`, `FR`, `JP`, `MX`); `MX` issues receipts.

## Tests to write first (red)

- [ ] Migration `test_alembic_upgrade_head_creates_invoice_tables` on an empty `postgres:18`.
- [ ] Integration (PG) `test_rolled_back_issue_reuses_the_number`.
- [ ] Integration (PG) `test_issued_invoice_cannot_change`: total, lines, buyer without purge, second `pdf_key`, `DELETE` all raise `invoices are immutable` / `invoice lines are immutable`.
- [ ] Integration (PG) `test_render_sets_pdf_once`, `test_purge_update_is_allowed_once`.
- [ ] Integration (PG) `test_one_document_per_order` and `test_credit_note_requires_credited_invoice`.
- [ ] Unit `test_fiscal_year_india_april_to_march`, `test_fiscal_year_calendar_in_issuer_timezone`, `test_display_number_fits_16_chars`.
- [ ] Integration `test_reference_data_has_rule_for_every_enabled_country`.

## Implementation (green)

- [ ] Alembic revision; `features/invoices/{models,repo,series,keys}.py`; rows in `reference-data.sql` and `backend/seed/`.

## Acceptance criteria

- [ ] Every enabled country has an issuer and a document kind; issued documents can't be edited.

## Out of scope

Issuing (02), credit notes (03).
