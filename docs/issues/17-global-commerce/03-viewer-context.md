---
title: "[Global] Viewer context: country, currency, locale, timezone, preferences endpoints"
labels: [backend, feature:global, tdd]
milestone: "M1 Platform and auth"
depends_on: ["17-global-commerce/01-reference-data-and-config", "17-global-commerce/02-money-and-fx", "01-auth/02-sessions-and-csrf"]
estimate: 4
start: 2027-01-08
due: 2027-01-13
---
## Context

[17-global-commerce](../../design/features/17-global-commerce.md) section 5.4, ADR 0016 section 2. `platform/viewer.py` resolves `Context(country, currency, locale, timezone)` for each request, sets the response headers and serves `GET/PUT /api/users/me/preferences`. Registration (01-auth/01) uses the context for account defaults and is built after this issue.

## Tests to write first (red)

- [ ] `test_anonymous_without_signals_gets_defaults`: country none, `DEFAULT_CURRENCY`, `DEFAULT_LOCALE`; headers `Content-Language`, `X-Currency`, `Vary` containing `Accept-Language` and `X-Currency` (existing `Vary` values are kept).
- [ ] `test_cloudfront_country_is_ignored_without_origin_verify` (no header, wrong value, right value gives `JP`, `JPY`, `ja`).
- [ ] `test_explicit_currency_wins_and_invalid_is_skipped`: `?currency=` before `X-Currency` before the user's currency before the country default; `AED` (not offered) and `XXX` fall through.
- [ ] `test_user_country_beats_viewer_country_and_sets_locale_currency` (signed-in `DE` user with CloudFront saying `JP` gets `EUR`, `de`, timezone).
- [ ] `test_accept_language_matching`: `de-AT,de;q=0.9,en;q=0.5` gives `de`; `fr-CA` gives `fr`; `en-US` gives `en`; `pt-BR,en-GB;q=0.8` gives `en-GB`; `zh-CN` and `*` give none; `EN_gb` matches `en-GB`; `en-AU` matches an enabled `en-GB` when only that English is enabled.
- [ ] `test_preferences_require_login` and `test_put_preferences_validates_against_enabled_sets`: `AED` is `422 currency_not_offered`, `US` (disabled) is `422 country_not_supported`, `xx` is `422 invalid_locale`, `Mars/Base` and `../etc/passwd` are `422 invalid_timezone`, unknown keys and an empty body are `400`; `currency: "gbp"` and `locale: "de-AT"` are stored as `GBP` and `de`; `null` clears a field (not `locale`); the response carries `effective`.
- [ ] `test_preferences_hold_only_consent_independent_fields`: the GET and PUT bodies and the `users` columns they touch are `country`, `currency`, `locale`, `timezone` only; behavioural or tracking data (history, affinity, consent) never appears there, and the endpoint works with every consent purpose off.
- [ ] `test_put_preferences_without_csrf_is_403` and `test_put_preferences_bumps_user_version_and_writes_outbox` (event `user.updated`).

## Implementation (green)

- [ ] `platform/viewer.py` (section 5.4): `match_locale`, `best_accept_language`, `trusted_viewer_country` (`hmac.compare_digest` with `ORIGIN_VERIFY_SECRET`), `resolve_context`, `init_viewer`, blueprint `preferences`; `g.viewer`, `g.viewer_id` (`user:<uuid>` or `guest:<id>` from `__Host-guest`, conventions section 9).
- [ ] Register `init_viewer` before other hooks in `create_app`. The HTTP response cache key helper takes `(currency, locale, country)` from `g.viewer`.
- [ ] Pydantic model for the PUT body (`extra="forbid"`). Update `users` and insert the outbox row in one transaction.
- [ ] Metric `viewer_currency_total{currency}`; trace span `viewer.resolve`.

## Acceptance criteria

- [ ] No endpoint trusts a currency, country or locale that is not in the enabled sets.
- [ ] A client with a stale `X-Currency` still gets a valid response and the `X-Currency` response header shows the one used.
- [ ] Preferences endpoints are covered by the rate-limit rule for `/api/users/me/`.

## Out of scope

Account registration defaults (01-auth/01 calls `resolve_context`), the language switcher UI (17/09), translation of product text (feature 02), tax by viewer country (tax uses the shipping address).
