---
title: "[Newsletter/Contact] Newsletter boxes, contact page, confirm and unsubscribe pages on the API"
labels: [frontend, feature:newsletter-contact, tdd]
milestone: "M6 Complete shop"
depends_on: ["29-newsletter-contact/01-subscribers-and-double-opt-in", "29-newsletter-contact/02-unsubscribe-and-consent-withdrawal", "29-newsletter-contact/03-contact-form", "19-storefront-api/01-api-client-and-auth"]
estimate: 3
start: 2027-10-01
due: 2027-10-05
---
## Context

[Feature 29](../../design/features/29-newsletter-contact.md). `NewsletterOne`, `NewsletterTwo`, `NewsletterThree` and `Contact.jsx` have `action="#"`. One shared `NewsletterForm` (email plus a marketing-consent checkbox that posts `/api/consent` first) and a `ContactForm` with the honeypot replace them; new routes `/newsletter/confirm` and `/newsletter/unsubscribe` call the `POST` endpoints. Mock adapters keep the static demo working.

## Tests to write first (red)

- [ ] `NewsletterBox.test.jsx`: the checkbox posts consent before subscribe; the same "check your email" message for every outcome; `409 marketing_consent_required` re-shows the checkbox; `429` shows `Retry-After`.
- [ ] `ContactForm.test.jsx`: honeypot is `aria-hidden` and not focusable; server `details` map to fields; the reference is shown; signed-in users can pick one of their orders.
- [ ] `NewsletterConfirmPage.test.jsx` (`410` offers resubscribe), `NewsletterUnsubscribePage.test.jsx` (one button, idempotent).
- [ ] `adapters/newsletter.contract.test.js`, `adapters/contact.contract.test.js` against mock and API adapters.

## Implementation (green)

- [ ] `components/NewsletterForm.jsx`, `components/ContactForm.jsx`, pages, routes, adapters; strings in `en` and `es`.

## Acceptance criteria

- [ ] Every newsletter box and the contact page work in API mode and mock mode.

## Out of scope

Account-page newsletter toggle beyond showing `GET /api/newsletter/me`.
