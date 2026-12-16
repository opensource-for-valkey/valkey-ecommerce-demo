# 25. Transactional email: verification, password reset, order emails

> Not a HACKATHON.md challenge: it completes the shop around challenges 1 and 10. Depends on: 00-platform (job queue, outbox, CronJobs, compose stack), 01-auth (users, sessions, `revoke_all_sessions`, login attempts), 10-checkout and 11-delivery (order events), 12-rate-limiting (per-IP rules), 17-global-commerce (locales 17/03, money 17/02, log privacy 17/11, deletion 17/08), 15-ci-cd (SES in the AWS stack), 19-storefront-api (frontend adapters). Used by: 26-returns (return emails). ADR [0017](../adr/0017-transactional-email.md).

## 1. Goal and scope

Shoppers confirm that they own the email address they registered with. They can reset a forgotten password from a link, and they get an email when an order is confirmed, shipped, delivered or refunded. Operators see how many emails are sent, fail, bounce or are suppressed. Nothing personal reaches Valkey or the logs.

Decisions (ADR 0017):

- An `EmailProvider` protocol, implemented by `SesProvider` in AWS, `SmtpProvider` (Mailpit) locally and `MemoryProvider` in tests.
- Every email is first a row in `shop.email_messages`, created by one enqueue API: `enqueue(conn, template=, category=, locale=, user_id= | to=, params=, headers=, idempotency_key=, token_purpose=)`. A unique `idempotency_key` makes a repeated event produce one email. The `jobs:email` stream carries only the row ID. Feature 29 (newsletter) uses the same API with `to=`, category `marketing` and the one-click `List-Unsubscribe` headers.
- Link tokens are minted by the worker when it sends. Valkey keeps only `sha256(token)`, with a TTL. Redeeming is `GETDEL`, so a token works once.
- Bounces and complaints come back through SNS, are verified, hashed and written to `shop.email_suppressions`.

Templates in v1 (feature 29 adds `newsletter_confirm` and `newsletter_issue` with category `marketing`):

| Template | Trigger | Category | Token |
|------|---------|----------|-------|
| `verify_email` | registration (01-auth), `POST /api/auth/verify-email/resend` | security | `verify`, 24 h |
| `password_reset` | `POST /api/auth/password/forgot` | security | `reset`, 30 min |
| `password_changed` | successful reset | security | |
| `order_confirmed` | `order.confirmed` | order | |
| `order_shipped` | `order.shipped` (with the tracking link) | order | |
| `order_delivered` | `order.delivered` | order | |
| `order_refunded` | `order.payment_refunded` (late payment, 10-checkout section 5.5) | order | |
| `return_approved`, `return_rejected`, `return_refunded` | `events:return` (feature 26, issue 26/05) | order | |

Out of scope:

