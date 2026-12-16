---
title: "[Wishlist] Alert e-mails through the e-mail queue, and wishlist and alerts in export and account deletion"
labels: [backend, feature:wishlist-alerts, tdd, valkey]
milestone: "M6 Complete shop"
depends_on: ["23-wishlist-alerts/04-price-drop-evaluation", "25-email/01-email-delivery", "17-global-commerce/08-export-and-delete"]
estimate: 3
start: 2027-09-23
due: 2027-09-27
---
## Context

[Feature 23](../../design/features/23-wishlist-alerts.md) sections 5.4 and 7. The `alerts` group enqueues a `jobs:email` job (25-email/01) per fired alert when `users.preferences.notifications` is true, with templates `alert.back_in_stock` and `alert.price_drop` in the user's locale and a link that removes the alert.

## Tests to write first (red)

- [ ] Integration `test_alert_email_respects_preference`: an e-mail job only with `preferences.notifications` true; none for `false`.
- [ ] Integration `test_alert_email_is_localised_and_priced_in_target_currency` (`es` user, EUR target).
- [ ] Contract `test_email_removal_link_removes_the_alert_once` (single-use token of 25-email; a second click shows "already removed").
- [ ] Integration `test_alert_email_needs_no_marketing_consent`.
- [ ] Integration `test_export_contains_wishlist_and_alerts`.
- [ ] Integration `test_deletion_removes_wishlist_and_alerts`: no `user:<u>` left in any `alerts:stock:` or `alerts:price:` key, `wishlist:user:<u>` and `alerts:user:<u>` gone, second run deletes nothing.

## Implementation (green)

- [ ] E-mail templates in the 25-email template directory; enqueue call in the consumer.
- [ ] `features/wishlist/privacy.py` used by the 17/08 export builder and the `privacy` consumer.

## Acceptance criteria

- [ ] Alerts reach the inbox in the shopper's language; deleting an account leaves no wishlist or alert keys.

## Out of scope

Push notifications to mobile devices.
