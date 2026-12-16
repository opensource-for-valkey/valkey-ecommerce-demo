# 01. User authentication

> HACKATHON.md: Challenge 1. Depends on: 00-platform. Used by: every feature that needs a signed-in user; 10-checkout and 11-delivery read the addresses; calls 03-cart-coupons on login; uses 12-rate-limiting for the per-IP login limit; uses [17-global-commerce](17-global-commerce.md) for the viewer context (17/03), address and phone validation (17/10) and the consent cookie (17/07). ADRs [0015](../adr/0015-session-tokens.md) and [0016](../adr/0016-global-commerce.md).

## 1. Goal and scope

Shoppers register with an email and a password, sign in, stay signed in for 24 hours of inactivity, keep a short list of delivery addresses, and sign out. The backend knows who is calling on every request, protects state-changing requests against CSRF, slows down password guessing, and tracks how many sessions each user has open.

Decisions (ADR 0015):

- Users and addresses live in PostgreSQL (`users`, `addresses`). Registration writes PostgreSQL and an outbox row in one transaction. The projector writes the read model `user:<uuid>`, which holds no password hash, no addresses, no email and no phone.
- The session token is `secrets.token_urlsafe(32)` (256 bits), sent only as the cookie `__Host-session`. Valkey stores `session:<sha256(token)>`, never the token.
- The token is opaque, not a JWT: logout and revocation take effect at once, and there is no signing key to manage.

Addresses: signed-in users list, add, edit and delete their delivery addresses (`/api/users/me/addresses`, section 4). Checkout (feature 10) takes an `addressId` from this list.

Global accounts (ADR 0016): a user has a home `country`, a display `currency`, a `locale` and a `timezone`; a shopper can register from any country the shop serves, with a name in any script and a phone number from any country.

- At registration the defaults come from the viewer context (`platform/viewer.py`, 17/03): the body value if present, else what the shopper saw before signing up (`ctx.country`, `ctx.currency`, `ctx.locale`). Prices therefore do not change at the moment of sign-up. `country` can be any row of `countries`; `currency` must be an enabled currency; `locale` is a BCP 47 tag; `timezone` is an IANA name (checked with `zoneinfo`).
- `GET /api/users/me/preferences` and `PUT /api/users/me/preferences` (issue 17/03) change these four columns later. `/api/auth/me` returns them.
- Names are free Unicode text (NFC-normalised, no control characters). `lastName` may be empty. `phone` is optional and stored as E.164.
- Addresses carry the global fields `recipient_name`, `line1`, `line2`, `city`, `region`, `postal_code`, `country`, optional `phone`, optional `lat`/`lng`. Validation lives in `platform/address_validation.py` (17/10); this feature calls it and owns the CRUD.
- The `deleted` user status (17/08) is treated like `disabled` by `validate()` and by login.
- The consent cookie `__Host-consent` is **read**, never written, by this feature (section 7).

Out of scope: password reset and email verification ([feature 25](25-email.md)), social login, admin user management endpoints, geocoding (the client sends `lat`/`lng`, for example from a map pin). Disabling a user is a service function, `disable_user(userId)`, called by the ops command `flask users disable <userId>` in v1; it ends every session of the user (section 6).

## 2. Requirements traceability

| HACKATHON requirement or acceptance criterion | Where this design meets it | Test |
|-----------------------------------------------|----------------------------|------|
| Registration: hash passwords with bcrypt, cost 12+ | `auth/passwords.py`: `bcrypt.hashpw(pw, bcrypt.gensalt(12))`; `users.password_hash CHECK (LIKE '$2b$%')` | `test_register_stores_bcrypt_cost_12_hash` |
| Registration: store user JSON in Valkey with `JSON.SET` | Changed by ADR 0002/0015: the row goes to PostgreSQL; the projector writes `user:<uuid>` with `JSON.SET` (no hash) | `test_registered_user_reaches_read_model_without_secrets` |
| Login: validate credentials | `POST /api/auth/login`, bcrypt check; dummy-hash check for unknown emails | `test_login_with_wrong_password_is_401`, `test_unknown_email_takes_as_long_as_wrong_password` |
| Login: generate a session token, store it with a TTL | `secrets.token_urlsafe(32)`; `HSETEX session:<tokenHash> EX 86400 FIELDS 4 ...` | `test_login_creates_session_hash_with_24h_field_ttl` |
| Session as a hash whose fields expire (`HSETEX`) | Section 3, `session:<tokenHash>` | same |
| Refresh the TTL on each authenticated request with `HGETEX` | `HGETEX ... EX 86400 FIELDS 4 userId csrf createdAt ip` in the `before_request` hook: all four fields (HACKATHON bug 1); then one `HEXPIRE` on `user_sessions` (sent in one pipeline with the `user:<uuid>` status read) | `test_validation_slides_every_session_field` |
| Logout: delete the session key | `POST /api/auth/logout`: `DEL session:<tokenHash>` + `HDEL user_sessions:<userId> <tokenHash>` in one atomic batch | `test_logout_deletes_session_and_index_entry` |
| Endpoints register, login, logout, me, refresh | Section 4 | contract tests per endpoint |
| Passwords are never stored in plaintext | Only the bcrypt hash is stored (PG). Password fields are redacted by feature 09's redaction rule (section 7); request bodies of `/api/auth/*` are never logged | `test_password_never_appears_in_logs` |
| Sessions expire after 24 hours of inactivity | Field TTL 86400 s, slid on every request; key disappears when the last field expires | `test_session_expires_after_24h_without_requests` (clock via `HPEXPIRE` to 1 s) |
| Failed login attempts are rate-limited (max 5 per 15 minutes) | `INCREX login_attempts:<emailHash> EX 900 ENX UBOUND 5`, reserved **before** the password check; plus the per-IP rule `/api/auth/login` from feature 12 (30 per 15 minutes per IP, because many shoppers share one NAT address) | `test_login_is_rejected_after_five_attempts_within_15_minutes`, `test_parallel_wrong_passwords_get_exactly_five_bcrypt_checks` |
| Disabled and deleted users lose access at once (added scope) | `disable_user()` commits `status = 'disabled'`, then calls `revoke_all_sessions`; `validate()` also rejects a session whose `user:<uuid>` read model has `status` other than `active` (`disabled` or `deleted`); login answers the same `401` for both | `test_disable_user_revokes_every_session`, `test_session_of_disabled_read_model_is_rejected`, `test_session_of_deleted_user_is_rejected`, `test_deleted_user_cannot_log_in` |
| Registration accepts a global profile (ADR 0016) | Country, currency, locale, timezone, Unicode names, optional E.164 phone; defaults from the viewer context | `test_register_defaults_come_from_viewer_context`, `test_register_accepts_unicode_names_and_empty_last_name`, `test_register_phone_is_stored_as_e164` |
| Addresses for checkout (added scope, needed by feature 10) | `GET/POST/PATCH/DELETE /api/users/me/addresses`, section 4; global fields; at most 10 per user, one default (`addresses_one_default`); validation by `platform/address_validation.py` | `test_address_crud`, `test_eleventh_address_is_409`, `test_new_default_clears_old_default`, `test_address_postal_code_checked_per_country` |
| Concurrent sessions per user are tracked | `user_sessions:<userId>` hash, one field per session with a 24 h field TTL; `HLEN` returns the live count; `GET /api/auth/me` returns `activeSessions` | `test_active_sessions_counts_only_live_sessions` |