- the newsletter itself: signup, `marketing` consent and campaigns (feature 29). This feature supplies the delivery API it uses;
- changing the email address of an account (there is no endpoint in v1, so `verify_email` is bound to the address it was sent to);
- requiring verification before checkout (open question 1);
- SMS, push and WhatsApp;
- attachments, including invoices (feature 27 adds them);
- per-template email preferences.

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Sending never slows or fails the request | Request inserts the row and `XADD jobs:email`; the worker sends | `test_register_succeeds_when_provider_is_down` |
| No lost email | Row first; `email-sweep` re-enqueues `queued` rows older than 5 min | `test_sweep_requeues_row_whose_xadd_was_lost` |
| No duplicate email for one event | `UNIQUE (idempotency_key)`, for example `order_confirmed:<orderId>` | `test_duplicate_order_event_sends_one_email` |
| Retries and dead letter | ADR 0010: 5 attempts, backoff, `jobs:email:dead` | `test_transient_provider_error_retries_then_dead_letters` |
| Verification link proves ownership | 256-bit token, `email_token:verify:<sha256>` `EX 86400`, `GETDEL` | `test_verify_token_works_once` |
| Password reset token: hashed, 30 min, single use | `email_token:reset:<sha256>` `EX 1800`, `GETDEL` | `test_reset_token_expires_after_30_minutes`, `test_two_parallel_resets_with_one_token_one_wins` |
| A newer token cancels the older one | Pointer `email_token_user:<purpose>:<userId>` swapped with `SET ... GET` | `test_second_reset_email_invalidates_first_link` |
| Reset ends every session | `revoke_all_sessions(userId)` (01-auth section 6) after the commit | `test_reset_logs_out_every_session` |
| No account enumeration | `forgot` always returns `202` with the same body, padded to `FORGOT_MIN_RESPONSE_MS` | `test_forgot_same_response_for_unknown_and_known_email` |
| Rate limits | `pwreset_req:<emailHash>` 3 per hour; `email_resend:<userId>` 3 per hour; per-IP rules `/api/auth/password/`, `/api/auth/verify-email/` (feature 12) | `test_fourth_forgot_in_an_hour_sends_nothing`, `test_resend_limit_is_429` |
| Token never in logs, Referer or CDN logs | Link uses the URL fragment `#token=`; the body field `token` is in `REDACT_FIELDS` | `test_reset_link_has_token_in_fragment`, `test_token_not_in_log_records` |
| Templates per locale (`en`, `es`) | `templates/<template>/<locale>.{subject,txt,html}`, `match_locale` fallback | `test_every_template_has_every_enabled_locale`, `test_unknown_locale_falls_back_to_default` |
| Bounces and complaints stop sending | SNS-verified feedback → `email_suppressions`; worker checks before sending | `test_permanent_bounce_suppresses_order_emails`, `test_complaint_still_allows_requested_reset` |
| Feedback endpoint can't be forged | SNS signature v2, certificate host check, `TopicArn` check, `sns_msg:<MessageId>` dedupe | `test_feedback_rejects_bad_signature`, `test_feedback_rejects_foreign_cert_url`, `test_feedback_replay_is_ignored` |
| No address in Valkey or logs | Stream holds `emailId`; rows hold `address_hash`; log records carry `emailId` | `test_jobs_email_entry_has_only_email_id`, `test_no_address_in_valkey_after_full_flow` |

## 3. Data model

### PostgreSQL

New column and tables (added to `schema.sql` in issue 25/01):

```sql
-- users: set when a verify_email token is redeemed
email_verified_at  timestamptz,

CREATE TABLE email_messages (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id              uuid REFERENCES users (id) ON DELETE CASCADE,              -- NULL for a recipient without an account (newsletter, feature 29)
  to_address           text CHECK (position('@' IN to_address) > 1),              -- only when user_id IS NULL; PostgreSQL only, never copied to Valkey
  template             text NOT NULL CHECK (template ~ '^[a-z][a-z0-9_]{2,40}$'), -- 'verify_email', 'order_confirmed', 'newsletter_issue'; registry in code
  category             text NOT NULL CHECK (category IN ('security', 'order', 'marketing')),
  locale               text NOT NULL CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  address_hash         char(64) NOT NULL CHECK (address_hash ~ '^[0-9a-f]{64}$'),   -- sha256(lower(address)) when queued
  params               jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(params) = 'object'),   -- template inputs; no secrets, no tokens
  headers              jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(headers) = 'object'),  -- allow-listed extra headers (section 3, Python)
  token_purpose        text CHECK (token_purpose ~ '^[a-z_]{3,30}$'),             -- worker mints a link token of this purpose at send time
  idempotency_key      text UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 200),  -- caller-namespaced: 'order_confirmed:<orderId>'; NULL = no dedupe
  subject_id           uuid,                                                       -- order, return or campaign the email is about
  status               text NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'suppressed', 'skipped', 'bounced', 'complained')),
  attempts             smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
  provider             text,
  provider_message_id  text,
  last_error           text CHECK (length(last_error) <= 500),                     -- provider error code, never the address
  sent_at              timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              bigint NOT NULL DEFAULT 1,
  CHECK ((user_id IS NULL) = (to_address IS NOT NULL)),
  CHECK ((status IN ('sent', 'bounced', 'complained')) = (sent_at IS NOT NULL))
);
CREATE UNIQUE INDEX email_messages_provider_ref ON email_messages (provider, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX email_messages_user_idx ON email_messages (user_id, id DESC);
CREATE INDEX email_messages_address_idx ON email_messages (address_hash);
CREATE INDEX email_messages_open_idx ON email_messages (created_at) WHERE status IN ('queued', 'sending');

CREATE TABLE email_suppressions (          -- holds only a hash, so it survives account deletion
  address_hash       char(64) PRIMARY KEY CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  reason             text NOT NULL CHECK (reason IN ('bounce', 'complaint', 'manual')),
  source_message_id  text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            bigint NOT NULL DEFAULT 1
);
```

