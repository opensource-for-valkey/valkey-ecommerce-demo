---
title: "[Contact] Staff inbox: list, read, assign, status with If-Match, reply by email"
labels: [backend, frontend, feature:newsletter-contact, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["29-newsletter-contact/03-contact-form", "21-staff-console/01-staff-shell", "18-ldap/03-staff-sign-in"]
estimate: 4
start: 2027-09-17
due: 2027-09-22
---
## Context

[Feature 29](../../design/features/29-newsletter-contact.md) section 4. `/api/admin/contact-messages*` for staff roles `admin` and `support`. Replies are stored in `contact_replies`, sent through 25-email as `contact_reply` with `Reply-To: SUPPORT_REPLY_TO`, and set the status to `answered`. The staff console gets an inbox module.

## Tests to write first (red)

- [ ] Integration `test_support_can_read_and_reply`; `test_customer_cannot_read_inbox` (`401`); shopper session on `/api/admin/*` → `401`.
- [ ] Contract list filters `status` (default `new`, `open`), `assigned=me`, keyset cursor.
- [ ] Contract `test_patch_requires_if_match` (`428` without, `409 version_conflict` stale).
- [ ] Integration `test_reply_marks_answered_and_sends_with_reply_to`; replying to `spam` → `409 message_closed`.
- [ ] Integration `test_staff_actions_are_logged_with_uid`.
- [ ] Frontend `StaffContactInbox.test.jsx`: list, open, assign to me, reply; message body rendered as text (no HTML).

## Implementation (green)

- [ ] `features/contact/admin_api.py`; metrics `contact_inbox_open`, `contact_first_reply_seconds`.
- [ ] Staff console module `staff/contact/*`; template `contact_reply`.

## Acceptance criteria

- [ ] Support staff can work the inbox end to end and the sender receives the reply.

## Out of scope

Inbound email threading, SLAs.