## 3. Data model

### PostgreSQL

From [`schema.sql`](../schema.sql):

```sql
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  email          text NOT NULL CHECK (position('@' IN email) > 1),
  password_hash  text NOT NULL CHECK (password_hash LIKE '$2b$%'),
  first_name     text NOT NULL,
  last_name      text NOT NULL DEFAULT '',                    -- not every culture has a family name
  phone          text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),   -- E.164
  avatar_key     text,
  role           text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'vendor', 'admin')),
  vendor_id      uuid REFERENCES vendors (id),
  country        char(2) REFERENCES countries (code),         -- home country (tax, defaults), set by the user
  currency       char(3) REFERENCES currencies (code),        -- preferred display currency
  locale         text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  timezone       text,                                        -- IANA name, for display only
  preferences    jsonb NOT NULL DEFAULT '{"notifications": true}',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
  deleted_at     timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        bigint NOT NULL DEFAULT 1,
  CHECK ((role = 'vendor') = (vendor_id IS NOT NULL)),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE addresses (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  label           text NOT NULL,
  recipient_name  text NOT NULL,
  phone           text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),         -- E.164, for the courier
  line1           text NOT NULL,
  line2           text NOT NULL DEFAULT '',
  city            text NOT NULL,
  region          text NOT NULL DEFAULT '',                           -- state, province, prefecture; '' where none
  postal_code     text NOT NULL DEFAULT '',                           -- validated against countries.postal_code_regex
  country         char(2) NOT NULL REFERENCES countries (code),
  lat             double precision CHECK (lat BETWEEN -90 AND 90),    -- needed for last-mile delivery zones only
  lng             double precision CHECK (lng BETWEEN -180 AND 180),
  is_default      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         bigint NOT NULL DEFAULT 1,
  CHECK ((lat IS NULL) = (lng IS NULL))
);
CREATE INDEX addresses_user_idx ON addresses (user_id);
CREATE UNIQUE INDEX addresses_one_default ON addresses (user_id) WHERE is_default;
```

Statements (all run against `postgres:18` with `schema.sql` loaded):

```sql
-- register (one transaction). A duplicate email in any letter case fails with
-- 23505 unique_violation on users_email_key -> 409 email_taken.
WITH u AS (
  INSERT INTO users (email, password_hash, first_name, last_name, phone, country, currency, locale, timezone)
  VALUES (:email, :password_hash, :first_name, :last_name, :phone, :country, :currency, :locale, :timezone)
  RETURNING id, version
)
INSERT INTO outbox (aggregate, aggregate_id, event_type, version)
SELECT 'user', id, 'user.created', version FROM u
RETURNING aggregate_id AS user_id, version;

-- login lookup (status 'disabled' or 'deleted' gets the same 401 as a wrong password)
SELECT id, password_hash, status, role FROM users WHERE lower(email) = lower(:email);

-- login success (one transaction); version goes 1 -> 2 through touch_row()
WITH u AS (
  UPDATE users SET last_login_at = now() WHERE id = :user_id
  RETURNING id, version
)
INSERT INTO outbox (aggregate, aggregate_id, event_type, version)
SELECT 'user', id, 'user.logged_in', version FROM u;

-- GET /api/auth/me (read-your-writes: from PostgreSQL, not the read model)
SELECT u.id, u.email, u.first_name, u.last_name, u.phone, u.avatar_key, u.role, u.country, u.currency, u.locale, u.timezone,
       u.preferences, u.created_at, u.last_login_at,
       coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'label', a.label, 'recipientName', a.recipient_name,
                'city', a.city, 'country', a.country, 'isDefault', a.is_default)
                ORDER BY a.is_default DESC, a.id) FILTER (WHERE a.id IS NOT NULL), '[]') AS addresses
FROM users u LEFT JOIN addresses a ON a.user_id = u.id
WHERE u.id = :user_id AND u.status = 'active'
GROUP BY u.id;

-- projector: user read model document
SELECT jsonb_build_object('id', 'user:' || id, 'firstName', first_name, 'lastName', last_name,
         'role', role, 'status', status, 'country', country, 'currency', currency, 'locale', locale,
         'preferences', preferences,
         'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
         'lastLoginAt', to_char(last_login_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
         'version', version) AS doc
FROM users WHERE id = :user_id;
```

The `/me` response maps `addresses[].id` to `addr:<uuid>` and the other IDs to their API form in Python (`ids.py`). Registration, `/me` and the projector statements above ran against `postgres:18` with `schema.sql` and `reference-data.sql` loaded. A second registration with `NGUYỄN.an@example.vn` after `Nguyễn.An@Example.vn` fails with `23505` on `users_email_key` (`lower()` folds non-ASCII letters in a UTF-8 database), `currency = 'XXX'` fails the foreign key, and `locale = 'de_DE'` fails `users_locale_check` (BCP 47 uses a hyphen: `de-DE`).

Disabling a user (`disable_user`, one transaction, then `revoke_all_sessions` after the commit). Deleting an account (17/08) sets `status = 'deleted'` and `deleted_at` the same way; the table CHECK `(status = 'deleted') = (deleted_at IS NOT NULL)` rejects one without the other (verified):

```sql
WITH u AS (
  UPDATE users SET status = 'disabled' WHERE id = :user_id AND status = 'active'
  RETURNING id, version
)
INSERT INTO outbox (aggregate, aggregate_id, event_type, version)
SELECT 'user', id, 'user.updated', version FROM u;
```