Statements:

```sql
-- enqueue for an account (consumer of order events); RETURNING gives a row only for the first delivery of the event
INSERT INTO shop.email_messages (user_id, template, category, locale, address_hash, params, headers, idempotency_key, subject_id)
SELECT u.id, %(template)s, %(category)s, coalesce(%(locale)s, u.locale),
       encode(sha256(convert_to(lower(u.email), 'UTF8')), 'hex'), %(params)s, %(headers)s, %(key)s, %(subject)s
FROM shop.users u WHERE u.id = %(user)s AND u.status = 'active'
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING id;

-- enqueue for an explicit address (newsletter subscriber without an account)
INSERT INTO shop.email_messages (to_address, template, category, locale, address_hash, params, headers, idempotency_key, subject_id)
VALUES (%(to)s, %(template)s, %(category)s, %(locale)s, %(hash)s, %(params)s, %(headers)s, %(key)s, %(subject)s)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING id;

-- worker claims a row; no row: already sent, suppressed or skipped, so ack and stop
UPDATE shop.email_messages SET status = 'sending', attempts = attempts + 1
WHERE id = %s AND status IN ('queued', 'sending')
RETURNING user_id, to_address, template, category, locale, params, headers, token_purpose, subject_id, attempts;

UPDATE shop.email_messages SET status = 'sent', provider = %s, provider_message_id = %s, sent_at = now()
WHERE id = %s AND status = 'sending';

-- bounce wins over complaint, complaint over manual
INSERT INTO shop.email_suppressions (address_hash, reason, source_message_id) VALUES (%s, %s, %s)
ON CONFLICT (address_hash) DO UPDATE SET reason = CASE
  WHEN excluded.reason = 'bounce' OR shop.email_suppressions.reason = 'bounce' THEN 'bounce'
  WHEN excluded.reason = 'complaint' OR shop.email_suppressions.reason = 'complaint' THEN 'complaint'
  ELSE 'manual' END;
```

`email_messages` is not an outbox aggregate: no other component reads it. Redeeming a `verify_email` token updates `users.email_verified_at` with an outbox row `user.updated`, so the projector adds `emailVerified` to `user:<uuid>`. The read model still holds no address. A password reset writes `user.password_changed` (aggregate `user`), which the `privacy` and `notify` groups ignore.

Account deletion (17/08) anonymises the `users` row instead of deleting it, so `ON DELETE CASCADE` doesn't fire. Its transaction must also run `DELETE FROM shop.email_messages WHERE user_id = %s`. A newsletter unsubscribe-and-forget (feature 29) runs `DELETE FROM shop.email_messages WHERE user_id IS NULL AND address_hash = %s`. Suppression rows stay.

`to_address` is the one place this feature stores an address outside `users`. It exists only for recipients without an account, and the worker reads it from PostgreSQL like `users.email`.

### Valkey (`valkey-state`)

