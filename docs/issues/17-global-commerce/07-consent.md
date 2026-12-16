---
title: "[Global] Consent: cookie, POST /api/consent, consent.allows, withdrawal and login hooks"
labels: [backend, feature:global, tdd, valkey]
milestone: "M2 Catalog and cart"
depends_on: ["17-global-commerce/03-viewer-context", "01-auth/02-sessions-and-csrf", "00-platform/07-job-queue"]
estimate: 4
start: 2027-02-10
due: 2027-02-15
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.7, ADR 0016 section 8. Everything beyond strictly necessary data is off until the visitor opts in, in every country. Features read the answer with `consent.allows`; this issue owns the cookie and the proof in `consent_events`. Feature 13 implements `recs.forget_viewer`; here it is called through the `shop_recs` extension and tested with a fake.

## Tests to write first (red)

- [ ] `test_cookie_round_trip_and_garbage`: `analytics=1&personalization=0&marketing=0&v=2026-12-01` round-trips; `None`, empty, `analytics=2...`, missing keys, duplicate keys and 300 characters decode to `None`.
- [ ] `test_default_is_no_consent_and_unknown_purpose_raises`; `test_stale_policy_version_cookie_counts_as_no_consent`.
- [ ] `test_post_sets_cookie_and_records_events`: `Set-Cookie` has `Secure`, `Path=/`, `SameSite=Lax`, `Max-Age=15552000`, no `HttpOnly`, no `Domain`; the first answer inserts 3 rows, a changed answer 1, the same answers 0; the latest rows per purpose (`DISTINCT ON`) match the answers; `country` and `policy_version` are stored.
- [ ] `test_withdraw_is_recorded_and_cookie_flips`; `test_validation` (non-boolean, missing keys: `400`; wrong `policyVersion`: `409 policy_version_mismatch` with `details.current`); signed-in `POST` without CSRF is `403`.
- [ ] `test_g_consent_is_set_on_every_request` and `test_allows_accepts_request_or_consent_snapshot` (`allows(g.consent, p)`, `allows(request, p)`, `allows(Consent(...), p)`).
- [ ] `test_withdrawing_personalization_forgets_now_and_in_60_seconds`: granting forgets nothing, changing another purpose forgets nothing, withdrawing `personalization` calls `recs.forget_viewer(viewerId)` once and `ZADD jobs:delayed` with `{queue: recs, type: forget_viewer, payload: {viewerId}, attempt: 1}` due in 55 to 65 seconds; repeating the same withdrawal does nothing.
- [ ] `test_login_writes_user_rows_from_the_cookie`: with a cookie for the current policy the account gets 3 `user:<uuid>` rows, the same login again 0, no cookie 0, a cookie for an old policy 0.
- [ ] `test_append_only`: the application database user has no `UPDATE` or `DELETE` privilege on `consent_events` (grant test with the `app-api` PostgreSQL role).

## Implementation (green)

- [ ] `platform/consent.py` (section 5.7): `encode`, `decode`, `Consent`, `allows`, `has`, `record_events`, `enqueue_delayed`, `on_personalization_withdrawn`, `record_login_consent`, `init_consent`, blueprint `consent`.
- [ ] Call `record_login_consent` from login and registration (01-auth/01 and 01-auth/03 add the call).
- [ ] Producers of events consumed by workers store the answer in the event (`consent: {personalization, analytics}`) so consumers use `allows(Consent(...), purpose)`.
- [ ] Rate-limit rule for `/api/consent/`; metrics `consent_posts_total`, `consent_withdrawals_total{purpose}`; log `consent.recorded`.
- [ ] `CONSENT_POLICY_VERSION` setting; changing it asks everyone again.

## Acceptance criteria

- [ ] No v1 feature reads `__Host-consent` directly: all go through `consent.allows`.
- [ ] Withdrawal reaches `forget_viewer` within the request and again within 65 seconds.
- [ ] A clear-cookie visitor is treated as not consenting.

## Out of scope

The banner UI (17/09), what each feature does without consent (their own issues: 04/01, 05/03, 05/04, 08/02, 13/01), `recs.forget_viewer` itself (13/01), marketing messages (none exist in v1), a consent-management vendor.