The projector then writes `status: "disabled"` into `user:<uuid>`, which `validate()` checks on every request (section 3, Python).

Addresses (`features/auth/addresses.py`). Addresses are not projected: no outbox row, no Valkey copy. Orders keep their own `shipping_address` snapshot, so deleting an address never changes an order. Every statement filters on `user_id = :user_id` from the session; an `addressId` of another user matches no row and the API answers `404 address_not_found`. Run against `postgres:18` with `schema.sql` loaded:

```sql
-- list (GET /api/users/me/addresses)
SELECT id, label, recipient_name, phone, line1, line2, city, region, postal_code, country, lat, lng, is_default, created_at
FROM addresses WHERE user_id = :user_id ORDER BY is_default DESC, id;

-- create (POST), one transaction. The service validates the body first (platform/address_validation.py, 17/10).
SELECT id FROM users WHERE id = :user_id AND status = 'active' FOR UPDATE;  -- serialises address writes of one user
SELECT count(*) FROM addresses WHERE user_id = :user_id;                    -- 10 or more -> 409 address_limit_reached
UPDATE addresses SET is_default = false WHERE user_id = :user_id AND is_default AND :is_default;
INSERT INTO addresses (user_id, label, recipient_name, phone, line1, line2, city, region, postal_code, country, lat, lng, is_default)
VALUES (:user_id, :label, :recipient_name, :phone, :line1, :line2, :city, :region, :postal_code, :country, :lat, :lng,
        :is_default OR NOT EXISTS (SELECT 1 FROM addresses WHERE user_id = :user_id))
RETURNING id, is_default, version;
-- the first address becomes the default; a new default clears the old one first (verified: old row version 1 -> 2)

-- update (PATCH), one transaction. After the FOR UPDATE on the user row the service reads the address, merges the
-- body into it and validates the MERGED address (changing `country` re-checks `postalCode` and `phone`), then:
UPDATE addresses SET is_default = false WHERE user_id = :user_id AND is_default AND id <> :address_id AND :is_default;
UPDATE addresses SET label = coalesce(:label, label), recipient_name = coalesce(:recipient_name, recipient_name),
       line1 = coalesce(:line1, line1), line2 = coalesce(:line2, line2), city = coalesce(:city, city),
       region = coalesce(:region, region), postal_code = coalesce(:postal_code, postal_code),
       country = coalesce(:country, country),
       phone = CASE WHEN :set_phone THEN :phone ELSE phone END,           -- phone, lat and lng can be cleared with null,
       lat = CASE WHEN :set_geo THEN :lat ELSE lat END,                    -- so they use a flag (key present in the body)
       lng = CASE WHEN :set_geo THEN :lng ELSE lng END,                    -- instead of coalesce
       is_default = coalesce(:is_default, is_default)
WHERE id = :address_id AND user_id = :user_id
RETURNING id, is_default, version;   -- no row -> ROLLBACK, 404 address_not_found

-- delete (DELETE)
DELETE FROM addresses WHERE id = :address_id AND user_id = :user_id RETURNING id, is_default;  -- no row -> 404
```

Verified on `postgres:18` with `schema.sql` and `reference-data.sql` loaded: a Tokyo address (`region` `13`, `postal_code` `100-0001`, `lat`/`lng` null) and a London address (no `region`) insert; a second `is_default = true` row without the clearing `UPDATE` fails with `duplicate key value violates unique constraint "addresses_one_default"` (`409` is never shown for it, because the service always clears first); `lat = 10` with no `lng` fails `addresses_check`; `phone = '0301234'` fails `addresses_phone_check` (no `+`); `country = 'ZZ'` fails `addresses_country_fkey`; `lat = 91` fails `addresses_lat_check`; `UPDATE`/`DELETE` with another user's ID return no row; a second transaction's `SELECT ... FOR UPDATE` on the same user waited 1.1 s for a first transaction that slept 1.5 s. Deleting the default leaves the user with no default; checkout always sends an explicit `addressId`, so nothing depends on a default existing.

### Valkey (`valkey-state`)

| Key | Type | TTL |
|-----|------|-----|
| `session:<tokenHash>` | Hash `userId csrf createdAt ip` | field TTL 24 h, slid on every request |
| `user_sessions:<userId>` | Hash, field `<tokenHash>` → createdAt (Unix s) | field TTL 24 h, slid with the session |
| `login_attempts:<emailHash>` | Counter | 900 s from the first attempt |
| `user:<uuid>` | JSON read model (projector, 00-platform) | none |

`<tokenHash>` is `sha256(token)` hex. `<emailHash>` is `sha256(lower(strip(email)))` hex. `<userId>` is the API ID (`user:0192d4e0-...`), so the index key reads `user_sessions:user:0192d4e0-...`.

Commands and replies (verified on `valkey/valkey-bundle:9.2-alpine`, `valkey-cli` and `glide_sync` 2.6.0):

```
# create (GLIDE Batch(is_atomic=True): both or neither)
HSETEX session:<tokenHash> EX 86400 FIELDS 4 userId user:0192d4e0-... csrf <csrf> createdAt 1764540000 ip 203.0.113.7
-> 1
HSETEX user_sessions:user:0192d4e0-... EX 86400 FIELDS 1 <tokenHash> 1764540000
-> 1

# validate and slide, every authenticated request
HGETEX session:<tokenHash> EX 86400 FIELDS 4 userId csrf createdAt ip
-> 1) "user:0192d4e0-..."  2) "<csrf>"  3) "1764540000"  4) "203.0.113.7"
HTTL session:<tokenHash> FIELDS 4 userId csrf createdAt ip
-> 86400 86400 86400 86400
# unknown or expired session: an array of four nils (not a null reply), and the key is not created
HGETEX session:nope EX 86400 FIELDS 4 userId csrf createdAt ip
-> 1) (nil) 2) (nil) 3) (nil) 4) (nil)
# then one pipeline (GLIDE Batch(is_atomic=False)): slide the index field, read the user's status
HEXPIRE user_sessions:user:0192d4e0-... 86400 FIELDS 1 <tokenHash>
-> 1) 1          (-2 when the field does not exist)
JSON.GET user:0192d4e0-... $.status
-> "[\"active\"]"   ("[\"disabled\"]" after disable_user; nil while the projector has not written the document yet)

# count live sessions: expired fields are not counted
HLEN user_sessions:user:0192d4e0-...
-> 2  (one field had a 1.5 s TTL; after 2 s HLEN -> 1)

# revoke_all_sessions (disable_user): list the index, then one pipeline of DELs
HKEYS user_sessions:user:0192d4e0-...            -> 1) "<tokenHash1>" 2) "<tokenHash2>"
DEL session:<tokenHash1>                         -> 1
DEL session:<tokenHash2>                         -> 1
DEL user_sessions:user:0192d4e0-...              -> 1

# logout (Batch(is_atomic=True))
DEL session:<tokenHash>                          -> 1
HDEL user_sessions:user:0192d4e0-... <tokenHash> -> 1

# login attempts: reserve one before checking the password
INCREX login_attempts:<emailHash> EX 900 ENX UBOUND 5
-> 1) 1  2) 1     ... fifth call 1) 5 2) 1, sixth call 1) 5 2) 0 (blocked)
TTL login_attempts:<emailHash>   -> 900 (ENX: later calls do not extend it)
DEL login_attempts:<emailHash>   -> 1 (on success)
```

