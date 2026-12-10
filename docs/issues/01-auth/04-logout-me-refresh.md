---
title: "[Auth] Logout, GET /api/auth/me, POST /api/auth/refresh and concurrent session tracking"
labels: [backend, feature:auth, tdd, valkey]
milestone: "M1 Platform and auth"
depends_on: ["01-auth/02-sessions-and-csrf", "01-auth/03-login"]
estimate: 4
start: 2027-01-29
due: 2027-02-03
---
## Context

Feature doc `01-auth.md` section 4. Concurrent sessions are counted with `HLEN user_sessions:<userId>`; expired fields are not counted (verified).

## Tests to write first (red)

- [ ] Contract `test_logout_deletes_session_and_index_entry`: `204`, cookie cleared (`Max-Age=0`), old cookie then gets `401` on `/me`.
- [ ] Contract `test_logout_without_session_is_204`.
- [ ] Contract `test_logout_requires_csrf` → `403 csrf_failed`.
- [ ] Contract `GET /api/auth/me`: profile from PostgreSQL (including `country`, `currency`, `locale`, `timezone`, a `+49...` style E.164 `phone`) with `addresses` as `addr:<uuid>` IDs, `csrfToken`, `activeSessions`, `expiresAt`; no `passwordHash`.
- [ ] Integration `test_active_sessions_counts_only_live_sessions`: three sessions, one with a 1 s field TTL, after 2 s `activeSessions == 2`.
- [ ] Contract `POST /api/auth/refresh` returns `expiresAt` ~ now + 86400 and needs CSRF.
- [ ] Integration `test_revoke_all_sessions_ends_every_session_of_a_user`.
- [ ] Integration (PG + Valkey) `test_disable_user_revokes_every_session`: `disable_user` sets `status = 'disabled'` and writes outbox `user.updated` in one transaction, then calls `revoke_all_sessions` in the same call; both old cookies get `401`; a second call is a no-op.
- [ ] Integration `test_disable_user_when_valkey_is_down_exits_non_zero` (PostgreSQL row stays disabled).

## Implementation (green)

- [ ] Endpoints in `features/auth/api.py`; `me` query from the feature doc.
- [ ] `sessions.active_count(user_id)` = `HLEN`; `revoke_all_sessions(user_id)` = `HKEYS` + `DEL` per session + `DEL` index.
- [ ] `features/auth/service.py: disable_user(user_id)` (SQL in the feature doc section 3) and the ops command `flask users disable <userId>`.

## Acceptance criteria

- [ ] All five HACKATHON auth endpoints exist and pass contract tests.

## Out of scope

"Sign out other devices" UI.