| Key | Command | Reply |
|-----|---------|-------|
| `jobs:email` | `XADD jobs:email MAXLEN ~ 100000 * emailId <uuid> attempt 1` | entry ID |
| `email_token:<purpose>:<sha256(token)>` | mint: `SET email_token:reset:<h> '{"userId":"<uuid>","emailHash":"<hex>"}' EX 1800` (verify: `EX 86400`); a recipient without an account gets `{"emailHash":"<hex>"}` and the pointer is `email_token_user:<purpose>:<emailHash>` | `OK` |
| `email_token_user:<purpose>:<userId>` | mint, after the token key: `SET email_token_user:reset:<userId> <h> EX 1800 GET` → previous hash or nil; then `DEL email_token:reset:<previous>` | old hash / nil, then `1` |
| | redeem: `GETDEL email_token:reset:<h>` | JSON, or nil (expired, used or never existed) |
| | after redeem: `DELEX email_token_user:reset:<userId> IFEQ <h>` | `1` or `0` (a newer token exists) |
| `pwreset_req:<emailHash>` | `INCREX pwreset_req:<emailHash> EX 3600 ENX UBOUND 3` | `[n, 1]`, or `[3, 0]` when blocked |
| `email_resend:<userId>` | `INCREX email_resend:<userId> EX 3600 ENX UBOUND 3` | as above; blocked = `429` |
| `sns_msg:<MessageId>` | `SET sns_msg:<MessageId> 1 NX EX 86400` | `OK`, or nil for a replay |
| `user:<uuid>` | projector adds `$.emailVerified` (boolean) | |

The mint has no Lua script: it writes the new token key first, then swaps the pointer, then deletes the old token. If two mints for one user interleave, the token whose pointer swap ran last stays valid and the other is deleted. At most one link per purpose works. Each key is a single command, so this also works in cluster mode without hash tags.

`email_token:*` values hold a user ID and an address hash, never the address. `emailHash` binds a verification to the address it was sent to.

### Python (worker core)

```python
@dataclass(frozen=True)
class OutgoingEmail:
    to: str                 # users.email or email_messages.to_address, read just before send; never logged
    subject: str
    text: str
    html: str
    template: str
    category: str
    email_id: str           # becomes the SES tag and the Message-ID local part
    headers: dict[str, str] # allow-listed: List-Unsubscribe, List-Unsubscribe-Post

ALLOWED_HEADERS = frozenset({"List-Unsubscribe", "List-Unsubscribe-Post"})   # RFC 2369 / RFC 8058 one-click

def enqueue(conn, *, template: str, category: str, locale: str | None = None,
            user_id: str | None = None, to: str | None = None, params: dict | None = None,
            headers: dict[str, str] | None = None, idempotency_key: str | None = None,
            token_purpose: str | None = None, subject_id: str | None = None) -> str | None:
    """Insert the row in the caller's transaction. Exactly one of user_id / to. Returns the email ID, or None
    when idempotency_key already exists. The caller runs after_commit(xadd_email(id)); email-sweep covers a lost XADD."""
    if (user_id is None) == (to is None):
        raise ValueError("exactly one of user_id or to")
    for name, value in (headers or {}).items():
        if name not in ALLOWED_HEADERS or "\r" in value or "\n" in value or len(value) > 2000:
            raise ValueError(f"header not allowed: {name}")
    if template not in TEMPLATES or locale_missing(template, locale):
        raise ValueError(f"unknown template {template}")
    ...

def may_send(category: str, suppression: str | None) -> bool:
    if suppression is None:
        return True
    if suppression == "bounce":
        return False                                   # the address does not receive mail
    return category == "security"                      # complaint or manual: only what the user asked for

def handle_email_job(email_id: str, pg, state, provider, templates, now) -> str:
    row = claim(pg, email_id)                          # UPDATE ... status = 'sending' RETURNING
    if row is None:
        return "noop"
    rcpt = recipient(pg, row)                          # users.email (active users only) or row.to_address
    if rcpt is None:
        mark(pg, email_id, "skipped")
        return "skipped"
    if not may_send(row.category, suppression_for(pg, address_hash(rcpt.address))):
        mark(pg, email_id, "suppressed")
        return "suppressed"
    ctx = {**row.params, **context_for(pg, row)}       # params from the caller; order lines, totals, tracking code from PostgreSQL
    if row.token_purpose:
        ctx["link"] = mint_link(state, row.token_purpose, rcpt, now)   # bound to userId, or to addressHash without an account
    msg = templates.render(row.template, row.locale, ctx, to=rcpt.address, email_id=email_id, headers=row.headers)
    result = provider.send(msg)                        # transient errors raise -> queue retries
    mark_sent(pg, email_id, provider.name, result.provider_message_id)
    return "sent"
```

