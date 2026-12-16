---
title: "[Newsletter] Signed and RFC 8058 one-click unsubscribe, List-Unsubscribe headers, marketing withdrawal hook"
labels: [backend, feature:newsletter-contact, tdd, database]
milestone: "M6 Complete shop"
depends_on: ["29-newsletter-contact/01-subscribers-and-double-opt-in"]
estimate: 3
start: 2027-08-27
due: 2027-08-31
---
## Context

[Feature 29](../../design/features/29-newsletter-contact.md) section 5.2. Every newsletter email carries `List-Unsubscribe: <https://.../api/newsletter/unsubscribe?s=subscriber:<id>&sig=<hmac>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. The endpoint is CSRF-exempt, verifies the HMAC with `compare_digest` (`NEWSLETTER_UNSUBSCRIBE_SECRET`, plus `..._PREVIOUS` during rotation), sets `status = 'unsubscribed'` and `email = NULL`, and is idempotent. Turning `marketing` off while signed in unsubscribes the user's rows.

## Tests to write first (red)

- [ ] Unit `test_unsubscribe_signature_round_trip`, `test_tampered_signature_rejected`, `test_previous_secret_still_verifies`, `test_list_unsubscribe_headers_format`.
- [ ] Integration `test_one_click_unsubscribe`: form body `List-Unsubscribe=One-Click`, no cookie, no CSRF → `200`.
- [ ] Integration `test_unsubscribe_is_idempotent` (second call `200`, no version bump), `test_unsubscribe_forgets_the_address` (`email` NULL, hash kept).
- [ ] Contract `test_tampered_signature_is_403`.
- [ ] Integration `test_welcome_email_has_list_unsubscribe_headers` (25's fake sender captures headers).
- [ ] Integration `test_withdrawing_marketing_unsubscribes_signed_in_user` (reason `consent_withdrawn`).
- [ ] Integration `test_resubscribe_after_unsubscribe_needs_new_confirmation`.
- [ ] Contract `GET /api/newsletter/me` reports the account email's status.

## Implementation (green)

- [ ] `features/newsletter/unsubscribe.py` (signature helpers, headers), endpoint, CSRF exemption by route.
- [ ] Hook `newsletter.on_marketing_withdrawn(user_id)` called from the 17/07 consent handler.
- [ ] Settings `NEWSLETTER_UNSUBSCRIBE_SECRET`, `NEWSLETTER_UNSUBSCRIBE_SECRET_PREVIOUS` in `.env.example` with placeholders.

## Acceptance criteria

- [ ] Mail providers' one-click unsubscribe works without cookies; a tampered link changes nothing.

## Out of scope

Preference centre with topics.
