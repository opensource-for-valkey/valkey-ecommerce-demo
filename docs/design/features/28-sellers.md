# 28. Sellers: onboarding, vendor dashboard and vendor storefront

> Not a HACKATHON.md challenge: completes the marketplace around Challenge 2 (vendors own products) and Challenge 4 (vendor leaderboards). Depends on: 00-platform (outbox, projector, job queue, notifications), 01-auth (sessions, CSRF, `users.role`), 02-catalog (product write API, `vendor:<uuid>` read model), 04-trending (`lb:vendor_sales:*`), 10-checkout (`order_items.vendor_id`, `inventory`), 12-rate-limiting (rule rows), 17-global-commerce (currencies, countries, privacy export and deletion), 18-ldap (staff sign-in), 19-storefront-api (API client and adapters), 21-staff-console (staff shell).

## 1. Goal and scope

A shopper who wants to sell on ValkeyMarket applies on `/become-seller`. Staff review the application in the staff console. Approval creates the vendor, turns the applicant into a vendor user, and opens a vendor dashboard where the seller manages their own products, sees the order lines that contain them, follows their sales and leaderboard rank, and gets low-stock alerts. Shoppers browse vendor pages (`/vendor`, `/vendor-details`) from the API instead of the static JSON.

Today the schema already has `vendors`, `users.role IN ('customer','vendor','admin')` with `users.vendor_id`, product writes scoped to `users.vendor_id` (02-catalog section 4), and vendor leaderboards (04-trending section 4). What is missing is how a vendor comes to exist (02 says "vendors change through `flask seed catalog` and SQL migrations"), the vendor-only read endpoints, and the screens.

In scope:

- `seller_applications` in PostgreSQL; submit, view own, withdraw.
- A KYC **stub** behind a `KycProvider` interface (`KYC_PROVIDER=mock`): it checks the shape of the tax ID per country and returns `passed` or `failed` with a `mock-...` reference. No documents are uploaded, no identity is verified.
- Staff review: list, approve, reject (staff role `admin`, feature 18). Approval creates the `vendors` row, links the user (`role = 'vendor'`, `vendor_id`), writes `vendor.created` and `user.updated` to the outbox, and notifies the applicant.
- Vendor-scoped API under `/api/vendor/*`: own products including drafts, own order lines, monthly sales, low-stock list and settings. Product create and edit reuse `POST /api/products` and `PATCH /api/products/:id` unchanged.
- Low-stock alerts: the `low-stock` CronJob, at most one alert per product per 24 hours.
- Public vendor pages: `GET /api/vendors`, `GET /api/vendors/:id` (the `vendor:<uuid>` read model), `GET /api/vendors/:id/products` (exists, 02).
- Frontend: the application form on `/become-seller`, `/vendor/dashboard/*` screens, the staff review screen in the staff console, and the vendor pages on the API.

Out of scope: payouts, commissions and settlement (the application records a `payout_currency` only); real KYC (document upload, sanctions screening); several users per vendor (v1 links only the applicant); vendor self-service edits to the vendor profile after approval (staff edit via SQL, then `flask projections rebuild vendor`); suspending a vendor's products from listings (a suspended vendor's writes are refused, its products stay listed until staff archive them); vendor access to shopper names, emails or addresses.