A permanent provider error (`MessageRejected`, `AccountSendingPausedException`, or a malformed address) raises `PermanentEmailError`. The row becomes `failed` with `last_error` set to the error code, and the job is acknowledged without a retry. Throttling, timeouts and 5xx errors raise `TransientEmailError` and go to the retry path of ADR 0010.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/auth/verify-email` | none (the link may be opened on another device) | `{"token"}` | `200 {"verified": true}` | `400 validation_error`, `400 invalid_token` (unknown, expired, used, or the address changed), `429 rate_limit_exceeded` |
| POST | `/api/auth/verify-email/resend` | session, CSRF | none | `202 {"status": "queued"}` | `401`, `403 csrf_failed`, `409 already_verified`, `429 too_many_requests` with `Retry-After` |
| POST | `/api/auth/password/forgot` | none | `{"email"}` | always `202 {"status": "accepted"}`, after at least `FORGOT_MIN_RESPONSE_MS` | `400 validation_error` (not an email address), `429 rate_limit_exceeded` (per IP only) |
| POST | `/api/auth/password/reset` | none | `{"token", "password"}` | `204`; the shopper signs in again | `400 password_too_short`, `400 password_too_long`, `400 invalid_token`, `429 rate_limit_exceeded` |
| POST | `/api/email/feedback/ses` | SNS signature | raw SNS JSON, at most 64 KB | `200` | `400 invalid_message`, `401 invalid_signature`, `403 unknown_topic`, `413` |

`GET /api/auth/me` and the login response gain `user.emailVerified`.

New `rate_limit_rules` rows (feature 12):

```sql
INSERT INTO shop.rate_limit_rules (path_prefix, anonymous, authenticated, window_seconds, algorithm) VALUES
 ('/api/auth/password/', 10, 10, 900, 'sliding'),
 ('/api/auth/verify-email/', 20, 20, 900, 'fixed'),
 ('/api/email/feedback/', 600, 600, 60, 'fixed');
```

`/api/auth/password/` joins `FAIL_CLOSED` (12-rate-limiting), like `/api/auth/login/`.

## 5. Flows

### Password reset

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as api
  participant V as valkey-state
  participant P as PostgreSQL
  participant W as email worker
  participant M as EmailProvider
  B->>A: POST /api/auth/password/forgot {email}
  A->>V: INCREX pwreset_req:emailHash EX 3600 ENX UBOUND 3
  alt under the limit
    A->>P: SELECT id, status FROM users WHERE lower(email) = lower(email)
    opt active user
      A->>P: INSERT email_messages template password_reset, COMMIT
      A->>V: XADD jobs:email emailId
    end
  end
  A-->>B: 202 accepted (padded to FORGOT_MIN_RESPONSE_MS)
  W->>P: UPDATE email_messages SET status sending RETURNING
  W->>V: SET email_token:reset:h EX 1800, SET email_token_user:reset:userId h EX 1800 GET, DEL old
  W->>M: send(link with #token=)
  W->>P: UPDATE status sent
  B->>A: POST /api/auth/password/reset {token, password}
  A->>A: validate password rules first
  A->>V: GETDEL email_token:reset:sha256(token)
  A->>P: UPDATE users SET password_hash, outbox user.password_changed, INSERT email_messages password_changed, COMMIT
  A->>V: revoke_all_sessions(userId), DEL login_attempts:emailHash, DELEX pointer IFEQ h, XADD jobs:email
  A-->>B: 204
```

### Email verification

