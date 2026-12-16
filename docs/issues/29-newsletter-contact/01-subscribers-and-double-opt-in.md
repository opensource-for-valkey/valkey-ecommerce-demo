---
title: "[Newsletter] Subscribers and double opt-in: marketing consent gate, hashed confirm token, send caps"
labels: [backend, feature:newsletter-contact, tdd, valkey, database]
milestone: "M6 Complete shop"
depends_on: ["25-email/01-email-delivery", "17-global-commerce/07-consent", "12-rate-limiting/01-rules-and-sync"]
estimate: 4
start: 2027-08-06
due: 2027-08-11
---
## Context

[Feature 29](../../design/features/29-newsletter-contact.md) sections 3, 4 and 5.1. `POST /api/newsletter/subscribe` needs `consent.allows(g.consent, "marketing")`, upserts `newsletter_subscribers` by `email_hash` (no change for a confirmed address), and enqueues the `newsletter_confirm` email only when `SET newsletter_confirm_sent:<h> 1 NX EX 600` and `INCREX newsletter_sends:<h>:<YYYYMMDD> EX 86400 ENX UBOUND 3` allow it. The answer is always `202 {"status": "check_your_email"}`. Confirm is a `POST` from the frontend page.

## Tests to write first (red)

- [ ] Integration (PG) `test_newsletter_constraints`: pending needs a token; confirmed has no token; unsubscribed has no email; one row per `email_hash`.
- [ ] Contract `test_subscribe_without_marketing_consent_is_409` (`marketing_consent_required`).
- [ ] Contract `test_subscribe_response_is_identical_for_every_state` (new, pending, confirmed, unsubscribed).
- [ ] Integration `test_subscriber_is_pending_until_confirmed`; `test_confirm_clears_token_and_sends_welcome`; `test_expired_token_is_410`; `test_reused_token_is_404`; `test_get_confirm_changes_nothing`.
- [ ] Integration `test_confirmed_address_is_not_mailed_again` (upsert returns no row; no counters taken).
- [ ] Integration (Valkey) `test_confirmation_resent_at_most_every_10_minutes`, `test_at_most_3_confirmations_per_address_per_day` (`[3, 0]` on the fourth), `test_valkey_down_stores_but_does_not_send`.
- [ ] Integration `test_newsletter_rule_limits_per_ip` with `('/api/newsletter', 5, 10, 3600, 'sliding')`.
- [ ] Unit `test_email_hash_is_lowercased_sha256`.

## Implementation (green)

- [ ] Migration: `newsletter_subscribers` and indexes.
- [ ] `features/newsletter/service.py` (`subscribe`, `confirm`), `api.py`, `keys.py`; templates `newsletter_confirm`, `newsletter_welcome` (`en`, `es`) registered with 25-email.
- [ ] ID domain `subscriber`; rate-limit rule row.

## Acceptance criteria

- [ ] An address receives newsletters only after its owner clicks the link, and only with marketing consent.

## Out of scope

Unsubscribe (issue 02), campaign sending.