```mermaid
flowchart LR
  S[Shopper on /become-seller] -->|POST /api/seller-applications| API
  API --> KYC[KycProvider mock]
  API --> PG[(seller_applications)]
  ST[Staff console] -->|approve| API
  API -->|one transaction| V[(vendors + users + outbox)]
  V -. outbox .-> P[projector] --> VR[(vendor:uuid JSON)]
  V -. outbox .-> N[notify consumer] --> NS[(notifications:userId)]
  D[Vendor dashboard] -->|/api/vendor/*| API
  D -->|POST/PATCH /api/products| API
  CJ[low-stock CronJob] --> PG
  CJ --> NS
```

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| A signed-in customer can apply to sell | `POST /api/seller-applications` (section 4), `seller_applications` (section 3) | `test_customer_submits_application` |
| One open application per user | Partial unique index `seller_applications_one_open` | `test_second_open_application_is_409` |
| Admins and existing vendors can't apply | Service check on `users.role` | `test_vendor_or_admin_cannot_apply` |
| Slug unique across vendors | Checked at submit and enforced by `vendors.slug UNIQUE` at approval | `test_slug_taken_at_submit_is_409`, `test_slug_taken_at_approval_is_409` |
| KYC is a stub that can be replaced | `KycProvider` protocol, `MockKyc` | `test_mock_kyc_rules`, `test_approval_requires_kyc_passed` |
| Staff review queue | `GET /api/admin/seller-applications` (staff `admin`) | `test_staff_lists_submitted_applications` |
| Approval creates the vendor and links the user atomically | One PostgreSQL transaction (section 5.2); outbox `vendor.created`, `user.updated` | `test_approval_creates_vendor_links_user_and_writes_outbox`, `test_approval_is_all_or_nothing` |
| Approval races are closed | `UPDATE ... WHERE status = 'submitted' AND version = :v` | `test_two_staff_approving_at_once_one_wins` |
| A vendor can manage only its own products | Product write API (02) scopes by `users.vendor_id`; `GET /api/vendor/products` filters by the actor's vendor | `test_vendor_lists_only_own_products_including_drafts`, `test_vendor_cannot_patch_other_vendors_product` (02) |
| A vendor sees only its own order lines, without shopper PII | `order_items.vendor_id = :actor_vendor_id`, response has no name, email, phone or address | `test_vendor_order_lines_are_scoped`, `test_vendor_order_lines_have_no_pii` |
| Vendor sales and rank | `GET /api/vendor/sales` (exact per-currency totals from PostgreSQL) plus `GET /api/leaderboards/vendors` (04) | `test_vendor_sales_match_order_items`, `test_vendor_sees_own_rank_only` (04) |
| Low-stock alerts | `low-stock` CronJob, `lowstock_alerted:<productId>` | `test_low_stock_alert_once_per_day`, `test_alert_goes_only_to_the_vendors_users` |
| Role changes take effect without signing in again | Vendor routes read `users.role, vendor_id` from PostgreSQL per request (section 6) | `test_approved_user_reaches_dashboard_without_relogin` |
| Suspended vendors can't write | Actor check `vendors.status = 'active'` | `test_suspended_vendor_writes_are_403` |
| Public vendor pages from the API | `GET /api/vendors`, `GET /api/vendors/:id` | `test_vendor_list_shows_active_vendors_only`, `test_vendor_detail_has_no_email_or_phone` |
| Export and deletion cover applications | Privacy hooks (section 7) | `test_export_includes_seller_applications`, `test_deletion_removes_open_applications` |

## 3. Data model

### PostgreSQL

Read: `vendors`, `users` (`role`, `vendor_id`, `CHECK ((role = 'vendor') = (vendor_id IS NOT NULL))`), `products`, `inventory`, `orders`, `order_items` (`vendor_id`, indexed), `currencies`, `countries`.

New in `schema.sql` (verified on `postgres:18` after `schema.sql` and `reference-data.sql`; results under the block):