Why `HGETEX` lists all four fields: `HGETEX` re-times only the fields it names (conventions section 7). HACKATHON's `FIELDS 1 userId` would leave `csrf`, `createdAt` and `ip` to expire 24 h after login while `userId` lives on.

Why `user_sessions` is a hash, not HACKATHON's set: set members never expire, so the set grows with every login and needs a clean-up pass on read. A hash field with its own TTL disappears with the session, and `HLEN` already skips expired fields.

Cluster mode: `session:<tokenHash>` and `user_sessions:<userId>` are written in one atomic batch, so they would need a shared hash tag. The design does not add one in v1 (standalone, ADR 0004); in cluster mode the two writes become two separate commands, and the index tolerates a missing field (`HEXPIRE` returns `-2`, harmless).

### Python (session store)

`features/auth/sessions.py`. The functions below ran against the container (`glide_sync` 2.6.0, bcrypt 5.0.0). `custom_command` arguments must be `str` or `bytes`: GLIDE raises `TypeError: Unsupported argument type: <class 'int'>` for an `int`.

```python
import hashlib
import hmac
import json
import secrets
import time

import bcrypt
from glide_sync import Batch, GlideClient

SESSION_TTL = 86400
FIELDS = ["userId", "csrf", "createdAt", "ip"]
MAX_AGE = 30 * 86400        # absolute lifetime, checked against createdAt
DUMMY_HASH = bcrypt.hashpw(b"dummy-password-for-timing", bcrypt.gensalt(12))


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def email_hash(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode()).hexdigest()


def create_session(v: GlideClient, user_id: str, ip: str) -> tuple[str, str]:
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(32)
    th = token_hash(token)
    now = str(int(time.time()))
    b = Batch(is_atomic=True)       # MULTI/EXEC built by GLIDE: no other thread's command can join it
    b.custom_command(["HSETEX", f"session:{th}", "EX", str(SESSION_TTL), "FIELDS", "4",
                      "userId", user_id, "csrf", csrf, "createdAt", now, "ip", ip])
    b.custom_command(["HSETEX", f"user_sessions:{user_id}", "EX", str(SESSION_TTL), "FIELDS", "1", th, now])
    v.exec(b, raise_on_error=True)
    return token, csrf


def validate(v: GlideClient, token: str) -> dict[str, str] | None:
    th = token_hash(token)
    vals = v.custom_command(["HGETEX", f"session:{th}", "EX", str(SESSION_TTL), "FIELDS", "4", *FIELDS])
    if vals[0] is None:
        return None
    s = {k: x.decode() for k, x in zip(FIELDS, vals) if x is not None}
    if len(s) != 4 or int(time.time()) - int(s["createdAt"]) > MAX_AGE:
        v.custom_command(["DEL", f"session:{th}"])
        return None
    b = Batch(is_atomic=False)      # one round trip: slide the index field, read the user's status
    b.custom_command(["HEXPIRE", f"user_sessions:{s['userId']}", str(SESSION_TTL), "FIELDS", "1", th])
    b.custom_command(["JSON.GET", s["userId"], "$.status"])   # userId is "user:<uuid>", the read model key
    _, status = v.exec(b, raise_on_error=True)
    # A missing document means the projector has not caught up after register: accepted.
    # disable_user() revokes the sessions directly, so it does not depend on this check.
    # "disabled" and "deleted" (account deletion, 17/08) both end the session here.
    if status is not None and json.loads(status) != ["active"]:
        logout(v, token, s["userId"])
        return None
    return s


def revoke_all_sessions(v: GlideClient, user_id: str) -> int:
    hashes = v.custom_command(["HKEYS", f"user_sessions:{user_id}"])
    b = Batch(is_atomic=False)
    for h in hashes:
        b.custom_command(["DEL", f"session:{h.decode()}"])
    b.custom_command(["DEL", f"user_sessions:{user_id}"])
    v.exec(b, raise_on_error=True)
    return len(hashes)


def csrf_ok(session: dict[str, str], header: str | None) -> bool:
    return header is not None and hmac.compare_digest(session["csrf"], header)


def logout(v: GlideClient, token: str, user_id: str) -> None:
    th = token_hash(token)
    b = Batch(is_atomic=True)
    b.custom_command(["DEL", f"session:{th}"])
    b.custom_command(["HDEL", f"user_sessions:{user_id}", th])
    v.exec(b, raise_on_error=True)


def check_password(stored_hash: bytes | None, password: str) -> bool:
    pw = password.encode()
    if len(pw) > 72:
        return False
    if stored_hash is None:
        bcrypt.checkpw(pw, DUMMY_HASH)      # same cost for an unknown email
        return False
    return bcrypt.checkpw(pw, stored_hash)
```

Measured on the development host: a wrong password against a cost-12 hash took 241 ms, and an unknown email (dummy hash) also took 241 ms. `bcrypt.hashpw` raised `ValueError: password cannot be longer than 72 bytes` for 74 bytes; 36 × `é` (72 bytes) hashed.

`validate` costs two round trips per request: one `HGETEX`, then one pipeline with one `HEXPIRE` on `user_sessions` and the `JSON.GET` of the user's status (ADR 0015). A session created before `revoke_all_sessions` ran but missing from the index (cluster mode, section 3) is still caught by the status check once the projector has written `status: "disabled"`.

