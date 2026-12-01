# ADR 0015: Opaque session tokens, hashed in Valkey, cookie + CSRF header

- Status: accepted
- Date: 2026-11-30

## Context

HACKATHON.md suggests "UUID v4 or JWT" for session tokens and stores `session:{token}` with the raw token in the key. A raw token in a key name shows up in `MONITOR`, `SCAN`, slow logs and RDB files. JWTs can't be revoked before expiry without a deny list, which brings back the server-side lookup. A UUIDv7 token leaks its creation time.

## Decision

- Token: `secrets.token_urlsafe(32)` (256 random bits). The key is `session:<sha256(token) hex>`, a hash with fields `userId csrf createdAt ip`, written with `HSETEX ... EX 86400`.
- Sliding 24 h expiry: each authenticated request runs `HGETEX session:<hash> EX 86400 FIELDS 4 userId csrf createdAt ip` (all fields, because `HGETEX` only re-times listed fields, verified).
- `user_sessions:<userId>` is a hash with one field per token hash and the same field TTL, so expired sessions drop out of `HLEN` without clean-up.
- Cookie `__Host-session=<token>; Secure; HttpOnly; SameSite=Lax; Path=/`. Unsafe methods require `X-CSRF-Token` equal to the session's `csrf` field.
- Logout deletes the session key and the field; "log out everywhere" deletes every session listed in `user_sessions:<userId>`.

## Alternatives considered

| Option | Why not |
|--------|---------|
| JWT | No revocation without a server-side list; larger cookies; key management. |
| Raw token as key (HACKATHON) | Token readable by anyone with `SCAN`/`MONITOR` access. |
| Flask's signed-cookie session | Client-side state; no server-side revocation or session listing. |

## Consequences

- Two round trips per authenticated request: `HGETEX` on the session, then one pipeline with `HEXPIRE` on its `user_sessions:<userId>` field and `JSON.GET user:<uuid> $.status` (the `HEXPIRE` needs the `userId` that `HGETEX` returns). Well under 1 ms each on the same node.
- Details and tests: [01-auth](../features/01-auth.md).

```mermaid
sequenceDiagram
  participant B as Browser
  participant API as api
  participant V as valkey-state
  B->>API: POST /api/auth/login
  API->>API: token = token_urlsafe(32), h = sha256(token)
  API->>V: HSETEX session:h EX 86400 FIELDS 4 userId .. csrf .. createdAt .. ip ..
  API->>V: HSETEX user_sessions:userId EX 86400 FIELDS 1 h createdAt
  API-->>B: Set-Cookie __Host-session=token, body {csrfToken}
  B->>API: GET /api/auth/me (cookie)
  API->>V: HGETEX session:h EX 86400 FIELDS 4 userId csrf createdAt ip
  V-->>API: values (or nil = expired)
```
