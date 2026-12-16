# 27. Invoices, receipts and credit notes

> Not a HACKATHON.md challenge: the after-sale document every shop owes its buyers. Depends on: 00-platform (outbox, jobs, notifications), 10-checkout, 12-rate-limiting, 17-global-commerce (tax, money, privacy), 19-storefront-api, 21-staff-console.

## 1. Goal and scope

Every confirmed order gets one tax document: an **invoice** in countries that need one for consumer sales, a **receipt** elsewhere. Every refund of a confirmed order gets a **credit note** that points at that invoice. The shopper downloads a PDF from the orders page; staff look documents up in the console.

Rules:

- **Merchant of record.** ValkeyMarket's legal entity in the destination country issues the document (`legal_entities`, one per enabled country); each line says which vendor sold it. Vendor self-billing is out of scope.
- **Gapless numbers** per issuer, document kind and fiscal year (`INV-2027-000001`, `CN-2027-000001`). A PostgreSQL sequence can leave gaps after a rollback, which tax law in Germany, France, India and Japan does not accept; the number comes from a row lock on `invoice_series` in the issuing transaction, so a rolled-back transaction gives its number back (verified).
- **Immutable snapshot.** Issuer, buyer, lines, discount and tax per line, totals in the order currency are copied at issue time. A trigger refuses every later change except setting the PDF once and the retention purge (verified, section 3).
- **Tax in the issuer's currency.** When the order currency differs from the issuer's (`USD` order shipped to Germany), the document also states the tax in the issuer's currency at the rate of the issue date (EU VAT rules), stored with the rate.
- **PDF** rendered by a job into the private object store, downloaded through a presigned `GET` valid 5 minutes, owner or staff only.
- **Retention**: kept `ORDER_RETENTION_YEARS` (7); account deletion does not delete documents (legal obligation, GDPR Art. 17(3)(b)); after retention the buyer snapshot and the PDF go.

Out of scope: e-invoicing networks and tax-authority clearance (Mexico CFDI, India e-invoice IRN for B2B, Peppol), B2B buyer tax IDs and reverse charge, separate billing addresses (the shipping address is the billing address in v1), HSN/SAC codes on Indian invoices, pro-forma invoices, vendor-issued invoices.

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| One document per confirmed order, exactly once | Consumer group `invoices` on `events:order` (`order.confirmed`); `UNIQUE (order_id, source_ref)` and the partial unique index `invoices_one_per_order` | `test_confirmed_order_gets_one_invoice_under_redelivery` |
| Gapless, monotonic numbers | `UPDATE invoice_series SET next_number = next_number + 1 ... RETURNING` in the issuing transaction; `issued_at = clock_timestamp()` taken after the lock | `test_50_parallel_issues_number_1_to_50_without_gaps`, `test_rolled_back_issue_reuses_the_number` |
| Lines and taxes add up exactly | `allocate()` largest-remainder split (section 3.3) | `test_allocation_sums_to_order_totals` (property) |
| Document kind per country | `invoice_rules` (`invoice` or `receipt`, issuer) | `test_document_kind_follows_destination_country` |
| Tax in the issuer's currency | `local_currency`, `local_tax_amount`, `fx_rate` from `fx_rates` at issue | `test_usd_order_to_germany_states_vat_in_eur` |
| Immutable after issue | `invoices_immutable` and `invoice_lines_immutable` triggers | `test_issued_invoice_cannot_change` |
| Credit notes for refunds, never more than invoiced | `issue_credit_note()`; cumulative shares (section 3.4); row lock on the invoice | `test_partial_credits_add_up_to_the_invoice`, `test_credit_beyond_invoice_is_refused` |
| PDF in a private bucket, 5-minute download for the owner | `jobs:invoices` render job; `GET /api/invoices/:id/pdf` → `302` presigned URL | `test_owner_downloads_pdf`, `test_other_user_gets_404` |
| Retention and deletion | `pii-purge` step (section 5.5); deletion keeps documents | `test_purge_removes_buyer_and_pdf_after_retention_only` |

## 3. Data model

### PostgreSQL

New tables (proposed for `schema.sql`, before the outbox section so `touch_row` is attached by the loop at the end of the file). Verified on `postgres:18` with the full `schema.sql` and `reference-data.sql` loaded:

```sql
CREATE TABLE legal_entities (             -- who issues documents; the platform is the merchant of record
  id, country, name, tax_id,              -- GSTIN, USt-IdNr., numéro de TVA, T + 13 digits (Japan), RFC
  address jsonb, currency,                -- currency the tax authority wants tax reported in
  created_at, updated_at, version
);

CREATE TABLE invoice_rules (              -- per destination country: which document a confirmed order gets
  country PRIMARY KEY, document_kind CHECK (document_kind IN ('invoice', 'receipt')), issuer_id, ...
);

CREATE TABLE invoice_series (             -- gapless numbering: the row lock is taken in the issuing transaction
  id, issuer_id, kind CHECK (kind IN ('invoice', 'receipt', 'credit_note')), fiscal_year,
  prefix CHECK (prefix ~ '^[A-Z0-9-]{1,16}$'), next_number bigint DEFAULT 1, ...,
  UNIQUE (issuer_id, kind, fiscal_year)
);

CREATE TABLE invoices (
  id, kind, series_id, number, display_number UNIQUE, order_id,
  credits_invoice_id,                     -- credit notes only
  source_ref,                             -- 'order.confirmed' or the refund ID: idempotency
  reason, issuer jsonb, buyer jsonb,      -- snapshots; buyer is purged after retention
  currency, subtotal_amount, discount_amount, shipping_amount, tax_amount, tax_inclusive, tax_rate_bps, tax_name, total_amount,
  local_currency, local_tax_amount, fx_rate numeric(24,10),
  issued_at, pdf_key, pdf_sha256, purged_at, created_at, updated_at, version,
  UNIQUE (series_id, number), UNIQUE (order_id, source_ref),
  CHECK ((kind = 'credit_note') = (credits_invoice_id IS NOT NULL)),
  CHECK (total_amount = subtotal_amount - discount_amount + shipping_amount + CASE WHEN tax_inclusive THEN 0 ELSE tax_amount END)
);
CREATE UNIQUE INDEX invoices_one_per_order ON invoices (order_id) WHERE kind <> 'credit_note';

CREATE TABLE invoice_lines (
  invoice_id, line_no, kind CHECK (kind IN ('product', 'shipping')), order_line_no, sku, description, vendor_name,
  quantity, unit_price_amount, line_amount, discount_amount, tax_amount,
  PRIMARY KEY (invoice_id, line_no),
  CHECK (line_amount = quantity * unit_price_amount), CHECK (discount_amount <= line_amount)
);
```

The full statements, with the immutability triggers, go into `schema.sql` with issue 01. Credit notes store **positive** amounts; the kind gives the sign, so the same `CHECK` on the total holds for both.

Verified behaviour on `postgres:18`:

| Statement | Result |
|-----------|--------|
| `BEGIN; UPDATE invoice_series SET next_number = next_number + 1 ... RETURNING next_number - 1; ROLLBACK;` then the same in a committed transaction | both return `1`: the rolled-back number is reused |
| A second invoice for the same order | `invoices_one_per_order` violation |
| Render sets `pdf_key` and `pdf_sha256` on a row where both are NULL | accepted |
| Change `total_amount`, change `pdf_key` again, change `buyer` without `purged_at`, `DELETE` | `invoices are immutable` |
| `UPDATE invoice_lines` | `invoice lines are immutable` |
| Purge: `buyer = {"country": "IN"}`, PDF columns NULL, `purged_at = now()` | accepted (version 3); any later change refused |
| A credit note without `credits_invoice_id` | `invoices_check` violation |

The trigger `invoices_immutable` fires before `touch_row` (triggers run in name order), and compares the row as `to_jsonb` minus the columns that may change.

Reference data (`reference-data.sql`, demo values with fictional ValkeyLand entities): one `legal_entities` row per enabled country (`IN`, `DE`, `FR`, `JP`, `MX`), `invoice_rules` `IN`, `DE`, `FR`, `JP` → `invoice` and `MX` → `receipt` (a Mexican *factura* is a CFDI stamped by a certified provider, out of scope). Series rows are created on first use for the fiscal year.

Fiscal year: India's runs April to March and is labelled by its starting year; the others use the calendar year, in the issuer's time zone (`Asia/Kolkata`, `Europe/Berlin`, `Europe/Paris`, `Asia/Tokyo`, `America/Mexico_City`). Prefixes are short because an Indian GST invoice number may have at most 16 characters (`INV-2027-000001` has 15).