Registration (01-auth) inserts the `verify_email` row in the same transaction as the user. After the commit it sends `XADD jobs:email`. Redeeming runs `GETDEL email_token:verify:<h>` and compares `emailHash` with the hash of the current address. Then `UPDATE shop.users SET email_verified_at = now() WHERE id = %s AND status = 'active' AND email_verified_at IS NULL RETURNING version` runs, plus outbox `user.updated` when a row came back. A second redemption of the same token is `400 invalid_token`. A second token for a user who is already verified returns `200`, because the goal is met.

### Order emails

```mermaid
flowchart LR
  EO[events:order] -->|group email| C[email consumer]
  ER[events:return] -->|group email| C
  C -->|order.confirmed, shipped, delivered, payment_refunded| INS[INSERT email_messages ON CONFLICT DO NOTHING]
  INS -->|new row or row still queued| Q[jobs:email]
  INS -->|conflict and already sent| ACK[XACKDEL]
  Q --> W[email worker]
```

The `email` consumer group (jobs process, created by `flask streams init`) maps `order.confirmed` → `order_confirmed`, `order.shipped` → `order_shipped`, `order.delivered` → `order_delivered` and `order.payment_refunded` → `order_refunded`, with `idempotency_key = <template>:<orderId>`. It acknowledges `order.created` and `order.cancelled`. A pending order cancelled by the shopper or by expiry never took money, and a refund of a late payment has its own event. The worker loads the order, its lines and the tracking code from PostgreSQL at send time and renders money with 17/02 in the order's currency. So the email shows what the shopper paid, not a converted amount.

### Bounce and complaint feedback

1. Parse the JSON (at most 64 KB).
2. `TopicArn` must equal `SES_FEEDBACK_TOPIC_ARN`, otherwise `403`.
3. `SignatureVersion` must be `2` (SHA256withRSA). `SigningCertURL` must match `^https://sns\.<SES_REGION>\.amazonaws\.com/SimpleNotificationService-[0-9a-f]+\.pem$`. The certificate is fetched with `httpx` (2 s timeout) and cached in process memory for 24 h, and the signature is checked over the canonical string of the message type. `Timestamp` must be within 1 h.
4. `SET sns_msg:<MessageId> 1 NX EX 86400`. On a replay, answer `200` and do nothing.
5. `SubscriptionConfirmation`: `GET SubscribeURL` only if its host is `sns.<SES_REGION>.amazonaws.com`.
6. `Notification` with `eventType`:
   - `Bounce` and `bounceType = Permanent`: suppress each recipient as `bounce`;
   - `Complaint`: suppress as `complaint`;
   - `Transient` bounce: only counted.

   Each recipient address is hashed at once. `UPDATE shop.email_messages SET status = 'bounced' | 'complained' WHERE provider = 'ses' AND provider_message_id = mail.messageId`.

Locally, `flask email simulate-feedback <emailId> bounce|complaint` calls the same handler after the signature step, because Mailpit has no bounces.

## 6. Consistency, concurrency and failure modes

| Failure | Behaviour |
|---------|-----------|
| `XADD` fails after the row commits | The request still succeeds. `email-sweep` (every 5 min, `lock:job:email-sweep`) re-enqueues rows `queued` or `sending` that are older than 5 min and have fewer than 5 attempts |
| Worker dies after `send` and before `mark_sent` | `XAUTOCLAIM` redelivers, the row is still `sending`, and the email goes out twice. Accepted (ADR 0017) |
| Provider throttles or returns 5xx | Retry with backoff through `jobs:delayed`. After 5 attempts: `jobs:email:dead`, row `failed`, alert |
| Provider rejects the message | Row `failed`, no retry, `emails_sent_total{result="failed"}` |
| `valkey-state` down during `forgot` | `/api/auth/password/` fails closed: `503 dependency_unavailable`, so the limiter can't be skipped |
| `valkey-state` down during the reset redeem | `503`; the token is not consumed |
| PostgreSQL fails after `GETDEL` | The token is spent and the password is unchanged. `503`, and the shopper asks for a new link. Validating the password before `GETDEL` keeps this to infrastructure failures |
| Two resets with one token | `GETDEL` returns the value to exactly one request; the other gets `400 invalid_token` |
| Reset while the user is signed in elsewhere | `revoke_all_sessions` after the commit. If it fails, `revoke_all_sessions` is enqueued on `jobs:auth` and retried |
| Order event delivered twice, or to two consumers | `UNIQUE (idempotency_key)`: one row, one email |
| User deleted before the job runs | Worker finds `status = 'deleted'` → `skipped` |
| Mint succeeds, send fails, retry | The retry mints a new token and the pointer swap deletes the first one. Only the delivered link works |