```sql
ALTER TABLE vendors
  ADD COLUMN payout_currency      char(3) REFERENCES currencies (code),       -- set from the approved application; payouts are out of scope
  ADD COLUMN low_stock_threshold  integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold BETWEEN 0 AND 10000);

CREATE TABLE seller_applications (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id          uuid NOT NULL REFERENCES users (id),
  business_name    text NOT NULL CHECK (length(business_name) BETWEEN 2 AND 120),
  slug             text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 60),
  email            text NOT NULL CHECK (position('@' IN email) > 1),           -- business contact, copied to vendors.email
  phone            text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),                -- E.164
  line1            text NOT NULL,
  line2            text NOT NULL DEFAULT '',
  city             text NOT NULL,
  region           text NOT NULL DEFAULT '',
  postal_code      text NOT NULL DEFAULT '',
  country          char(2) NOT NULL REFERENCES countries (code),
  payout_currency  char(3) NOT NULL REFERENCES currencies (code),
  tax_id           text CHECK (length(tax_id) BETWEEN 1 AND 40),
  website          text CHECK (website ~ '^https://' AND length(website) <= 200),
  description      text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  terms_version    text NOT NULL,
  kyc_status       text NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending', 'passed', 'failed')),
  kyc_reference    text,                                                        -- provider reference; 'mock-...' from the stub
  status           text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'withdrawn')),
  reject_reason    text CHECK (length(reject_reason) BETWEEN 1 AND 500),
  reviewed_by      text,                                                        -- staff uid (LDAP) or 'user:<uuid>' of an admin
  reviewed_at      timestamptz,
  vendor_id        uuid REFERENCES vendors (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'approved') = (vendor_id IS NOT NULL)),
  CHECK ((status = 'rejected') = (reject_reason IS NOT NULL)),
  CHECK ((status IN ('approved', 'rejected')) = (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL)),
  CHECK (status <> 'approved' OR kyc_status = 'passed')
);
CREATE INDEX seller_applications_user_idx   ON seller_applications (user_id, id DESC);
CREATE INDEX seller_applications_status_idx ON seller_applications (status, id);
CREATE INDEX seller_applications_vendor_idx ON seller_applications (vendor_id);
CREATE UNIQUE INDEX seller_applications_one_open ON seller_applications (user_id) WHERE status = 'submitted';
CREATE TRIGGER touch_row BEFORE UPDATE ON seller_applications FOR EACH ROW EXECUTE FUNCTION touch_row();
```

The `touch_row` trigger is created explicitly because the `DO` block at the end of `schema.sql` runs before this section would be appended; if the section is placed above that block instead, drop the explicit `CREATE TRIGGER`.

Verified: a second `submitted` application for the same user fails with `seller_applications_one_open`; a `rejected` row without `reject_reason` fails (`seller_applications_check1`); `approved` without `vendor_id` fails (`seller_applications_check`); `approved` with `kyc_status = 'failed'` fails (`seller_applications_check3`); `slug = 'Acme Shop'` fails `seller_applications_slug_check`; the approved update moved `version` from 2 to 3 (trigger); `UPDATE users SET role = 'vendor', vendor_id = ...` passed the existing role check; `vendors.low_stock_threshold` defaulted to 5.

No outbox aggregate is added: applications have no read model. Approval writes the existing `vendor` and `user` aggregates.

### Valkey

| Key | Type | TTL | Commands (verified on `valkey/valkey-bundle:9.2-alpine`) |
|-----|------|-----|----------------------------------------------------------|
| `vendor:<uuid>` | JSON read model (02, unchanged fields plus `status`) | none | `JSON.GET vendor:<uuid> '$["id","name","status"]'` → `["vendor:a","Acme","active"]` |
| `lb:vendor_sales:<YYYYMM>` | Sorted set (04, read only) | 400 days | `ZREVRANK lb:vendor_sales:202612 vendor:a WITHSCORE` → `1`, `500` |
| `lowstock_alerted:<productId>` | String `1` (**new**) | 24 h | `SET lowstock_alerted:<p> 1 NX EX 86400` → `OK`, then nil on the second call; `DEL` when stock rises above the threshold again |
| `notifications:<userId>` | Stream (00, unchanged) | 90 days | `XADD notifications:<userId> MAXLEN ~ 200 * kind vendor.low_stock payload <json>`, `EXPIRE ... 7776000`, `PUBLISH notify:<userId> <entryId>` |
| `lock:job:low-stock` | String (00, `lock:job:<name>`) | job timeout | `SET lock:job:low-stock <owner> NX PX 600000` |
| `cache:v1:vendors:<sha256(query + currency + locale + country)>` | String on `valkey-cache` (existing `cache:v1:<route>:...` row) | 60 s | `SET ... EX 60` |

The vendor read model gains `status` and `country` from `vendors` (projector change in issue 05); it never carries `email`, `phone`, `payout_currency`, the address lines, or `low_stock_threshold`.

## 4. API

