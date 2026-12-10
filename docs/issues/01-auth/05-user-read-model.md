---
title: "[Auth] User read model user:<uuid> without password hash, email, phone or addresses"
labels: [backend, feature:auth, tdd, valkey]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/06-projector", "01-auth/01-registration"]
estimate: 2
start: 2027-02-08
due: 2027-02-09
---
## Context

Feature doc `01-auth.md` section 3 (projector query). The projector handles `events:user` (`user.created`, `user.logged_in`, `user.updated` from `disable_user`) and writes `user:<uuid>` with the version-guarded `project_json.lua`.

## Tests to write first (red)

- [ ] Integration `test_registered_user_reaches_read_model_without_secrets`: after relay + projector, `JSON.GET user:<uuid>` has `id`, `firstName`, `lastName`, `role`, `status`, `country`, `currency`, `locale`, `preferences`, `createdAt`, `lastLoginAt`, `version`, and no `passwordHash`, `email`, `phone`, `addresses`.
- [ ] Integration `test_login_bumps_read_model_version`: version 1 → 2 after login.
- [ ] Integration `test_stale_user_event_is_ignored` (replaying version 1 after 2 returns 0).
- [ ] Integration `test_rebuild_users` via `flask projections rebuild user`.
- [ ] Integration `test_deleted_user_reaches_read_model`: a `user.updated` event for `status = 'deleted'` writes `$.status` `["deleted"]` and the document still has no email or names (17-global-commerce/08 clears them).
- [ ] Integration `test_disabled_user_reaches_read_model`: after `disable_user`, `JSON.GET user:<uuid> $.status` → `["disabled"]` (session validation in issue 02 reads it).

## Implementation (green)

- [ ] `features/auth/projection.py`: the `jsonb_build_object` query from the feature doc; register the handler for aggregate `user`.

## Acceptance criteria

- [ ] `SCAN` over `user:*` values finds no `$2b$` string and no `@`.

## Out of scope

Profile edit endpoints.