Outbox: aggregate `invoice` (`invoice.issued`, `invoice.rendered`, `invoice.purged`), so notifications and analytics can react. The `outbox.aggregate` list gains `'invoice'`.

### Valkey (`valkey-state`)

The invoices feature uses Valkey for coordination only; documents are business facts and live in PostgreSQL.

| Key | Command | Purpose |
|-----|---------|---------|
| `events:order` | `XREADGROUP GROUP invoices <consumer> COUNT 50 BLOCK 5000 STREAMS events:order >` on a dedicated blocking client | `order.confirmed` → issue; `order.refunded` → credit note |
| `jobs:invoices` | `XADD jobs:invoices MAXLEN ~ 100000 * jobId <uuid> type render attempt 1 traceparent <w3c> payload {"invoiceId"}` | render queue (00-platform job pattern) |
| `lock:job:invoice-render:<invoiceUuid>` | `SET ... <workerId> NX PX 120000`, released with `DELEX ... IFEQ <workerId>` | one render per document at a time |

No `dedupe:` key: issuing is idempotent through `UNIQUE (order_id, source_ref)`, so a redelivered event finds the existing document (00-platform uses `dedupe:` only for non-idempotent effects).

### 3.3 Line allocation (pure Python, `shop/allocation.py`, shared with feature 26 returns: whichever of 26/01 and 27/02 lands first creates it)