The production code puts these behind the typed wrappers of `clients/valkey.py` (`hsetex`, `hgetex`, `hexpire`, `increx`); the listing calls `custom_command` directly only to show the exact commands.

## 4. API

All bodies are JSON. Session cookie: `__Host-session=<token>; Secure; HttpOnly; SameSite=Lax; Path=/` with no `Max-Age` (browser-session cookie; the server TTL decides). Unsafe methods sent with a session cookie need `X-CSRF-Token: <csrf>`. The token never appears in a response body; this deviates from HACKATHON's "return session token" on purpose (HttpOnly cookie, ADR 0015).

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/auth/register` | none | `{"email","password","firstName","lastName"?,"phone"?,"country"?,"currency"?,"locale"?,"timezone"?}` | `201 {"user": {...}, "csrfToken": "...", "expiresAt": "...Z"}` + `Set-Cookie`. The new user is signed in and the guest cart is merged | `400 validation_error` (includes an unknown or disabled `currency`, a malformed `locale`, a phone number that does not parse), `400 password_too_short` (< 12 chars), `400 password_too_long` (> 128 chars or > 72 UTF-8 bytes), `409 email_taken`, `429 rate_limit_exceeded`, `503 dependency_unavailable` |
| POST | `/api/auth/login` | none | `{"email","password"}` | `200 {"user": {...}, "csrfToken", "expiresAt", "cartMerge": {"merged", "dropped", "capped"} or null}` + `Set-Cookie`; clears `__Host-guest` after a merge | `400 validation_error`, `401 invalid_credentials` (wrong password, unknown email, disabled or deleted account: same body), `429 too_many_attempts` with `Retry-After` and `details.retryAfter` (per email, 5 per 15 minutes), `429 rate_limit_exceeded` (per IP, 30 per 15 minutes, feature 12), `503 dependency_unavailable` |
| POST | `/api/auth/logout` | session + CSRF | none | `204`, `Set-Cookie: __Host-session=; Max-Age=0; ...`. Without a valid session: still `204` (idempotent) | `403 csrf_failed` |
| GET | `/api/auth/me` | session | none | `200 {"user": {"id","email","firstName","lastName","phone","avatar","role","country","currency","locale","timezone","preferences","addresses":[...],"createdAt","lastLoginAt"}, "csrfToken", "activeSessions": 2, "expiresAt"}` | `401 unauthenticated` |
| POST | `/api/auth/refresh` | session + CSRF | none | `200 {"expiresAt": "...Z"}`. Validation already slid the TTL; this endpoint exists for clients that want to keep a session alive without other calls | `401 unauthenticated`, `403 csrf_failed` |

| GET | `/api/users/me/addresses` | session | none | `200 {"items": [address, ...]}`, default first | `401 unauthenticated` |
| POST | `/api/users/me/addresses` | session + CSRF | `{"label","recipientName","line1","line2"?,"city","region"?,"postalCode"?,"country","phone"?,"lat"?,"lng"?,"isDefault"?}` | `201` address. The first address is the default | `400 validation_error`, `422 country_not_supported`, `401`, `403 csrf_failed`, `409 address_limit_reached` (`details.max` = 10) |
| PATCH | `/api/users/me/addresses/:addressId` | session + CSRF | any subset of the POST fields (`phone`, `lat` and `lng` can be set to `null`) | `200` address | `400 invalid_id`, `400 validation_error`, `422 country_not_supported`, `401`, `403`, `404 address_not_found` |
| DELETE | `/api/users/me/addresses/:addressId` | session + CSRF | none | `204` | `400 invalid_id`, `401`, `403`, `404 address_not_found` |

Address object: `{"id": "addr:<uuid>", "label", "recipientName", "phone", "line1", "line2", "city", "region", "postalCode", "country", "lat", "lng", "isDefault", "createdAt"}`; `phone`, `lat` and `lng` are `null` when not set. Address validation (Pydantic with `extra="forbid"`, then `platform/address_validation.py` from 17/10):

| Field | Rule |
|-------|------|
| `label` | 1 to 40 characters |
| `recipientName` | 1 to 120 characters, free Unicode |
| `line1` | 1 to 200 characters; `line2` 0 to 200 |
| `city` | 1 to 100 characters |
| `region` | 0 to 100 characters; `""` where a country has none |
| `country` | `^[A-Z]{2}$` and an **enabled** row of `countries`, else `422 country_not_supported` |
| `postalCode` | checked against `countries.postal_code_regex` of that country when the regex is set; empty allowed only when the country has no regex; with no regex any 0 to 20 characters are accepted |
| `phone` | optional; parsed with `phonenumbers` 9.0.44 with the address country as default region, must be a valid number, stored as E.164. `030 1234567` in `DE` becomes `+49301234567`; `+81 3-1234-5678` in `DE` becomes `+81312345678`; `12345` in `FR` is rejected (verified) |
| `lat`, `lng` | both or neither (the `addresses_check` constraint); finite numbers from -90 to 90 and -180 to 180, enforced before the insert so the client gets `400`, not a database error. Needed only for last-mile delivery zones (feature 11); an address without them is stored and is `address_not_serviceable` only in a country that uses delivery zones |

Serviceability and tax are not checked here: checkout start rejects an unserviceable address with `422 address_not_serviceable` (feature 11) and prices tax from `(country, region)` (17/04). The `/api` rate-limit rule applies (feature 12).

`expiresAt` is now + 86400 s. `avatar` is a CloudFront URL built from `avatar_key`. `csrfToken` in `/me` lets the SPA recover it after a page reload; the SPA keeps it in memory only.

Validation (Pydantic, `features/auth/models.py`): email 3 to 254 characters with one `@`, stored as typed and compared lower-cased; password 12 to 128 characters and at most 72 UTF-8 bytes (conventions section 8); `firstName` 1 to 100 characters and `lastName` 0 to 100, both NFC-normalised and stripped, no control characters (`愛子`, `Nguyễn`, `O'Brien` and `José` all pass; there is no Latin-only rule); `phone` optional, at most 30 characters, parsed with `phonenumbers` using the user's `country` as the default region (no country and no `+` prefix → `400 validation_error`), stored as E.164; `country` a row of `countries`; `currency` an enabled currency; `locale` BCP 47 matching `users_locale_check`; `timezone` a name known to `zoneinfo`. An unset field takes the viewer-context value (section 1).

## 5. Flows

