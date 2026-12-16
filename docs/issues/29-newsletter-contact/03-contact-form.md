---
title: "[Contact] POST /api/contact: stored message, honeypot, per-IP rule, daily cap, dedupe, acknowledgement email"
labels: [backend, feature:newsletter-contact, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["25-email/01-email-delivery", "12-rate-limiting/01-rules-and-sync", "17-global-commerce/11-log-privacy", "01-auth/02-sessions-and-csrf"]
estimate: 3
start: 2027-08-23
due: 2027-08-25
---
## Context

[Feature 29](../../design/features/29-newsletter-contact.md) section 5.3. Rule `('/api/contact', 3, 5, 3600, 'sliding')`; honeypot `website` (filled → fake `202`, nothing stored); `INCREX contact_sends:<emailHash>:<YYYYMMDD> EX 86400 ENX UBOUND 5`; `SET contact_dedupe:<hash> contact:<id> NX EX 600` and `GET` on nil to return the first reference; `ip_prefix` from `truncate_ip`. The `contact_ack` email has the reference and topic, never the submitted text.

## Tests to write first (red)

- [ ] Integration (PG) `test_contact_constraints`: body 10 to 5000; `order_id` needs `user_id`.
- [ ] Contract `test_contact_message_stored_and_acknowledged`; the ack email contains no name, subject or body.
- [ ] Contract `test_contact_order_must_belong_to_sender` (`403`).
- [ ] Contract `test_honeypot_stores_nothing` (`202`, no row, `contact_honeypot_total` + 1).
- [ ] Integration `test_contact_rate_limited_per_ip`; `test_contact_daily_cap_per_address` (`[5, 0]` → `429 too_many_messages`).
- [ ] Integration `test_identical_resubmission_returns_same_reference`.
- [ ] Integration `test_valkey_down_contact_is_still_stored` (cap and dedupe fail open).
- [ ] Integration `test_contact_ip_is_truncated` (`203.0.113.0/24`).
- [ ] Unit `test_contact_dedupe_hash_ignores_trailing_whitespace`.
- [ ] Integration `test_contact_logs_carry_no_pii` (no email, name, subject or body in `logs:app`).

## Implementation (green)

- [ ] Migration: `contact_messages`, `contact_replies`.
- [ ] `features/contact/service.py`, `api.py`, `keys.py`; template `contact_ack` (`en`, `es`); ID domain `contact`; rule row.

## Acceptance criteria

- [ ] A real message is stored once and acknowledged; bots and floods are absorbed without storing junk or mailing arbitrary text.

## Out of scope

Attachments, CAPTCHA.