The order stores one discount and one tax. Tax law asks for tax per line (and per rate); the order has one rate, so the split is proportional. The discount goes to the coupon-eligible lines (feature 03's rule, deal lines excluded unless `couponsAllowed`, feature 24); the tax goes to every line after discount, plus the shipping line. Verified with 20,000 random orders: shares always add up to the order totals and a line's discount never exceeds its amount.

```python
def allocate(total: int, weights: list[int]) -> list[int]:
    """Split `total` minor units over `weights` in proportion, largest remainder first; ties go to the earlier line.
    The shares always add up to `total`, and a zero weight always gets 0."""
    if total < 0 or any(w < 0 for w in weights):
        raise ValueError("negative amount")
    s = sum(weights)
    if s == 0:
        if total:
            raise ValueError("nothing to allocate to")
        return [0] * len(weights)
    shares = [total * w // s for w in weights]
    rest = total - sum(shares)
    order = sorted(range(len(weights)), key=lambda i: (-(total * weights[i] % s), i))
    for i in order[:rest]:
        shares[i] += 1
    return shares


def invoice_lines(lines, discount, shipping, tax, eligible):
    """lines: [(line_no, qty, unit)], eligible: set of line_no the discount applies to.
    Returns per product line (line_no, line_amount, discount, tax) and the shipping line's tax share."""
    amounts = [q * u for _, q, u in lines]
    disc = allocate(discount, [a if ln in eligible else 0 for (ln, _, _), a in zip(lines, amounts)])
    nets = [a - d for a, d in zip(amounts, disc)] + [shipping]
    taxes = allocate(tax, nets)
    rows = [(ln, a, d, t) for (ln, _, _), a, d, t in zip(lines, amounts, disc, taxes[:-1])]
    return rows, taxes[-1]


assert allocate(100, [1, 1, 1]) == [34, 33, 33]
rows, ship_tax = invoice_lines([(1, 1, 199900)], 19990, 0, 27444, {1})       # feature 10's India example
assert rows == [(1, 199900, 19990, 27444)] and ship_tax == 0
rows, ship_tax = invoice_lines([(1, 1, 89900)], 0, 4900, 14461, set())       # India with shipping 4900
assert rows[0][3] == 13714 and ship_tax == 747
```

Tax in the issuer's currency: `local_tax_amount = money.convert(tax_amount, currency, local_currency, per_pivot, exp)` (17/02, `Decimal`, half up) with the `fx_rates` row read in the issuing transaction; `fx_rate = per_pivot[local] / per_pivot[currency]` is stored so the document can print it. Equal currencies store `1` and the same amount.

### 3.4 Credit notes

`issue_credit_note(conn, order_id, refund_ref, lines=[(order_line_no, qty)], shipping=bool, reason)` is the function feature 26 (returns) and any other refund path call **inside the transaction that records the refund**. It locks the original invoice (`SELECT ... FOR UPDATE`), sums what earlier credit notes already credited per line, and refuses more than was invoiced (`credit_exceeds_invoice`). Each credited line's discount and tax use cumulative floors, so crediting all units in any number of steps gives back exactly the invoiced amounts (verified for 20,000 random splits):

```python
def credit_share(total: int, invoiced_qty: int, credited_before: int, qty: int) -> int:
    """Share of an invoice line amount (`total`: its discount or tax) credited for `qty` more units, after
    `credited_before` units were already credited. Cumulative floors: crediting every unit, in any steps,
    gives back exactly `total`."""
    if not 0 < qty <= invoiced_qty - credited_before:
        raise ValueError("credit_exceeds_invoice")
    after = credited_before + qty
    return total * after // invoiced_qty - total * credited_before // invoiced_qty


assert credit_share(100, 3, 0, 1) + credit_share(100, 3, 1, 1) + credit_share(100, 3, 2, 1) == 100
```

The shipping line is credited whole or not at all. For refund paths that don't share a transaction with PostgreSQL's refund row, the same function runs from the `invoices` consumer on the event `order.refunded`, whose payload is the contract:

```json
{"refundId": "refund:0192d4f0-...", "lines": [{"lineNo": 1, "quantity": 1}], "shipping": false, "reason": "return"}
```

`source_ref` is the refund ID, so the event and a direct call can't both create a credit note. Feature 10's late-payment refunds need no credit note: they refund orders that were never confirmed, which have no invoice.

**Feature 26 hook.** Returns (26 section 5.3) call `app.extensions["credit_notes"].issue(conn, return_id, refund_id)` in their refund-succeeded transaction and default to a no-op. This feature registers `ReturnsCreditNoteIssuer`: it reads the return's `return_items` (`line_no`, received quantity) and whether shipping is refunded (`refund_shipping_amount > 0`), calls `issue_credit_note(conn, order_id, refund_ref="refund:<refundId>", ...)` and returns the display number. The credit note computes the discount and tax shares itself; it then checks that its total equals the return's `refund_amount` and its tax equals `refund_tax_amount`, and raises `credit_note_mismatch` otherwise, so the refund and the tax document can never disagree (26 rolls the refund record back and retries).

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| GET | `/api/orders/:id/invoices` | session (owner) | | `200 {"items": [{"id": "invoice:...", "kind", "displayNumber", "issuedAt", "total": {amount, currency}, "pdfReady": true, "creditsInvoiceId": null}]}` | `400 invalid_id`, `404 order_not_found` (also another user's order) |
| GET | `/api/invoices/:id/pdf` | session (owner), or staff `admin`/`support` | | `302 Location: <presigned GET, 300 s, attachment; filename="<displayNumber>.pdf">`, `Cache-Control: no-store` | `404 invoice_not_found` (also not the owner), `409 invoice_rendering` (`Retry-After: 5`), `410 invoice_purged` |
| GET | `/api/admin/invoices` | staff `admin` or `support` | `?orderId=`, `?number=`, `?cursor=` | `200 {"items": [invoice with lines]}` | `400 validation_error` |

Rate limit (feature 12 rule): `/api/invoices/` 30 per minute per user. The order response of feature 10 gains `"invoice": {"id", "displayNumber", "pdfReady"} | null`, so the orders page needs no second call. Amounts use the HACKATHON pair format; `displayNumber` is shown as is (never localised).

## 5. Flows

### 5.1 Issue on confirm

```mermaid
sequenceDiagram
  autonumber
  participant R as relay
  participant V as valkey-state
  participant C as invoices consumer
  participant P as PostgreSQL
  participant Q as jobs:invoices
  R->>V: XADD events:order order.confirmed
  C->>V: XREADGROUP GROUP invoices
  C->>P: BEGIN, SELECT order, items, coupon, invoice_rules for shipping_country
  C->>P: SELECT invoice already issued for (order, 'order.confirmed')?
  alt exists
    C->>P: ROLLBACK
  else new
    C->>P: INSERT invoice_series ON CONFLICT DO NOTHING (fiscal year)
    C->>P: UPDATE invoice_series SET next_number = next_number + 1 RETURNING number (row lock)
    C->>P: INSERT invoices (issued_at = clock_timestamp()), invoice_lines, outbox invoice.issued, COMMIT
  end
  C->>Q: XADD render job
  C->>V: XACKDEL events:order invoices ACKED IDS 1 id
```

The consumer enqueues the render job after the commit; if it dies in between, the hourly `invoice-render-sweep` CronJob enqueues every row in `invoices_unrendered_idx` older than 5 minutes.

### 5.2 Render

The worker takes `lock:job:invoice-render:<id>`, re-reads the row (skip if `pdf_key` is set), renders the PDF with `fpdf2` and the bundled Noto Sans fonts (Latin, plus Noto Sans JP and Noto Sans Devanagari as fallback fonts for names and addresses), uploads it to `documents/invoices/<YYYY>/<invoiceUuid>.pdf` in `S3_BUCKET_ASSETS` (`ContentType: application/pdf`; the key is the same on every retry), then `UPDATE invoices SET pdf_key, pdf_sha256 WHERE id = :id AND pdf_key IS NULL`, writes `invoice.rendered` to the outbox, and releases the lock with `DELEX ... IFEQ`. The notification consumer sends `invoice.ready {invoiceId, displayNumber}` to the user (no URL in the notification: the URL is created on click). The PDF's creation date is the document's `issued_at`, so a re-render produces the same text.

`documents/` has no CloudFront behaviour (only `/media/*` is served from the assets bucket, ADR 0003) and is not scanned by `assets-orphans`.

The document language is the order's `locale` (`en` or `es` at launch); labels come from `features/invoices/labels/<lang>.json`, amounts are formatted with the order currency's exponent, dates in the issuer's time zone.

### 5.3 Download

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as api
  participant P as PostgreSQL
  participant S as S3 / RustFS
  B->>A: GET /api/invoices/invoice:id/pdf (session cookie)
  A->>P: SELECT invoice JOIN orders WHERE id and (orders.user_id = session user or staff)
  alt no row
    A-->>B: 404 invoice_not_found
  else pdf_key NULL
    A-->>B: 409 invoice_rendering, Retry-After 5
  else
    A->>S: presign GET pdf_key, 300 s, attachment filename
    A-->>B: 302 Location presigned URL
    B->>S: GET (signed)
  end
```

### 5.4 Credit note

Section 3.4: same numbering and snapshot steps with series kind `credit_note`, lines copied from the credited invoice lines with cumulative shares, `credits_invoice_id` set, then a render job.

### 5.5 Retention and account deletion

- **Account deletion** (17/08): documents stay; they are legal records. The anonymised user can't sign in, so only staff can download them. The export (`POST /api/users/me/export`) lists the user's documents with their numbers and totals and adds a 24-hour presigned link per PDF.
- **`pii-purge`** (17/08's daily CronJob) gains a step for documents with `issued_at` older than `ORDER_RETENTION_YEARS`: delete the PDF object first (an S3 delete of a missing key succeeds, so a re-run is safe), then `UPDATE invoices SET buyer = jsonb_build_object('country', buyer->>'country'), pdf_key = NULL, pdf_sha256 = NULL, purged_at = now() WHERE id = :id AND purged_at IS NULL`, and an outbox `invoice.purged`. Totals, numbers and lines stay for accounting statistics. Deleting the object before the row update means a crash leaves at worst a row that still points to a missing object, which the next run fixes; the reverse order could leave personal data in an object nothing points to.

## 6. Consistency, concurrency and failure modes

| Situation | Behaviour |
|-----------|-----------|
| `order.confirmed` delivered twice, or two consumers race | The second insert hits `invoices_one_per_order` / `UNIQUE (order_id, source_ref)`; the transaction rolls back, giving back its number |
| 50 orders confirmed in the same second for one country | They queue on the series row lock (milliseconds each); numbers 1 to 50, `issued_at` in the same order |
| Consumer down for an hour | Orders confirm normally; invoices are issued from the stream backlog (`lag + pending` alert, 00-platform) with their real issue time |
| `fx_rates` older than `FX_MAX_AGE_HOURS` when the currencies differ | Issue is retried with backoff (the job queue) and an alert fires; an invoice is never issued with a stale rate |
| S3 down | Render job retries with backoff, then `jobs:invoices:dead`; the download answers `409 invoice_rendering` |
| Year changes between the lock and the insert | The fiscal year is computed after the lock from `clock_timestamp()` in the issuer's time zone |
| A refund credits more than was invoiced | `credit_exceeds_invoice`; the refund transaction fails as a whole (feature 26 shows the error) |

## 7. Security

- Ownership is checked in the same SQL that loads the invoice; another user's invoice is `404`, not `403`, so IDs can't be probed.
- Presigned URLs live 300 s, carry `attachment` disposition and `application/pdf`, and are never logged (feature 09's redaction list gains `Location` on `/api/invoices/*` responses).
- The buyer snapshot holds a name and an address: it is personal data under retention, covered by the purge, never copied to Valkey, logs or events (outbox payloads carry IDs and totals only).
- The PDF renderer receives plain text only; no HTML or user-supplied fonts, so no template injection.

## 8. Observability

- Metrics: `invoices_issued_total{kind,country}`, `invoice_issue_seconds` (confirm to issue), `invoice_render_total{result}`, `invoices_unrendered` gauge, `credit_notes_total{reason}`.
- Logs: `invoice_issued` (invoice ID, order ID, display number, no buyer data), `invoice_render_failed`, `invoice_purged`.
- Spans: `invoices.issue`, `invoices.render`, `invoices.presign`.

## 9. Test plan (TDD)

1. Unit `test_allocate_*` and property `test_allocation_sums_to_order_totals` (hypothesis), `test_credit_share_cumulative`, `test_fiscal_year_india_april_to_march`, `test_display_number_fits_16_chars`.
2. Integration (PG) the verified rows of section 3: `test_rolled_back_issue_reuses_the_number`, `test_issued_invoice_cannot_change`, `test_render_sets_pdf_once`, `test_purge_update_is_allowed_once`.
3. Integration `test_confirmed_order_gets_one_invoice_under_redelivery`, `test_document_kind_follows_destination_country`, `test_deal_lines_get_no_coupon_share`.
4. Concurrency `test_50_parallel_issues_number_1_to_50_without_gaps` (50 threads, one series): numbers `1..50`, `issued_at` increasing with the number.
5. Integration `test_usd_order_to_germany_states_vat_in_eur`, `test_stale_fx_delays_issue`.
6. Integration (credit) `test_partial_credits_add_up_to_the_invoice`, `test_credit_beyond_invoice_is_refused`, `test_order_refunded_event_and_direct_call_create_one_credit_note`.
7. Integration (RustFS) `test_render_uploads_pdf_and_sets_key`, `test_render_lock_prevents_double_render`, `test_render_sweep_requeues_missed_jobs`, `test_pdf_text_contains_number_lines_and_tax` (text extracted from the PDF).
8. Contract `test_owner_downloads_pdf` (`302`, URL expires in 300 s, `attachment`), `test_other_user_gets_404`, `test_rendering_is_409_with_retry_after`, `test_staff_support_can_download`, `test_purged_is_410`.
9. Integration (privacy) `test_deleted_account_keeps_invoices`, `test_export_lists_invoices_with_links`, `test_purge_removes_buyer_and_pdf_after_retention_only`.
10. Frontend `OrderHistory.test.jsx`: "Invoice" / "Receipt" link when `pdfReady`, "Preparing invoice" otherwise, credit notes listed under the order; mock mode hides the link.

## 10. Issue breakdown

1. [`27-invoices/01`](../../issues/27-invoices/01-legal-entities-and-series.md) Legal entities, rules, series and the document tables
2. [`27-invoices/02`](../../issues/27-invoices/02-issue-on-confirm.md) Issue on `order.confirmed` with gapless numbers and line allocation
3. [`27-invoices/03`](../../issues/27-invoices/03-credit-notes.md) Credit notes: function and `order.refunded` contract
4. [`27-invoices/04`](../../issues/27-invoices/04-pdf-render-job.md) PDF render job and the unrendered sweep
5. [`27-invoices/05`](../../issues/27-invoices/05-download-and-orders-page.md) Download API and the orders page link
6. [`27-invoices/06`](../../issues/27-invoices/06-retention-and-deletion.md) Retention purge, deletion and export
7. [`27-invoices/07`](../../issues/27-invoices/07-staff-invoice-lookup.md) Staff invoice lookup in the console

## 11. Open questions

1. India: GST invoices need HSN codes per line and, for B2B above a turnover threshold, an e-invoice IRN. The catalog has no HSN field; consumer (B2C) invoices are the v1 scope.
2. Mexico: should buyers be able to request a CFDI *factura* through a certified provider (PAC)? v1 issues receipts.
3. B2B buyers (tax ID on the invoice, EU reverse charge) need a checkout field that feature 10 does not have.
4. Object Lock (WORM) on `documents/` in AWS would make the PDFs tamper-evident at the storage level; RustFS support is untested.
