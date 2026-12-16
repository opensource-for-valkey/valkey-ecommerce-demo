---
title: "[Email] EmailProvider (SES, Mailpit, memory), enqueue API (user or address, template, params, headers, idempotency key), jobs:email worker, templates, suppression, email-sweep"
labels: [backend, feature:email, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["00-platform/02-postgres-migrations", "00-platform/07-job-queue", "00-platform/09-local-dev-stack", "17-global-commerce/02-money-and-fx", "17-global-commerce/03-viewer-context", "17-global-commerce/11-log-privacy"]
estimate: 5
start: 2027-07-15
due: 2027-07-21
---
## Context

[Feature 25](../../design/features/25-email.md) sections 3, 5 and 6, and [ADR 0017](../../design/adr/0017-transactional-email.md). This is the delivery core that every other email issue (25/02 to 25/05, 26/05) builds on. Every email is a row in `shop.email_messages` first, written by one enqueue API in the caller's transaction:

```
enqueue(conn, template=, category=, locale=, user_id= | to=, params=, headers=, idempotency_key=, token_purpose=, subject_id=)
```

The `jobs:email` stream carries only `emailId`. At send time the worker:

1. reads the address from `users`, or from `to_address` for a recipient without an account (feature 29 newsletter subscribers);
2. checks `email_suppressions` by category;
3. renders the `<template>/<locale>` template with `params`;
4. adds the allow-listed headers (`List-Unsubscribe`, `List-Unsubscribe-Post`, for RFC 8058 one-click);
5. calls `EmailProvider.send`.

## Tests to write first (red)

- [ ] Migration test: `alembic upgrade head` creates `email_messages`, `email_suppressions` and `users.email_verified_at`. `email_messages` rejects `status = 'sent'` without `sent_at`, an unknown `kind`, and an `address_hash` that is not 64 hex characters. A second row with the same `idempotency_key` violates its unique constraint, while two rows with a NULL key are accepted. `CHECK ((user_id IS NULL) = (to_address IS NOT NULL))` rejects a row with both or neither.
- [ ] Unit `may_send`: bounce blocks every category; complaint and manual allow only `security`.
- [ ] Unit `enqueue`:
  - exactly one of `user_id` and `to`;
  - a header outside `ALLOWED_HEADERS`, or a value with CR or LF or over 2000 characters, raises;
  - an unknown template, or one without a file for the locale, raises;
  - a repeated `idempotency_key` returns `None` and writes nothing.
- [ ] Unit templates:
  - `test_every_template_has_every_enabled_locale`;
  - `test_unknown_locale_falls_back_to_default` (`pt-BR` → `en`, `es-MX` → `es`);
  - `test_html_escapes_user_names` (`<script>` in `first_name`);
  - `test_subject_has_no_newline`;
  - `test_money_rendered_in_order_currency` (JPY 1560 → `¥1,560`, INR 89900 → `₹899.00`).
- [ ] Integration (`MemoryProvider`, real Valkey and PostgreSQL):
  - `test_jobs_email_entry_has_only_email_id` (`XRANGE` fields are `emailId`, `attempt`);
  - `test_explicit_address_email_is_sent_without_an_account`;
  - `test_params_reach_the_template`;
  - `test_worker_mints_token_for_address_without_account` (pointer `email_token_user:<purpose>:<emailHash>`);
  - `test_worker_sends_and_marks_sent`;
  - `test_claimed_row_is_not_sent_twice_by_two_workers`;
  - `test_transient_provider_error_retries_then_dead_letters` (5 attempts, `jobs:email:dead`, row `failed`);
  - `test_permanent_error_marks_failed_without_retry`;
  - `test_suppressed_address_is_not_sent`;
  - `test_deleted_user_email_is_skipped`;
  - `test_sweep_requeues_row_whose_xadd_was_lost`;
  - `test_sweep_ignores_rows_with_five_attempts`.
- [ ] Integration `test_smtp_provider_delivers_to_mailpit`: the message appears in the Mailpit API with the subject, both text and HTML parts, `X-Email-Id`, and, when given, `List-Unsubscribe: <https://...>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
- [ ] Unit `SesProvider` with botocore `Stubber`: `send_email` gets `ConfigurationSetName`, the `EmailTags` `template`, both bodies and the extra headers in `Content.Simple.Headers`. `Throttling` raises `TransientEmailError`, `MessageRejected` raises `PermanentEmailError`.
- [ ] Privacy: `test_email_log_records_have_no_address` (caplog through the 09 JSON formatter).

## Implementation (green)

- [ ] Alembic revision: tables and column from feature 25 section 3, and `touch_row` triggers on both tables.
- [ ] `clients/email.py`: `EmailProvider`, `OutgoingEmail`, `SendResult`, `SesProvider` (boto3 `sesv2`), `SmtpProvider` (`smtplib`, STARTTLS when `SMTP_TLS=true`), `MemoryProvider`; `EMAIL_PROVIDER` chooses one.
- [ ] `features/email/`:
  - `service.py`: `enqueue(...)` with the signature in feature 25 section 3, plus a template registry mapping each template to its category; it returns the ID (or `None` on a repeated key) and runs the `XADD` after the commit;
  - `worker.py` (`handle_email_job`);
  - `templates/<kind>/{en,es}.{subject,txt,html}` for every template in section 1, with return templates as placeholders until 26/05;
  - `render.py` (Jinja2 environment, `match_locale`, 17/02 money formatting, `users.timezone`).
- [ ] Register queue `email` in `platform/queue.py`; CronJob `email-sweep` (`*/5 * * * *`, `lock:job:email-sweep`).
- [ ] `compose.yaml`: service `mailpit` (pin the current release and record it in conventions section 1), ports `127.0.0.1:1025` and `127.0.0.1:8025`. `.env.example`: `EMAIL_PROVIDER=smtp`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SMTP_HOST=mailpit`, `SMTP_PORT=1025`, `SMTP_TLS=false`, `SES_REGION`, `SES_CONFIGURATION_SET`, `PUBLIC_BASE_URL`.
- [ ] Metrics `emails_enqueued_total{template,category}`, `emails_sent_total{template,category,result}`, `email_send_duration_seconds{provider}`; alert rules in the Prometheus config (08/05 format).

## Acceptance criteria

- [ ] `scripts/dev-up.sh` then `flask email send-test <userId>` shows the message in Mailpit at <http://127.0.0.1:8025>.
- [ ] Stopping Mailpit and enqueuing an email: the job retries with backoff, lands in `jobs:email:dead` after 5 attempts, and the row is `failed`. Starting Mailpit and running `flask email retry <emailId>` sends it.
- [ ] No Valkey key or value and no log line contains an `@` after the integration suite (`test_no_address_in_valkey_after_full_flow` helper).

## Out of scope

Verification, reset and order triggers (25/02 to 25/04), feedback webhook and AWS resources (25/05).
