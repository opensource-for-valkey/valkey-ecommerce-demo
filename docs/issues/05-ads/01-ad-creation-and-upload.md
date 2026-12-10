---
title: "[Ads] Vendor ad creation, status changes and presigned creative upload"
labels: [backend, feature:ads, postgres, s3, security, tdd]
milestone: "M3 Search and discovery"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/05-outbox-relay", "01-auth/02-sessions-and-csrf", "17-global-commerce/02-money-and-fx", "06-full-text-search/02-query-builder"]
estimate: 4
start: 2027-03-18
due: 2027-03-23
---
## Context

`docs/design/features/05-ads.md` sections 3, 4 and 7. Vendors create ads for their own vendor only (`users.vendor_id` from the session). `POST /api/ads/image-uploads` allocates the ad ID and returns a presigned PUT for the key `media/ads/<adUuid>/<uuidv7>.<ext>` in the assets bucket; the signature covers `Content-Type`, `Content-Length` and `x-amz-meta-vendor: <vendorUuid>`. `POST /api/ads` accepts the key only when `head_object` shows the caller's vendor in the metadata, an allowed type and size, and the first bytes match the type (magic bytes, as feature 02). The ad row is inserted with the allocated ID (`ON CONFLICT (id) DO NOTHING`, `409 image_already_used`). Money: the request carries `bid` and `dailyBudget` as `{amount, currency}` pairs in minor units of one enabled currency with a fresh `fx:rates` entry; `ads.currency` is stored and never changes (`PATCH` takes only `status`). `target_url` must be a same-site path; the `ads_target_url_check` constraint (`^/([^/\\]|$)`) comes from the base migration.

## Tests to write first (red)

- [ ] Unit: `valid_target_url()` accepts `/shop?sale=summer`, `/`, `/category/sofas`; rejects `//evil.example/x`, `/\evil.example`, `https://evil.example`, `/a b`, and anything over 512 characters.
- [ ] Unit: `keywords()` gives `["office", "chair"]` for `"Office CHAIR, office-chair! x"`, `["ecouteurs", "sans", "fil"]` for `"Écouteurs sans fil"`, five bigrams for `"无线蓝牙耳机"`, `[]` for `"耳"` (it uses `fold_text` from feature 06); at most 20 keywords per ad.
- [ ] Integration (PG): the `schema.sql` constraint rejects `//evil.example` and `/\evil.example` with `check_violation` and accepts `/shop?sale=summer`.
- [ ] `test_vendor_creates_ad_for_own_vendor_only`: a body `vendorId` from a vendor is ignored; an admin must send `vendorId`; a customer gets `403 forbidden`.
- [ ] `test_create_writes_outbox_in_same_transaction`: one `ad.created` outbox row with the row version; none when the insert fails.
- [ ] `test_create_validation`: unknown or archived category, `bid.amount > dailyBudget.amount`, `endsAt <= startsAt`, title over 80 characters each give `400 validation_error` with the field in `details`.
- [ ] Integration (RustFS): `test_presigned_upload_rejects_other_length_type_or_vendor` (PUT with another `Content-Length`, `Content-Type` or `x-amz-meta-vendor` gives `403`); `test_image_uploaded_for_other_vendor_is_rejected` (`400 image_not_found`); `test_missing_object_is_rejected` (`400 image_not_found`); `test_create_rejects_wrong_magic_bytes` (PNG bytes uploaded as `image/jpeg` give `400 image_mismatch`); `test_create_with_used_image_key_is_409` (`image_already_used`, no second outbox row).
- [ ] `test_upload_key_layout`: `imageKey` matches `media/ads/<adUuid>/<uuidv7>.<ext>` and `adId` is `ad:<adUuid>`; the created ad has that ID.
- [ ] `test_create_money_validation`: `bid` and `dailyBudget` in different currencies give `400 currency_mismatch`; a disabled currency or one without a fresh rate gives `400 currency_not_supported`; a JPY ad (`5` / `50000`) and a KWD ad (`5000` / `100000`, 5.000 KWD) are created and the returned document has `{amount, currency}` pairs; PostgreSQL rejects `bid_amount > daily_budget_amount` (`check_violation`) and currency `XXX` (`foreign_key_violation`).
- [ ] `test_currency_cannot_be_changed`: `PATCH` with a `currency` field gives `400 validation_error`.
- [ ] `test_status_transitions`: draft to active, active to paused, paused to active, any to archived; archived to active gives `409 invalid_transition`; another vendor's ad gives `404 ad_not_found`.

## Implementation (green)

- [ ] `features/ads/repo.py`: insert and status update statements with the outbox CTE from the design.
- [ ] `features/ads/api.py`: money pairs in and out (`money.py`, 17-global-commerce/02-money-and-fx), `POST /api/ads/image-uploads`, `POST /api/ads`, `PATCH /api/ads/:adId`.
- [ ] `clients/s3.py`: `ad_image_upload_url()` and `check_ad_image()` from the design (HEAD, vendor metadata, `GET Range bytes=0-11` magic bytes); reuse feature 02's magic-byte table.

## Acceptance criteria

- [ ] No code path lets a vendor write an ad with another `vendor_id`.
- [ ] Bucket stays private; no public ACL is set on uploads. Images are fetched only through CloudFront `/media/*` (OAC, `X-Content-Type-Options: nosniff`; ci-cd).

## Out of scope

- Read model and targeting sets (issue 02).
- Country targeting (`target_countries`) and per-locale titles (`ad_translations`): proposals in `05-ads.md` section 11 that need schema changes.
- The CloudFront `/media/*` behaviour and the local `/media` proxy (00-platform and ci-cd).
