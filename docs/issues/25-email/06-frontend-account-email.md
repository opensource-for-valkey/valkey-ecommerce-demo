---
title: "[Storefront] Verify email, forgot password and reset password pages on the API, unverified banner"
labels: [frontend, feature:email, tdd]
milestone: "M6 Complete shop"
depends_on: ["25-email/02-email-verification", "25-email/03-password-reset", "19-storefront-api/01-api-client-and-auth"]
estimate: 2
start: 2027-10-07
due: 2027-10-08
---
## Context

[Feature 25](../../design/features/25-email.md) sections 4 and 7, and the adapter pattern of [feature 19](../../design/features/19-storefront-api.md).

- New routes: `/account/verify`, `/account/forgot` and `/account/reset`. The verify and reset pages read the token from `location.hash`, post it, and remove it from the address bar with `history.replaceState`.
- `Account.jsx` gets a "Forgot password?" link.
- The header shows a "Confirm your email" banner with a resend button while `user.emailVerified` is false.

## Tests to write first (red)

- [ ] `adapters/auth.contract.test.js` (mock and API): `verifyEmail`, `resendVerification`, `requestPasswordReset`, `resetPassword`; `invalid_token`, `already_verified`, `too_many_requests` map to the same error codes in both modes.
- [ ] `VerifyEmailPage.test.jsx`: success state, "link already used" state, and the token is gone from `window.location.hash` after mount.
- [ ] `ForgotPasswordPage.test.jsx`: always shows "If an account exists, we sent a link" whatever the server says, and shows `Retry-After` on `429`.
- [ ] `ResetPasswordPage.test.jsx`: client-side length hint (12 to 128), server `password_too_short` shown on the field, and success routes to `/account` with a "sign in with your new password" notice.
- [ ] `EmailBanner.test.jsx`: hidden when verified; resend disabled for `Retry-After` seconds.
- [ ] Mock adapter: emails appear in a dev-only "Outbox" panel so the static demo can follow links.

## Implementation (green)

- [ ] Pages, routes in `App.jsx`, `src/api/adapters/{mock,api}/auth.js` additions, `en` and `es` strings.
- [ ] CloudFront response header policy for `/account/*`: `Referrer-Policy: no-referrer` (15-ci-cd/03).

## Acceptance criteria

- [ ] The Playwright test from feature 25 section 9 step 10 passes in CI.

## Out of scope

Changing the email address; staff password flows.