### Request authentication (every `/api/*` request)

The `before_request` hooks run in this order: trace ID (09) → session (this feature) → rate limiter (12).

```mermaid
flowchart TD
  A[Request] --> B{"__Host-session cookie?"}
  B -- no --> ANON[g.user_id = None]
  B -- yes --> C["HGETEX session:sha256 EX 86400 FIELDS 4 ..."]
  C -- "all nil" --> X[Clear cookie, anonymous]
  C -- "values" --> D{"createdAt older than 30 days?"}
  D -- yes --> X2[DEL session, clear cookie, anonymous]
  D -- no --> E["Pipeline: HEXPIRE user_sessions:userId 86400 FIELDS 1 tokenHash, JSON.GET user:uuid $.status"]
  E --> ST{"status present and not active?"}
  ST -- yes --> X3[DEL session and index field, clear cookie, anonymous]
  ST -- no --> F{"Unsafe method?"}
  F -- no --> OK[g.user_id = userId]
  F -- yes --> G{"X-CSRF-Token equals csrf?"}
  G -- yes --> OK
  G -- no --> R403[403 csrf_failed]
  C -- "valkey-state error" --> U{"Route needs a user?"}
  U -- yes --> R503[503 dependency_unavailable]
  U -- no --> ANON
```

Anonymous unsafe requests (guest cart writes) have no CSRF token to check. They are protected by `SameSite=Lax` on the guest cookie and by requiring `Content-Type: application/json`, which a cross-site HTML form cannot send without a CORS preflight; the API sends no CORS headers.

### Login

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant V as valkey-state
  participant PG as PostgreSQL
  B->>API: POST /api/auth/login {email, password}
  Note over API: rate limiter (12): rule /api/auth/login, 30 per 15 min per IP, fail closed
  API->>V: INCREX login_attempts:emailHash EX 900 ENX UBOUND 5
  alt applied = 0
    API->>V: TTL login_attempts:emailHash
    API-->>B: 429 too_many_attempts, Retry-After
  else applied = 1
    API->>PG: SELECT id, password_hash, status FROM users WHERE lower(email) = lower($1)
    Note over API: bcrypt.checkpw (dummy hash when no row), about 240 ms
    alt wrong password, unknown email or disabled
      API-->>B: 401 invalid_credentials
    else ok
      API->>V: DEL login_attempts:emailHash
      API->>V: Batch(atomic): HSETEX session:tokenHash ..., HSETEX user_sessions:userId ...
      API->>PG: UPDATE users SET last_login_at = now() + INSERT outbox (one tx)
      API->>V: cart_merge.lua KEYS cart:user:uuid cart:guest:id (feature 03)
      API-->>B: 200 {user, csrfToken, cartMerge}, Set-Cookie __Host-session, clear __Host-guest
    end
  end
```

The attempt is reserved **before** the password check. HACKATHON counts only failed attempts, which lets a burst of parallel guesses all pass the "fewer than 5" check before any of them increments: an unbounded number of bcrypt checks in one window. Reserving first makes the bound exact: 100 parallel wrong guesses produce at most 5 bcrypt checks. A successful login deletes the counter, so the 5-attempt budget only bites on repeated failures.

A failure in the `last_login_at` update or in the cart merge is logged and does not fail the login: the session already exists and both effects are non-essential.

### Registration

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant API as api
  participant PG as PostgreSQL
  participant V as valkey-state
  participant P as projector
  B->>API: POST /api/auth/register {email, password, firstName, lastName}
  Note over API: Pydantic validation, bcrypt.hashpw(cost 12)
  API->>PG: INSERT users ... RETURNING id, version + INSERT outbox user.created (one tx)
  alt 23505 on users_email_key
    API-->>B: 409 email_taken
  else created
    API->>V: Batch(atomic): HSETEX session:..., HSETEX user_sessions:...
    API->>V: cart_merge.lua (feature 03)
    API-->>B: 201 {user, csrfToken}, Set-Cookie
    P->>PG: SELECT read-model columns (no hash, email, phone, addresses)
    P->>V: project_json KEYS user:uuid ARGV version doc
  end
```

### Session lifecycle

```mermaid
stateDiagram-v2
  [*] --> Active: login or register (HSETEX EX 86400)
  Active --> Active: authenticated request (HGETEX EX 86400, all fields)
  Active --> Expired: 24 h without requests (field TTLs reach 0, key removed)
  Active --> Ended: logout (DEL + HDEL)
  Active --> Ended: createdAt older than 30 days (DEL on next request)
  Active --> Ended: disable_user, revoke_all_sessions(userId)
  Active --> Ended: user read model status not active (DEL on next request)
  Expired --> [*]
  Ended --> [*]
```

## 6. Consistency, concurrency and failure modes

| Case | Effect | Handling |
|------|--------|----------|
| `valkey-state` down | No sessions, no login | Login and register fail closed with `503 dependency_unavailable` (the per-IP limiter also fails closed for `/api/auth/login`). Routes that need a user return `503`; public routes serve anonymously |
| PostgreSQL down | No register or login (user rows are in PG); existing sessions keep working | `503` on register/login/me; other authenticated routes still validate sessions from Valkey |
| Valkey loses the last second (AOF `everysec`) | Sessions created in that second vanish | User signs in again; accepted RPO |
| Two logins for one user at once | Two sessions | Both valid; `user_sessions` holds both |
| Parallel wrong passwords | | `INCREX ... UBOUND 5` reserves attempts atomically: at most 5 bcrypt checks per email per 15 min |
| `HSETEX session` succeeds, `HSETEX user_sessions` fails | Not possible inside one `Batch(is_atomic=True)` | Both or neither |
| `user_sessions` field missing (cluster mode, or after a partial failure) | Count is one low | `HEXPIRE` returns `-2`; nothing else depends on the index |
| Read model `user:<uuid>` lags after register | Other features may not see the user for up to the projector delay | Auth endpoints read PostgreSQL (read-your-writes) |
| Deleted account (17/08) with live sessions | | The deletion job revokes the sessions the same way as `disable_user`; `validate()` rejects a session whose read model says `deleted`; login answers `401 invalid_credentials`. The email is rewritten to `deleted-<uuid>@deleted.invalid`, so the same address can register again |
| Disabled user with live sessions | | `disable_user()` commits `status = 'disabled'` in PostgreSQL, then, in the same request, calls `revoke_all_sessions(userId)`: `HKEYS user_sessions:<userId>`, then `DEL` each `session:<hash>` and the index. `validate()` also rejects a session when `user:<uuid>` has `status` other than `active`, which covers a session missing from the index. Login refuses `status = 'disabled'` and `'deleted'` |
| `revoke_all_sessions` fails after the PostgreSQL commit (valkey-state down) | Sessions stay in Valkey | The user is already disabled in PostgreSQL; the projector writes `status: "disabled"` when valkey-state is back and `validate()` rejects those sessions. `flask users disable` exits non-zero so the operator reruns it |
| Two address writes for one user at once | Could pass the 10-address check twice, or both set a default | `SELECT ... FOR UPDATE` on the `users` row serialises them; `addresses_one_default` is the guarantee for the default |