`actor` below is `(user_id, role, vendor_id, vendor_status)` read from PostgreSQL per request on these routes (section 6). Errors use the conventions format.

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/seller-applications` | session, CSRF, role `customer` | `{businessName, slug, email, phone?, address: {line1, line2?, city, region?, postalCode?, country}, payoutCurrency, taxId?, website?, description?, acceptTerms: true, termsVersion}` | `201 {id: "sellerapp:<uuid>", status: "submitted", kycStatus, createdAt}` | `400 validation_error` (postal code against `countries.postal_code_regex`, E.164 phone, `https://` website), `400 unsupported_country`, `400 unsupported_currency`, `403 forbidden` (vendor or admin), `409 application_open`, `409 slug_taken`, `409 terms_version_mismatch` (`details.current`), `429` (rule `/api/seller-applications`) |
| GET | `/api/seller-applications/me` | session | | `200 {items: [{id, businessName, slug, status, kycStatus, rejectReason, vendorId, createdAt, reviewedAt}]}` newest first | `401` |
| POST | `/api/seller-applications/:id/withdraw` | session, CSRF, owner | | `200 {id, status: "withdrawn"}` | `404 not_found` (missing or another user's), `409 not_submitted` |
| GET | `/api/admin/seller-applications` | staff `admin` | `?status=submitted\|approved\|rejected\|withdrawn` (default `submitted`), `limit`, `cursor` (keyset on `id`) | `200 {items: [{id, user: {id, firstName, lastName}, businessName, slug, email, phone, address, country, payoutCurrency, taxId, website, description, kycStatus, kycReference, status, version, createdAt}], nextCursor}` | `401`, `403` |
| POST | `/api/admin/seller-applications/:id/approve` | staff `admin`, CSRF | `{expectedVersion}` | `200 {id, status: "approved", vendorId: "vendor:<uuid>"}` | `404`, `409 not_submitted`, `409 version_conflict`, `409 slug_taken`, `409 user_not_eligible` (the user became admin, was disabled or deleted), `422 kyc_not_passed` |
| POST | `/api/admin/seller-applications/:id/reject` | staff `admin`, CSRF | `{expectedVersion, reason}` (1 to 500 characters, shown to the applicant) | `200 {id, status: "rejected"}` | `404`, `409 not_submitted`, `409 version_conflict`, `400 validation_error` |
| POST | `/api/admin/vendors/:id/suspend`, `/reactivate` | staff `admin`, CSRF | `{reason}` | `200 {id, status}` | `404`, `409 no_change` |
| GET | `/api/vendor/me` | session, actor role `vendor` | | `200 {vendor: {id, name, slug, status, verified, country, payoutCurrency, lowStockThreshold, joinedAt}}` | `401`, `403 forbidden` (not a vendor) |
| PATCH | `/api/vendor/settings` | vendor, CSRF, vendor `active` | `{lowStockThreshold: 0..10000}` | `200` as `/api/vendor/me` | `400 validation_error`, `403 vendor_suspended` |
| GET | `/api/vendor/products` | vendor | `?status=draft\|active\|archived` (repeatable), `limit`, `cursor` (keyset `[updated_at, id]`) | `200 {items: [{id, sku, name, status, price: {amount, currency}, available, onHand, reserved, version, updatedAt}], nextCursor}` (catalog currency, as stored, like the write responses of 02) | `401`, `403` |
| GET | `/api/vendor/order-lines` | vendor | `?from=YYYY-MM-DD&to=YYYY-MM-DD` (UTC, at most 92 days), `?status=confirmed\|shipped\|delivered\|cancelled`, `limit`, `cursor` (keyset `[order id, line_no]` descending) | `200 {items: [{orderId, lineNo, orderStatus, confirmedAt, shippingCountry, productId, sku, name, quantity, unitPrice: {amount, currency}, lineTotal: {amount, currency}}], nextCursor}` | `400 invalid_range`, `401`, `403` |
| GET | `/api/vendor/sales` | vendor | `?month=YYYYMM` (default current UTC month, at most 12 back) | `200 {month, byCurrency: [{currency, orders, units, gross: {amount, currency}}], reporting: {amount, currency}, rank: {rank, of}}`; `byCurrency` is exact from PostgreSQL, `reporting` and `rank` come from `lb:vendor_sales:<YYYYMM>` (approximate, 04 section 3) | `400 invalid_month`, `401`, `403` |
| GET | `/api/vendor/low-stock` | vendor | | `200 {threshold, items: [{productId, sku, name, available}]}` sorted by `available` | `401`, `403` |
| GET | `/api/vendors` | none | `?country=CC`, `limit` 1 to 100, `cursor` (keyset on `name, id`) | `200 {items: [{id, name, slug, logo, rating, verified, country, productCount}], nextCursor}`, active vendors only; cached 60 s | `400 invalid_cursor` |
| GET | `/api/vendors/:id` | none | `:id` is `vendor:<uuid>` or a slug | `200 {id, name, slug, logo, rating, verified, country, joinedAt}` from `vendor:<uuid>` | `404 not_found` (missing, suspended or archived) |

Product create and edit stay on `POST /api/products` and `PATCH /api/products/:id` (02-catalog section 4). This feature adds one rule there: a vendor whose `vendors.status` is not `active` gets `403 vendor_suspended` (issue 03 adds the check to the shared actor resolver, so 02 does not change its SQL).

Rate-limit rule (row for `rate_limit_rules`, feature 12): `('/api/seller-applications', 0, 3, 86400, 'sliding')`. `/api/vendor/` falls under the default `/api` rule; the trailing-slash rule of feature 12 keeps `/api/vendor/` and `/api/vendors/` apart.

## 5. Flows

### 5.1 Submit an application

```mermaid
sequenceDiagram
  participant B as Browser /become-seller
  participant A as Flask api
  participant K as KycProvider (mock)
  participant P as PostgreSQL
  B->>A: POST /api/seller-applications (session, CSRF)
  A->>A: rate limit rule, validate body, country and currency enabled
  A->>P: SELECT role, status FROM users WHERE id = :uid
  A->>P: SELECT 1 FROM vendors WHERE slug = :slug
  A->>K: check(country, taxId, businessName)
  K-->>A: passed or failed, reference
  A->>P: INSERT seller_applications (unique open per user)
  P-->>A: row or unique violation (409 application_open)
  A-->>B: 201 {id, status: submitted, kycStatus}
```

`MockKyc` rules, chosen so demos and tests can produce both results: `failed` when `taxId` starts with `FAIL`, when the business name is on a small denylist in the test fixtures, or when a `taxId` is given and does not match the country pattern (`IN` GSTIN `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`, `MX` RFC `^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$`, EU VAT `^[A-Z]{2}[0-9A-Z]{2,12}$`, otherwise any 1 to 40 characters); otherwise `passed`. The reference is `mock-<uuid4 hex>`. A real provider would be asynchronous: the interface returns `pending` and a later webhook sets `kyc_status`; the approval rule (`kyc_status = 'passed'`) already covers it.

```python
from typing import Literal, Protocol

KycResult = tuple[Literal["pending", "passed", "failed"], str]

class KycProvider(Protocol):
    def check(self, *, country: str, tax_id: str | None, business_name: str) -> KycResult: ...
```

### 5.2 Approve

```mermaid
sequenceDiagram
  participant S as Staff console
  participant A as Flask api
  participant P as PostgreSQL
  participant R as relay + projector
  participant N as notify consumer
  S->>A: POST /api/admin/seller-applications/:id/approve {expectedVersion}
  A->>P: BEGIN
  A->>P: SELECT ... FROM seller_applications WHERE id = :id FOR UPDATE
  A->>P: SELECT role, status FROM users WHERE id = :user_id FOR UPDATE
  A->>P: INSERT INTO vendors (...) RETURNING id
  A->>P: UPDATE users SET role = 'vendor', vendor_id = :vid
  A->>P: UPDATE seller_applications SET status = 'approved', vendor_id, reviewed_by, reviewed_at WHERE version = :v
  A->>P: INSERT outbox vendor.created, user.updated, user.seller_approved
  A->>P: COMMIT
  A-->>S: 200 {status: approved, vendorId}
  R->>R: vendor:<uuid>, user:<uuid> read models
  N->>N: notifications row + XADD notifications:<userId> + PUBLISH notify:<userId>
```

The approval SQL, in one transaction (parameter names as in the service):

```sql
SELECT a.*, u.role, u.status AS user_status
FROM shop.seller_applications a JOIN shop.users u ON u.id = a.user_id
WHERE a.id = :id
FOR UPDATE OF a, u;

INSERT INTO shop.vendors (name, slug, email, phone, line1, line2, city, region, postal_code, country, payout_currency, verified)
VALUES (:business_name, :slug, :email, :phone, :line1, :line2, :city, :region, :postal_code, :country, :payout_currency, true)
RETURNING id;

UPDATE shop.users SET role = 'vendor', vendor_id = :vendor_id
WHERE id = :user_id AND role = 'customer' AND status = 'active';

UPDATE shop.seller_applications
SET status = 'approved', vendor_id = :vendor_id, reviewed_by = :reviewer, reviewed_at = now()
WHERE id = :id AND status = 'submitted' AND version = :expected_version
RETURNING version;
```

Errors, decided from the locked row before any write: status not `submitted` → `409 not_submitted`; `version` differs → `409 version_conflict`; `kyc_status <> 'passed'` → `422 kyc_not_passed`; user not an active customer → `409 user_not_eligible`. A unique violation on `vendors.slug` rolls back the transaction and returns `409 slug_taken` (staff can reject with a reason, and the applicant reapplies with another slug). `verified = true` means "passed the (stub) KYC", which is what the storefront badge already shows.

The outbox carries `user.seller_approved {applicationId, vendorId}` for the `notify` group (00-platform/10), which writes the durable `notifications` row of kind `seller.approved` and the stream entry. Rejection writes `user.seller_rejected {applicationId, reason}` the same way. Both use the `user` aggregate so ordering per user is kept.

### 5.3 Low-stock alerts

```mermaid
sequenceDiagram
  participant C as low-stock CronJob (every 15 min)
  participant P as PostgreSQL
  participant V as valkey-state
  C->>V: SET lock:job:low-stock <owner> NX PX 600000
  C->>P: SELECT products at or below their vendor threshold
  loop each product at or below
    C->>V: SET lowstock_alerted:<productId> 1 NX EX 86400
    alt OK (first alert in 24 h)
      C->>P: INSERT notifications for each vendor user
      C->>V: XADD notifications:<userId> ..., EXPIRE, PUBLISH notify:<userId>
    else nil
      C->>C: skip
    end
  end
  C->>V: DEL lowstock_alerted:<p> for products back above the threshold
  C->>V: DELEX lock:job:low-stock IFEQ <owner>
```

```sql
SELECT p.id, p.vendor_id, p.sku, p.name, i.on_hand - i.reserved AS available, v.low_stock_threshold
FROM shop.products p
JOIN shop.inventory i ON i.product_id = p.id
JOIN shop.vendors v ON v.id = p.vendor_id
WHERE p.status = 'active' AND v.status = 'active'
  AND i.on_hand - i.reserved <= v.low_stock_threshold;
```

PostgreSQL is used rather than `stock:<productId>` because the gate counter can be briefly behind during reconciliation (10-checkout section 5.6), and an alert is a business message. A threshold of `0` alerts only on sold out. The "back above" set is the previous run's alerted products that are no longer in the result; the job reads it from the `lowstock_alerted:*` keys it set (`SCAN 0 MATCH lowstock_alerted:* COUNT 500`), bounded by the number of products at or below threshold in the last 24 hours.

## 6. Consistency, concurrency and failure modes

| Case | Behaviour |
|------|-----------|
| Two staff approve the same application | Both lock the row; the second sees `status = 'approved'` and gets `409 not_submitted`. Without the lock, `WHERE version = :expected_version` would still let only one update win |
| Approval fails after the vendor insert (slug taken, user disabled meanwhile) | The transaction rolls back: no vendor, no role change, no outbox row |
| The applicant is signed in while approved | Vendor routes and the product write API resolve the actor from PostgreSQL (`SELECT role, vendor_id, v.status FROM users u LEFT JOIN vendors v ...`) on every request, so the next request works without signing in again. `GET /api/auth/me` reads the `user:<uuid>` read model and shows `role: vendor` once the projector catches up (normally under a second); the dashboard link appears then |
| Relay or projector down after approval | The vendor exists and can write products (PostgreSQL); the public vendor page returns `404` until `vendor:<uuid>` is projected. The outbox rows are published when the relay recovers |
| Notify consumer down | The applicant sees the status on `/api/seller-applications/me` (PostgreSQL); the notification arrives on recovery |
| Low-stock job dies mid-run | The lock expires; the next run repeats. Products already alerted keep their `lowstock_alerted` key, so nobody gets a second alert. A crash between `SET ... NX` and the notification insert loses that one alert for 24 h; accepted (the dashboard's low-stock list is always current) |
| Valkey down during the low-stock job | The job fails and retries at the next schedule; no alert without the dedupe key (no duplicates) |
| A vendor is suspended while editing | The next write gets `403 vendor_suspended`; reads keep working so the vendor can see their data |
| A vendor user deletes their account | Refused by 17/08 (`test_vendor_or_admin_cannot_self_delete`); staff unlink first |

## 7. Security

- **Ownership comes from the session, never from the request.** `/api/vendor/*` takes no vendor ID parameter. Every query has `vendor_id = :actor_vendor_id` in its `WHERE` clause, as in the product write SQL of 02, so there is no check-then-act gap. `GET /api/vendor/order-lines` joins `orders` only for `status`, `confirmed_at` and `shipping_country`; it never selects `shipping_address`, `user_id` or payment columns.
- **Applicant data is PII.** `seller_applications` holds a business contact and address. It is not copied to Valkey or logs; the vendor read model carries no email, phone, address or payout currency. The staff list is `admin` only (not `support`).
- **Role changes** only happen in the approval transaction (and staff SQL). A customer can't become a vendor through `PATCH /api/users/me` (01 ignores `role`).
- **Abuse**: the rate-limit rule allows 3 submissions per user per day, the partial unique index allows one open application, and the description is plain text (the frontend renders it as text, never HTML).
- **CSRF** on every unsafe route (conventions section 8); staff routes use the staff session and its CSRF token (18).
- **Privacy** (17/08): export adds `sellerApplications` (all columns except `kyc_reference`). Account deletion deletes the user's `submitted`, `rejected` and `withdrawn` applications in the deletion transaction (an approved one blocks self-deletion already). `pii-purge` deletes `rejected` and `withdrawn` applications older than 2 years.
- Valkey ACL: covered by the `app-api` and `app-worker` roles of 00-platform section 7; this feature needs `vendor:*`, `lb:vendor_sales:*` (read), `lowstock_alerted:*`, `notifications:*`, `lock:job:*` and the channel `notify:*`.

## 8. Observability

- Metrics: `seller_applications_total{result="submitted|approved|rejected|withdrawn"}`, `seller_kyc_total{result="passed|failed|pending"}`, `vendor_low_stock_alerts_total`, `vendor_low_stock_products` (gauge, set by the job), `vendor_api_requests_total{route,status}` comes from the shared HTTP metrics (08).
- Log events: `seller.application.submitted` (`applicationId`, `country`, `kycStatus`), `seller.application.approved` (`applicationId`, `vendorId`, `reviewer`), `seller.application.rejected` (`applicationId`, `reviewer`), `vendor.suspended`, `vendor.low_stock.alerted` (`productId`, `vendorId`, `available`). None carries the business email, phone, address or tax ID.
- Trace spans: `seller.submit`, `seller.kyc`, `seller.approve`, `vendor.low_stock.run`.
- Alert: `seller_applications_total{result="submitted"}` minus reviewed above 20 for 2 days (review backlog, a warning).

## 9. Test plan (TDD)

1. Unit `test_mock_kyc_rules`: `FAIL...` fails, an invalid GSTIN for `IN` fails, a valid one passes, no tax ID passes, the reference starts with `mock-`.
2. Unit `test_application_body_validation`: slug pattern, `https://` website, E.164 phone, postal code against the country regex, `acceptTerms` must be `true`.
3. Integration (PG) `test_customer_submits_application`, `test_second_open_application_is_409`, `test_vendor_or_admin_cannot_apply`, `test_slug_taken_at_submit_is_409`, `test_terms_version_mismatch_is_409`, `test_withdraw_then_reapply`.
4. Contract `POST /api/seller-applications` without a session → `401`; without CSRF → `403 csrf_failed`; the 4th submission in a day → `429` with `Retry-After`.
5. Integration (PG + Valkey) `test_approval_creates_vendor_links_user_and_writes_outbox` (vendor row, `users.role = 'vendor'`, three outbox rows), `test_approval_is_all_or_nothing` (slug taken at approval leaves no vendor and the user a customer), `test_approval_requires_kyc_passed`, `test_two_staff_approving_at_once_one_wins` (two threads), `test_reject_requires_reason`, `test_staff_support_role_cannot_review`.
6. Integration `test_applicant_notified_on_approval_and_rejection` (notify consumer writes `seller.approved` and `seller.rejected`).
7. Integration `test_approved_user_reaches_dashboard_without_relogin`: the same session gets `200` on `/api/vendor/me` right after approval.
8. Authorization suite (one test per route, vendor A against vendor B's data): `test_vendor_lists_only_own_products_including_drafts`, `test_vendor_order_lines_are_scoped`, `test_vendor_order_lines_have_no_pii` (response keys checked against an allowlist), `test_vendor_low_stock_is_scoped`, `test_vendor_routes_take_no_vendor_id` (a `vendorId` query parameter is ignored), `test_customer_gets_403_on_vendor_routes`, `test_suspended_vendor_writes_are_403`.
9. Integration `test_vendor_sales_match_order_items`: three confirmed orders in INR, JPY and EUR give `byCurrency` equal to the SQL sum; `rank` equals `ZREVRANK lb:vendor_sales:<YYYYMM> <vendorId> WITHSCORE` plus one.
10. Integration `test_low_stock_alert_once_per_day` (`SET ... NX EX 86400` returns nil on the second run), `test_alert_goes_only_to_the_vendors_users`, `test_alert_rearms_when_stock_recovers` (key deleted, the next drop alerts), `test_threshold_zero_alerts_only_when_sold_out`.
11. Integration `test_vendor_list_shows_active_vendors_only`, `test_vendor_detail_by_slug_and_id`, `test_vendor_detail_has_no_email_or_phone`, `test_vendor_list_is_cached_60s`.
12. Integration (privacy) `test_export_includes_seller_applications`, `test_deletion_removes_open_applications`.
13. Frontend: `SellerApplicationForm.test.jsx` (field errors from the server's `details`), `VendorDashboard.test.jsx` (routes guarded by role, low-stock badge), `StaffSellerReview.test.jsx` (approve sends `expectedVersion`, `409 version_conflict` reloads), `VendorPage.test.jsx` (mock and API adapters).
14. End-to-end (Playwright): apply → staff approves → the same browser opens the dashboard → creates a draft product → publishes it → the product appears on the vendor page.

## 10. Issue breakdown

- [`28-sellers/01`](../../issues/28-sellers/01-seller-applications.md) Seller applications and the KYC stub
- [`28-sellers/02`](../../issues/28-sellers/02-approval-and-vendor-creation.md) Staff review: approve, reject, suspend
- [`28-sellers/03`](../../issues/28-sellers/03-vendor-scoped-api.md) Vendor API: products, order lines, sales, and the authorization suite
- [`28-sellers/04`](../../issues/28-sellers/04-low-stock-alerts.md) Low-stock alerts
- [`28-sellers/05`](../../issues/28-sellers/05-vendor-storefront-api.md) Public vendor pages on the API
- [`28-sellers/06`](../../issues/28-sellers/06-seller-frontend.md) Become-seller form, vendor dashboard and staff review screen

## 11. Open questions

- Several users per vendor (a `vendor_members` table with roles) would replace `users.vendor_id`; deferred until a vendor asks for it.
- Should a suspended vendor's products leave listings automatically? It needs `vendorStatus` in the product search document (06) and a re-projection of every product of the vendor; deferred.
