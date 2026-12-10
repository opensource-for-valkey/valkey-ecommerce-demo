---
title: "[Global] Personal data export, account deletion and the pii-purge job"
labels: [backend, feature:global, tdd, valkey, security]
milestone: "M5 Insights and AI"
depends_on: ["17-global-commerce/07-consent", "01-auth/03-login", "00-platform/05-outbox-relay", "00-platform/07-job-queue", "00-platform/08-notifications-sse", "00-platform/09-local-dev-stack", "10-checkout/03-payment-and-confirm", "11-delivery/02-delivery-creation-and-assignment"]
estimate: 4
start: 2027-05-28
due: 2027-06-02
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.8, ADR 0016 section 8. A person can download what the shop holds about them and can delete their account. Orders and payments stay for accounting law until `ORDER_RETENTION_YEARS` (7), then `pii-purge` removes the personal fields. `recs.forget_user` (feature 13) is the function in section 5.8 that this issue provides and 13/05 calls.

## Tests to write first (red)

- [ ] `test_export_contains_the_users_data_and_no_password_hash`: sections `user`, `addresses`, `orders` (items, payments, snapshot, money as `{amount, currency}`), `consentEvents`, `notifications`, `agentPreferences`, `agentFeedback`; the text has no `password` and no `$2b$`; another user's rows are absent.
- [ ] `test_export_job_uploads_and_presigned_url_downloads` (RustFS 1.0.7): key `exports/<userId>/<uuidv7>.json`, notification `export.ready` with a URL whose query has `X-Amz-Expires=86400`, the URL downloads the JSON, the same object without a signature is refused.
- [ ] `test_export_endpoint_lock`: `POST /api/users/me/export` answers `202`, a second call while `lock:job:export:<userId>` exists answers `429 export_in_progress`, and the job releases the lock with `DELEX ... IFEQ`.
- [ ] `test_account_deletion_anonymises_and_keeps_orders`: row anonymised (`deleted-<uuid>@deleted.invalid`, empty names, no phone, no country, `status = 'deleted'`, `deleted_at` set), addresses, preferences and notifications deleted, `agent_feedback.comment` set to NULL (rating kept; `user_id` cleared), order and its snapshot kept, consent rows kept, outbox `user.deleted` with `version` 2, `avatarKey` and `emailHash`; the same e-mail registers again; a second deletion raises `NotDeletable`.
- [ ] `test_vendor_or_admin_cannot_self_delete` gives `409 account_not_deletable`; `test_delete_requires_password_and_csrf` (wrong password `401`, no CSRF `403`, no `password` field `400`); `test_delete_revokes_sessions_and_clears_cookie`.
- [ ] `test_valkey_and_graph_cleanup` (Valkey 9.2 and FalkorDB 6.2.1): after `purge_valkey` the user's 16 state keys, the cache key and the `User` node are gone, another user's keys, an unrelated session, trending keys and the `Product` node remain; a second run deletes nothing; `idem:`, `ad_freq:` and `recs_seen:` are removed by `SCAN ... MATCH ... COUNT 500`.
- [ ] `test_privacy_consumer_is_idempotent_and_retried_after_60_seconds`: delivering `user.deleted` twice deletes once; a delayed second pass runs after 60 s through `jobs:delayed`; the avatar object is deleted from S3.
- [ ] `test_pii_purge_nulls_personal_fields_of_old_orders_only`: an 8-year-old order's address becomes `{"country": "IN"}`, delivery drop point `0, 0`, events lose coordinates, pings deleted, totals stay; a recent order is untouched; a second run touches 0 rows.

## Implementation (green)

- [ ] `features/privacy/service.py`: `build_export`, `export_user_job`, `anonymise_user`, `valkey_keys_of`, `forget_user`, `purge_valkey`, `PII_PURGE`, `pii_purge`; views `POST /api/users/me/export` and `DELETE /api/users/me`.
- [ ] Consumer group `privacy` on `events:user` with `dedupe:privacy:<outboxId>`; job queue `jobs:export`; CronJob `pii-purge` (daily) with `ORDER_RETENTION_YEARS`.
- [ ] S3: private `exports/` prefix with no CloudFront behaviour and a 7-day lifecycle rule; presigned `GET` for 24 hours with `ResponseContentDisposition: attachment`.
- [ ] Redaction: add `payload.url` of notifications to the log redaction list (feature 09).
- [ ] Metrics `export_jobs_total{result}`, `account_deletions_total{result}`, `pii_purge_rows_total{table}`.

## Acceptance criteria

- [ ] Deleting an account leaves no e-mail, name, phone, address, avatar or Valkey key of the person (verified by the tests above).
- [ ] The shopper's browser session stops working in the same request.
- [ ] The export and deletion endpoints are documented in the privacy policy text of the operator (outside the repo).

## Out of scope

Erasure from PostgreSQL backups and the replay log (section 11 of the feature document), deletion of vendor and admin accounts, deletion from OpenSearch logs (they expire after 30 days), anonymisation of `events:interaction` entries already written with a `viewerId` (trimmed by `MAXLEN`), legal-hold handling.