## 7. Security

- Token: 256 random bits; only `sha256(token)` is in Valkey, so `MONITOR`, `SLOWLOG`, an RDB/AOF file or a memory dump can't be replayed as a cookie.
- Cookie: `__Host-` prefix (requires `Secure`, `Path=/`, no `Domain`), `HttpOnly`, `SameSite=Lax`. Locally `SESSION_COOKIE_SECURE=false` drops `Secure`, and the cookie is named `session` instead, because browsers reject a `__Host-` cookie without `Secure`.
- Session fixation: a new token is minted on every login and register; an existing session cookie is deleted first.
- CSRF: per-session random token, `hmac.compare_digest`, on every `POST/PUT/PATCH/DELETE` with a session cookie.
- User enumeration: login returns the same `401 invalid_credentials` body for an unknown email, a wrong password and a disabled account, and runs bcrypt against a dummy hash so the timing matches (241 ms vs 241 ms measured). Registration does reveal that an email exists (`409 email_taken`); without an email provider there is no safe alternative, and the per-IP limit bounds the probing rate.
- Lock-out abuse: anyone who knows an email can spend its 5 attempts and lock it for 15 minutes. That is the HACKATHON requirement; the lock is short and lifts by itself.
- Absolute lifetime: a sliding session could live forever with regular use, so sessions older than 30 days (`createdAt`) are ended and the user signs in again.
- Passwords: 12 to 128 characters, at most 72 UTF-8 bytes, rejected (not truncated) above that.
- Logs: feature 09 redacts a field when its name, with `_` and `-` removed and lower-cased, is in `REDACT_FIELDS` or ends with `token`, `secret`, `password` or `apikey`. That covers `password`, `newPassword`, `csrfToken`, `X-CSRF-Token`, `Cookie`, `Set-Cookie` and `X-Origin-Verify` (feature 09 section 7 holds the list and its unit test). Log events carry `userId` and `emailHash`, never the email. Address and phone fields (`recipientName`, `line1`, `line2`, `phone`, `lat`, `lng`) are never logged; the address log event carries only `addressId`.
- Addresses: an `addressId` from the URL is parsed with `ids.parse_id("addr", ...)` and always matched together with the session's `user_id`, so one user can't read or change another's address.
- Consent: the cookie `__Host-consent` is parsed by `platform/consent.py` (17/07) into `g.consent`. This feature only reads it and writes nothing to it. Login, registration and the session, CSRF and `__Host-guest` cookies are strictly necessary and work with every purpose off. Registering does not grant a purpose: `test_register_sets_no_consent_cookie`. Account columns (`country`, `currency`, `locale`) are account data the user entered, not tracking.
- Personal data in logs and keys: the log events carry `userId` and `emailHash`, never the email, name, phone or address. IPs in log events are truncated (/24, /48) before they leave the process (17/11); the `ip` field of `session:<tokenHash>` is the raw address and lives at most 24 h after the last request. Phone numbers never appear in a key.
- ACL: covered by the `app-api` role in 00-platform section 7 (the only role definition); this feature needs keys `session:*`, `user_sessions:*`, `login_attempts:*` and `user:*` (read), and no channels.

## 8. Observability

- Metrics: `auth_logins_total{result="ok|invalid|locked|error"}`, `auth_registrations_total{result}`, `auth_session_validations_total{result="ok|missing|expired_absolute"}`, `auth_bcrypt_seconds` histogram, `auth_active_sessions` (sampled `HLEN` is not aggregated; use `auth_sessions_created_total` minus logouts as a trend).
- Log events: `auth.login.ok`, `auth.login.failed` (`emailHash`, `ipTruncated`, `attempt`), `auth.login.locked`, `auth.logout`, `auth.csrf_failed` (`path`, `userId`), `auth.user_disabled` (`userId`, `sessionsRevoked`), `auth.address.created|updated|deleted` (`userId`, `addressId`).
- Trace spans: `auth.validate_session`, `auth.bcrypt`, `auth.create_session`, `auth.merge_guest_cart`.

## 9. Test plan (TDD)

Write in this order.

