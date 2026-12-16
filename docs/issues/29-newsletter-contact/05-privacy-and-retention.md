---
title: "[Newsletter/Contact] Export, account deletion and the contact-purge retention job"
labels: [backend, feature:newsletter-contact, tdd, database, valkey]
milestone: "M6 Complete shop"
depends_on: ["29-newsletter-contact/01-subscribers-and-double-opt-in", "29-newsletter-contact/03-contact-form", "17-global-commerce/08-export-and-delete", "00-platform/07-job-queue"]
estimate: 2
start: 2027-10-12
due: 2027-10-13
---
## Context

[Feature 29](../../design/features/29-newsletter-contact.md) section 7. Export adds `newsletter` and `contactMessages` (matched by `user_id` or the account email hash). Deletion unsubscribes with reason `account_deleted` and deletes contact messages (replies cascade). CronJob `contact-purge` deletes messages older than `CONTACT_RETENTION_DAYS` (365) and `spam` older than 30 days, under `lock:job:contact-purge`.

## Tests to write first (red)

- [ ] Integration `test_export_includes_newsletter_and_contact` (no token hashes in the export).
- [ ] Integration `test_account_deletion_unsubscribes_and_deletes_messages`, including guest messages sent with the account email before sign-up.
- [ ] Integration `test_contact_purge_after_retention` and `test_spam_purged_after_30_days`.
- [ ] Integration `test_purge_lock_prevents_overlap` (`SET ... NX PX`, `DELEX ... IFEQ`).

## Implementation (green)

- [ ] Export and deletion hooks registered with `features/privacy/`; `flask jobs run contact-purge` CronJob.

## Acceptance criteria

- [ ] A deleted account leaves no subscription address and no contact message behind; old messages expire.

## Out of scope

Legal-hold exceptions.