## 7. Security

- **No enumeration.**
  - `forgot` answers `202` for unknown, disabled and over-limit addresses alike, and always after at least `FORGOT_MIN_RESPONSE_MS` (default 300). The test measures 50 calls of each kind and requires medians within 20 ms.
  - `verify-email/resend` needs a session, so it reveals nothing.
  - Registration still answers `409 email_taken` (01-auth section 7). With email in place, open question 2 proposes sending an "account already exists" email instead.
- **Tokens:**
  - `secrets.token_urlsafe(32)`, compared through the hash lookup, so there is no timing side channel on the value;
  - the token is in the fragment of `PUBLIC_BASE_URL + "/account/reset#token=..."`; the page posts it in the body and removes it from the address bar with `history.replaceState`;
  - the `Referrer-Policy: no-referrer` header on `/account/*` pages comes from CloudFront (15-ci-cd/03).
- **Password reset:**
  - applies the 01-auth password rules;
  - ends every session and clears `login_attempts:<emailHash>`;
  - sends a `password_changed` notice that does not contain the reset link.
- **Webhook:** signature v2 only, pinned certificate host, pinned topic, replay dedupe, a size limit, and no redirects when fetching the certificate. The endpoint never echoes the payload.
- **Templates:**
  - Jinja2 with `autoescape=True` for HTML; subjects and text are rendered with autoescape off, and newlines are stripped from subjects to stop header injection;
  - names are user input, so they are escaped;
  - links are built only from `PUBLIC_BASE_URL` and IDs.
- **IAM (AWS):** the node role gets `ses:SendEmail` on the domain identity and the configuration set only, with the condition `ses:FromAddress = EMAIL_FROM`. The SNS topic policy lets only SES publish to it.
- **Privacy:** no address in Valkey or logs. `REDACT_FIELDS` already masks `email`, `token` and `password`; add `subscribeurl` and `signature` so SNS fields are not logged either.

## 8. Observability

- Metrics:
  - `emails_enqueued_total{template,category}`;
  - `emails_sent_total{template,category,result="sent|failed|suppressed|skipped"}`;
  - `email_send_duration_seconds{provider}` (histogram);
  - `email_feedback_total{type="bounce_permanent|bounce_transient|complaint"}`;
  - `email_tokens_redeemed_total{purpose,result="ok|invalid"}`;
  - `password_reset_requests_total{result="accepted|throttled"}`, which has no label for unknown accounts;
  - `stream_group_lag{stream="jobs:email"}` (00-platform).
- Alerts:
  - `jobs:email` `lag + pending > 500` for 10 min;
  - bounce rate (`bounce_permanent / sent`, 24 h) above 2 %, which is well under the SES review threshold;
  - any `jobs:email:dead` growth;
  - `emails_sent_total{result="failed"}` rate above 1 % over 1 h.
- Log events: `email.queued`, `email.sent`, `email.failed`, `email.suppressed`, `email.feedback`, `auth.password_reset`, `auth.email_verified`. Each carries `emailId`, `template`, `category`, `userId` (when there is one), `providerMessageId` and `traceId`, never the address or token.
- Span `email.send` with attribute `email.template`.

## 9. Test plan (TDD)