1. Unit: `token_hash` is 64 hex characters and differs for different tokens; `email_hash(" Aiko@X.jp ") == email_hash("aiko@x.jp")` and the same for `"Nguyễn@X.vn"` (NFC).
2. Unit: password policy: 11 characters → `password_too_short`; 129 characters → `password_too_long`; 37 × `é` (74 bytes) → `password_too_long`; 36 × `é` passes.
3. Unit: `check_password` returns `False` for an unknown email and calls `bcrypt.checkpw` once (spy).
4. Integration (PG): register inserts one `users` row and one `outbox` row `user.created` with the same `version`; `Aiko@Example.jp` then `aiko@example.jp` → second raises unique violation → `409 email_taken`; same for `Nguyễn.An@Example.vn` and `NGUYỄN.an@example.vn`.
5. Integration (PG): `test_register_stores_bcrypt_cost_12_hash`: `password_hash` starts with `$2b$12$`.
6. Integration (Valkey): `create_session` writes four fields with `HTTL` 86400 and one `user_sessions` field.
7. Integration (Valkey): `test_validation_slides_every_session_field`: set all field TTLs to 100 s with `HEXPIRE`, validate, `HTTL` shows 86400 for all four.
8. Integration (Valkey): `test_session_expires_after_24h_without_requests`: `HPEXPIRE` the fields to 500 ms, sleep 1 s, `validate` returns `None` and the key is gone.
9. Integration: `test_session_older_than_30_days_is_ended` (write `createdAt` 31 days ago).
10. Integration: `test_active_sessions_counts_only_live_sessions`: three sessions, one field TTL 1 s, after 2 s `HLEN` = 2.
11. Integration: `test_login_is_rejected_after_five_attempts_within_15_minutes`; sixth → `429 too_many_attempts`, `Retry-After` ≤ 900; a correct password on the sixth try is also rejected.
12. Concurrency: `test_parallel_wrong_passwords_get_exactly_five_bcrypt_checks` (50 threads, spy counts `checkpw`).
13. Integration: successful login deletes `login_attempts:<emailHash>`.
14. Contract: every endpoint in section 4, success and each error code; `Set-Cookie` attributes exactly `Secure; HttpOnly; SameSite=Lax; Path=/`.
15. Contract: `test_unsafe_request_without_csrf_is_403`, with a wrong token is 403, with the right token passes; `GET` needs no token.
16. Contract: `test_logout_deletes_session_and_index_entry`; reusing the old cookie → `401`.
17. Integration: `test_unknown_email_takes_as_long_as_wrong_password`: medians of 5 runs differ by under 20%.
18. Integration: `test_registered_user_reaches_read_model_without_secrets`: after relay + projector, `JSON.GET user:<uuid>` has no `passwordHash`, `email`, `phone`, `addresses`.
19. Integration: `test_login_merges_guest_cart` (with feature 03) and `test_login_succeeds_when_merge_fails`.
20. Integration: valkey-state paused → login `503`; public `GET /api/products` still `200`.
21. Integration: `test_password_never_appears_in_logs` (capture `logs:app` and stdout during register and login).
22. Integration: `test_disable_user_revokes_every_session`: two sessions, `disable_user`, both cookies get `401` on `/me`, `user_sessions:<userId>` is gone.
23. Integration: `test_session_of_disabled_read_model_is_rejected`: set `user:<uuid>` `$.status` to `"disabled"` with `JSON.SET`; the next request is anonymous and the session key is deleted. A missing `user:<uuid>` document does not end the session.
24. Integration (PG): `test_address_crud`: create (first is default), list (default first), patch, delete; IDs are `addr:<uuid>`.
25. Integration (PG): `test_new_default_clears_old_default` and `test_eleventh_address_is_409` (`409 address_limit_reached`).
26. Unit (global profile): `test_register_defaults_come_from_viewer_context` (a request with `CloudFront-Viewer-Country: DE` and `Accept-Language: de` stores `country=DE`, `locale=de`, `currency=EUR`; a body value overrides each); `test_register_accepts_unicode_names_and_empty_last_name` (`愛子`/``, `An`/`Nguyễn`, `Zoë`/`O'Brien`); `test_register_phone_is_stored_as_e164` (`030 1234567` with `country=DE` → `+49301234567`; `+81 3-1234-5678` → `+81312345678`; `12345` with `country=FR` → `400`; a national number with no country → `400`); `test_register_rejects_disabled_currency_and_bad_locale` (`currency=AED`, `locale=de_DE`); `test_register_sets_no_consent_cookie`.
27. Integration (PG) `test_address_crud_with_global_fields`: a `JP` address (`region` `13`, `postalCode` `100-0001`, `recipientName` `愛子`), a `GB` address (no region, `SW1A 1AA`) and a `DE` address with phone `030 1234567` → stored as `+49301234567`; `test_address_postal_code_checked_per_country` (`100-0001` in `JP` passes, `1000001` passes, `10001` in `JP` fails, `SW1A 1AA` in `DE` fails; a country with no regex (`AE`, enabled in the test fixture) accepts any string up to 20 characters); `test_address_in_disabled_country_is_422` (`US`, `country_not_supported`); `test_address_lat_without_lng_is_400`; `test_patch_country_revalidates_postal_code` (`DE` `10115` patched to `country=GB` → `400`); `test_patch_phone_null_clears_phone` and `test_patch_lat_lng_null_clears_both`; address without `lat`/`lng` is stored.
28. Integration: `test_deleted_user_cannot_log_in` (status `deleted` → the same `401` body as a wrong password), `test_session_of_deleted_user_is_rejected` (`JSON.SET user:<uuid> $.status '"deleted"'` → next request anonymous, session key deleted), `test_deleted_email_can_register_again` (email rewritten to `deleted-<uuid>@deleted.invalid` frees the address).
29. Contract: `test_other_users_address_is_404` for `PATCH` and `DELETE`; `test_address_validation` (`lat` 91, `lng` -181, `NaN`, bad postal code for the country, unknown field → `400`; the old fields `street`, `state` are unknown now); address writes without CSRF → `403`.

## 10. Issue breakdown

See [`docs/issues/01-auth/`](../../issues/01-auth/):

1. [Registration and password policy](../../issues/01-auth/01-registration.md)
2. [Session store, request authentication and CSRF](../../issues/01-auth/02-sessions-and-csrf.md)
3. [Login with attempt limit and enumeration-safe errors](../../issues/01-auth/03-login.md)
4. [Logout, me, refresh and session tracking](../../issues/01-auth/04-logout-me-refresh.md)
5. [User read model projection](../../issues/01-auth/05-user-read-model.md)
6. [Delivery addresses](../../issues/01-auth/06-addresses.md)

## 11. Open questions

- `users.country` accepts any row of `countries`, enabled or not, because it is only a default for the viewer context. Checkout still refuses a disabled shipping country (`country_not_supported`).

- Should the read model keep `email` for features that want to show it (for example vendor dashboards)? This design leaves it out to keep PII out of Valkey; those features read PostgreSQL.

### HACKATHON.md examples this design does not copy

1. `HGETEX session:{token} EX 86400 FIELDS 1 userId` slides only `userId` (conventions section 7, bug 1). Fixed: all four fields.
2. `session:{token}` puts the raw bearer token in the key name. Fixed: `session:<sha256(token)>`.
3. `login_attempts:{email}` puts an email in a key name (conventions section 5). Fixed: `sha256(lower(email))`.
4. Counting only failed attempts lets parallel guesses exceed 5. Fixed: reserve with `INCREX` before the check.
5. `SADD user_sessions:{userId} {token}` never forgets ended sessions and stores raw tokens. Fixed: hash with field TTLs, keyed by token hash.
6. "Null reply → session expired": `HGETEX` on a missing key returns an array of nils, not a null reply. The code checks the first element.
7. "Store user JSON in Valkey using `JSON.SET`" with `passwordHash` in the document. Fixed: PostgreSQL row; the read model has no hash.