1. Unit `may_send`: bounce blocks every category; complaint and manual allow only `security`; no suppression allows all. Unit `enqueue`: exactly one of `user_id` and `to`; a header outside `ALLOWED_HEADERS`, or a value with CR or LF, raises; an unknown template or a missing locale file raises; a repeated `idempotency_key` returns `None`.
2. Unit templates: `test_every_template_has_every_enabled_locale` (subject, txt, html for `en` and `es`); `test_html_escapes_user_names`; `test_subject_has_no_newline`; `test_money_rendered_in_order_currency` (JPY with 0 decimals, INR); `test_unknown_locale_falls_back_to_default`.
3. Integration with `MemoryProvider`, PostgreSQL and Valkey: `test_jobs_email_entry_has_only_email_id`; `test_duplicate_order_event_sends_one_email`; `test_explicit_address_email_sent_with_list_unsubscribe_headers` (Mailpit shows `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`); `test_transient_provider_error_retries_then_dead_letters`; `test_permanent_error_marks_failed_without_retry`; `test_sweep_requeues_row_whose_xadd_was_lost`; `test_deleted_user_email_is_skipped`.
4. Integration with Mailpit (compose service in CI): `test_smtp_provider_delivers_to_mailpit` reads the Mailpit API and checks the subject and the `X-Email-Id` header.
5. Integration tokens: `test_verify_token_works_once`; `test_verify_token_bound_to_address`; `test_reset_token_expires_after_30_minutes` (TTL read with `TTL`, plus a fake clock in the worker); `test_second_reset_email_invalidates_first_link`; `test_two_parallel_resets_with_one_token_one_wins` (threads); `test_reset_logs_out_every_session`; `test_reset_clears_login_attempts`.
6. Contract: every endpoint in section 4 with each error code; `test_forgot_same_response_for_unknown_and_known_email` (body, headers, status); `test_forgot_timing_is_flat` (medians within 20 ms); `test_fourth_forgot_in_an_hour_sends_nothing`; `test_resend_limit_is_429`; `test_me_returns_email_verified`.
7. Webhook: a test CA and certificate, with the host allow-list pointed at a local fake in the test settings. `test_feedback_rejects_bad_signature`, `test_feedback_rejects_signature_v1`, `test_feedback_rejects_foreign_cert_url`, `test_feedback_rejects_unknown_topic`, `test_feedback_replay_is_ignored`, `test_permanent_bounce_suppresses_order_emails`, `test_complaint_still_allows_requested_reset`, `test_transient_bounce_only_counts`.
8. Privacy: `test_no_address_in_valkey_after_full_flow` (`SCAN` plus `DUMP` of every key, no `@`), `test_token_not_in_log_records`, `test_account_deletion_removes_email_messages`.
9. Frontend (Vitest): `VerifyEmailPage.test.jsx`, `ForgotPasswordPage.test.jsx`, `ResetPasswordPage.test.jsx`, all against mock and API adapters; `test_reset_page_removes_token_from_url`.
10. End-to-end (Playwright, compose stack with Mailpit): register → open the verification email from the Mailpit API → verified badge; forgot → reset → the old session is signed out.

## 10. Issue breakdown

- [`25-email/01`](../../issues/25-email/01-email-delivery.md) EmailProvider, Mailpit and SES providers, `email_messages`, `jobs:email` worker, templates, suppression check, `email-sweep`, metrics
- [`25-email/02`](../../issues/25-email/02-email-verification.md) Email verification
- [`25-email/03`](../../issues/25-email/03-password-reset.md) Password reset
- [`25-email/04`](../../issues/25-email/04-order-emails.md) Order emails from the outbox
- [`25-email/05`](../../issues/25-email/05-ses-feedback-and-infra.md) SES in the AWS stack, SNS bounce and complaint webhook
- [`25-email/06`](../../issues/25-email/06-frontend-account-email.md) Storefront: verify, forgot and reset pages

## 11. Open questions

1. Should checkout require a verified address? v1 shows a banner only, because blocking would add a step to the demo path.
2. Should registration with a taken address send an "account already exists" email and answer `201`-like, so it can't be used for enumeration? This changes the 01-auth contract.
3. SES production access must be requested for the demo account. Until then, only verified inboxes receive mail.
