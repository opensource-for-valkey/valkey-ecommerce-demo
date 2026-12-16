# 29. Newsletter and contact form

> Not a HACKATHON.md challenge: wires the storefront's newsletter boxes and contact page to the backend. Depends on: 00-platform (job queue), 01-auth (sessions, CSRF), 12-rate-limiting (rule rows), 17-global-commerce (consent `marketing`, export and deletion, log privacy), 18-ldap (staff sign-in), 19-storefront-api (API client and adapters), 21-staff-console (staff shell), 25-email (sending).

## 1. Goal and scope

Shoppers subscribe to the newsletter from the boxes on every home page (`NewsletterOne`, `NewsletterTwo`, `NewsletterThree`) and the footer, and write to the shop from `/contact`. Today both forms are `action="#"`.

Newsletter:

- **Double opt-in.** `POST /api/newsletter/subscribe` stores a `pending` subscriber and emails a confirmation link; only the click (a `POST` from the confirm page) makes it `confirmed`. Nobody gets newsletters for an address they don't control.
- **Gated by `marketing` consent** (ADR 0016, 17/07): the API refuses to subscribe a viewer whose consent cookie says `marketing=0` (`409 marketing_consent_required`). The form's checkbox posts `/api/consent` with `marketing: true` first. This is the first v1 feature that uses the `marketing` purpose; 17-global-commerce section 5.7 lists it as "none in v1".
- **Unsubscribe** with a signed link in every newsletter email, and RFC 8058 one-click unsubscribe (`List-Unsubscribe` and `List-Unsubscribe-Post` headers). Withdrawing `marketing` consent while signed in unsubscribes the user's address too.
- **No enumeration**: subscribe always answers `202 {"status": "check_your_email"}`, whatever the address's state.

Contact form:

- `POST /api/contact` stores the message in PostgreSQL, sends an acknowledgement email with a reference, and puts the message in the staff inbox.
- Abuse controls: rate limit per IP and per user (feature 12 rule), a honeypot field, a per-address daily cap, and dedupe of identical resubmissions.
- Staff inbox in the staff console: list, read, assign, change status, reply by email (via 25).

Both: export and deletion hooks (17/08), IP truncation (17/11), retention.

Out of scope: composing and sending newsletter campaigns (the list is ready for a campaign tool: `confirmed` rows by locale, the unsubscribe helper and the headers are here; the sending UI is not), segmentation, open and click tracking (no tracking pixels: they would need `analytics` consent and add little), attachments on contact messages, a public help centre, CAPTCHA (honeypot and limits first; a CAPTCHA provider is a third party that sees the visitor).

**Bloom filter considered and rejected.** An "already subscribed?" Bloom filter would answer "maybe yes" for addresses that are not subscribed; acting on that (skipping the confirmation email) silently loses a real sign-up, which is exactly the false-positive cost `modules/bloom.md` forbids. The exact answer is one indexed PostgreSQL lookup on `email_hash` (unique), and the hot path is protected by rate limits, not by a filter.

```mermaid
flowchart LR
  NL[Newsletter box] -->|POST /api/consent marketing| API
  NL -->|POST /api/newsletter/subscribe| API
  API --> PG[(newsletter_subscribers)]
  API -->|enqueue newsletter_confirm| EM[25-email jobs]
  EM --> MAIL[Mailbox]
  MAIL -->|link /newsletter/confirm| CP[Confirm page] -->|POST /api/newsletter/confirm| API
  CF[Contact form] -->|POST /api/contact| API
  API --> CM[(contact_messages)]
  API -->|enqueue contact_ack| EM
  ST[Staff inbox] -->|/api/admin/contact-messages| API
  API -->|enqueue contact_reply| EM
```

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Subscribe only with marketing consent | `consent.allows(g.consent, "marketing")` before any write | `test_subscribe_without_marketing_consent_is_409` |
| Double opt-in | `pending` row with a hashed 48 h token; `POST /api/newsletter/confirm` | `test_subscriber_is_pending_until_confirmed`, `test_expired_token_is_410` |
| Link scanners can't confirm or unsubscribe | Links open frontend pages that `POST`; the one-click `POST` is the RFC 8058 form only | `test_get_confirm_changes_nothing` |
| No address enumeration | Same `202` body and timing class for new, pending, confirmed and unsubscribed | `test_subscribe_response_is_identical_for_every_state` |
| Limit confirmation emails | `SET newsletter_confirm_sent:<emailHash> 1 NX EX 600` and `INCREX newsletter_sends:<emailHash>:<YYYYMMDD> EX 86400 ENX UBOUND 3` | `test_confirmation_resent_at_most_every_10_minutes`, `test_at_most_3_confirmations_per_address_per_day` |
| Signed one-click unsubscribe | HMAC link, `List-Unsubscribe` + `List-Unsubscribe-Post` headers, CSRF-exempt `POST` | `test_one_click_unsubscribe`, `test_tampered_signature_is_403`, `test_welcome_email_has_list_unsubscribe_headers` |
| Consent withdrawal unsubscribes | Hook on `marketing` withdrawal (17/07) | `test_withdrawing_marketing_unsubscribes_signed_in_user` |
| Unsubscribed addresses are not kept | `email` set to `NULL`, `email_hash` kept as suppression | `test_unsubscribe_forgets_the_address` |
| Contact form stored and acknowledged | `contact_messages`, `contact_ack` email | `test_contact_message_stored_and_acknowledged` |
| Contact abuse controls | Rule `/api/contact`, honeypot `website`, `contact_sends:<emailHash>:<YYYYMMDD>`, `contact_dedupe:<hash>` | `test_contact_rate_limited_per_ip`, `test_honeypot_stores_nothing`, `test_identical_resubmission_returns_same_reference` |
| Staff inbox | `/api/admin/contact-messages*` (staff `admin` or `support`) | `test_support_can_read_and_reply`, `test_customer_cannot_read_inbox` |
| Privacy | Export keys, deletion, retention purge, IP truncation | `test_export_includes_newsletter_and_contact`, `test_account_deletion_unsubscribes_and_deletes_messages`, `test_contact_purge_after_retention`, `test_contact_ip_is_truncated` |

## 3. Data model

### PostgreSQL

New in `schema.sql` (verified on `postgres:18` after `schema.sql` and `reference-data.sql`; results under the block):

```sql
CREATE TABLE newsletter_subscribers (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  email               text CHECK (position('@' IN email) > 1),                 -- NULL once unsubscribed: only the hash stays, as a suppression entry
  email_hash          char(64) NOT NULL UNIQUE CHECK (email_hash ~ '^[0-9a-f]{64}$'),   -- sha256(lower(email)) hex
  user_id             uuid REFERENCES users (id) ON DELETE SET NULL,
  locale              text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  country             char(2) REFERENCES countries (code),
  source              text NOT NULL DEFAULT 'footer' CHECK (source IN ('footer', 'home', 'account')),
  policy_version      text NOT NULL,                                           -- consent policy in force at sign-up
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'unsubscribed')),
  confirm_token_hash  char(64) UNIQUE CHECK (confirm_token_hash ~ '^[0-9a-f]{64}$'),
  confirm_expires_at  timestamptz,
  confirmed_at        timestamptz,
  unsubscribed_at     timestamptz,
  unsubscribe_reason  text CHECK (unsubscribe_reason IN ('link', 'one_click', 'consent_withdrawn', 'account_deleted', 'staff')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             bigint NOT NULL DEFAULT 1,
  CHECK ((status = 'unsubscribed') = (email IS NULL)),
  CHECK ((status = 'unsubscribed') = (unsubscribed_at IS NOT NULL)),
  CHECK ((status = 'unsubscribed') = (unsubscribe_reason IS NOT NULL)),
  CHECK ((confirm_token_hash IS NULL) = (confirm_expires_at IS NULL)),
  CHECK (status <> 'pending' OR confirm_token_hash IS NOT NULL),
  CHECK (status <> 'confirmed' OR (confirmed_at IS NOT NULL AND confirm_token_hash IS NULL))
);
CREATE INDEX newsletter_subscribers_user_idx ON newsletter_subscribers (user_id);
CREATE INDEX newsletter_subscribers_confirmed_idx ON newsletter_subscribers (locale, id) WHERE status = 'confirmed';
CREATE TRIGGER touch_row BEFORE UPDATE ON newsletter_subscribers FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE contact_messages (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id      uuid REFERENCES users (id) ON DELETE SET NULL,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  email        text NOT NULL CHECK (position('@' IN email) > 1),
  email_hash   char(64) NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),        -- finds a guest's messages for export and deletion
  phone        text CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'),
  topic        text NOT NULL DEFAULT 'other' CHECK (topic IN ('order', 'delivery', 'payment', 'seller', 'privacy', 'other')),
  order_id     uuid REFERENCES orders (id),                                     -- only an order of the signed-in sender
  subject      text NOT NULL CHECK (length(subject) BETWEEN 1 AND 150),
  body         text NOT NULL CHECK (length(body) BETWEEN 10 AND 5000),
  locale       text NOT NULL DEFAULT 'en' CHECK (locale ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  ip_prefix    text NOT NULL DEFAULT '',                                         -- /24 or /48 from platform/logprivacy.truncate_ip
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'answered', 'closed', 'spam')),
  assigned_to  text,                                                             -- staff uid
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      bigint NOT NULL DEFAULT 1,
  CHECK (order_id IS NULL OR user_id IS NOT NULL)
);
CREATE INDEX contact_messages_status_idx     ON contact_messages (status, id DESC);
CREATE INDEX contact_messages_user_idx       ON contact_messages (user_id);
CREATE INDEX contact_messages_email_hash_idx ON contact_messages (email_hash);
CREATE INDEX contact_messages_order_idx      ON contact_messages (order_id);
CREATE INDEX contact_messages_created_idx    ON contact_messages (created_at);
CREATE TRIGGER touch_row BEFORE UPDATE ON contact_messages FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE contact_replies (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  message_id  uuid NOT NULL REFERENCES contact_messages (id) ON DELETE CASCADE,
  staff_uid   text NOT NULL,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_replies_message_idx ON contact_replies (message_id, id);
```

The `touch_row` triggers are explicit for the same reason as in feature 28 section 3.

Verified: a `pending` row without a token fails `newsletter_subscribers_check4`; `confirmed` while the token is still set fails `newsletter_subscribers_check5`; `unsubscribed` that keeps `email` fails `newsletter_subscribers_check`; the correct confirm and unsubscribe updates passed with `version` 2 and 3 and `email` NULL; a second row for the same `email_hash` fails `newsletter_subscribers_email_hash_key` (re-subscribing updates the existing row); a 9-character body fails `contact_messages_body_check`; an `order_id` without `user_id` fails `contact_messages_check`.

No outbox: nothing here has a read model, and email sending is a job (25), enqueued after the transaction commits (section 6).

### Valkey

| Key | Type | TTL | Commands (verified on `valkey/valkey-bundle:9.2-alpine`) |
|-----|------|-----|----------------------------------------------------------|
| `newsletter_confirm_sent:<emailHash>` | String `1` | 10 min | `SET newsletter_confirm_sent:<h> 1 NX EX 600` → `OK` (send), nil (a confirmation went out less than 10 minutes ago: don't send) |
| `newsletter_sends:<emailHash>:<YYYYMMDD>` | Counter | 24 h | `INCREX newsletter_sends:<h>:20261216 EX 86400 ENX UBOUND 3` → `[1, 1]`, `[2, 1]`, `[3, 1]`, then `[3, 0]` (cap reached: don't send); `TTL` `86400` |
| `contact_sends:<emailHash>:<YYYYMMDD>` | Counter | 24 h | `INCREX contact_sends:<h>:<date> EX 86400 ENX UBOUND 5`; `[5, 0]` → `429 too_many_messages` |
| `contact_dedupe:<sha256(emailHash + "\n" + subject + "\n" + body)>` | String, the message ID | 10 min | `SET contact_dedupe:<h> contact:<uuid> NX EX 600` → `OK`; on nil, `GET contact_dedupe:<h>` → the first message's ID, returned as the reference |
| `rl:<subject>:/api/newsletter/:...`, `rl:<subject>:/api/contact/:log` | Feature 12 keys | window | Rules below |
| `lock:job:contact-purge` | String (00 `lock:job:<name>`) | job timeout | `SET ... NX PX`, `DELEX ... IFEQ` |

`<emailHash>` is `sha256(lower(email))` hex (conventions section 5): no address appears in a key. `<YYYYMMDD>` is the UTC date.

Rate-limit rules (rows for `rate_limit_rules`, feature 12): `('/api/newsletter', 5, 10, 3600, 'sliding')`, `('/api/contact', 3, 5, 3600, 'sliding')`. The one-click unsubscribe `POST` is under `/api/newsletter/` too; 5 per hour per IP is enough for a person and for a mailbox provider's single one-click request.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/newsletter/subscribe` | none or session; CSRF when signed in | `{email, source: "footer"\|"home"\|"account", locale?}` | `202 {"status": "check_your_email"}` always | `400 validation_error` (email syntax, at most 254 characters), `409 marketing_consent_required`, `429` |
| POST | `/api/newsletter/confirm` | none | `{token}` | `200 {"status": "confirmed"}` (also when already confirmed with this token's row) | `400 validation_error`, `404 invalid_token`, `410 token_expired` (`details.resubscribe: true`) |
| POST | `/api/newsletter/unsubscribe` | none (signature is the credential); CSRF-exempt | query `?s=<subscriberId>&sig=<b64url>`; body `List-Unsubscribe=One-Click` (RFC 8058, form-encoded) or `{}` from the page | `200 {"status": "unsubscribed"}`, idempotent | `403 invalid_signature`, `429` |
| GET | `/api/newsletter/me` | session | | `200 {"status": "none"\|"pending"\|"confirmed"\|"unsubscribed"}` for the user's account email | `401` |
| POST | `/api/contact` | none or session; CSRF when signed in | `{name, email, phone?, topic, orderId?, subject, message, website}` (`website` is the honeypot and must be empty) | `202 {"reference": "contact:<uuid>"}` | `400 validation_error`, `403 forbidden` (`orderId` not the caller's), `429` (rule, or `too_many_messages` from the daily cap) |
| GET | `/api/admin/contact-messages` | staff `admin` or `support` | `?status=` (repeatable, default `new`, `open`), `?assigned=me`, `limit`, `cursor` (keyset `id DESC`) | `200 {items: [{id, name, email, topic, subject, status, assignedTo, orderId, createdAt}], nextCursor}` | `401`, `403` |
| GET | `/api/admin/contact-messages/:id` | staff | | `200 {..., body, phone, locale, replies: [{staffUid, body, createdAt}], version}` | `404` |
| PATCH | `/api/admin/contact-messages/:id` | staff, CSRF, `If-Match: "<version>"` | `{status?, assignedTo?}` | `200` as GET | `400`, `404`, `409 version_conflict` |
| POST | `/api/admin/contact-messages/:id/reply` | staff, CSRF | `{body}` | `201 {replyId}`; status becomes `answered` | `400`, `404`, `409 message_closed` (status `spam`) |

`contact:` and `subscriber:` are new ID domains (conventions section 4). The confirm link is `PUBLIC_BASE_URL + "/newsletter/confirm?token=<token>"`; the unsubscribe link is `PUBLIC_BASE_URL + "/newsletter/unsubscribe?s=<id>&sig=<sig>"`. Both open React pages that call the `POST` endpoints.

## 5. Flows

### 5.1 Subscribe and confirm

```mermaid
sequenceDiagram
  participant B as Browser (newsletter box)
  participant A as Flask api
  participant P as PostgreSQL
  participant V as valkey-state
  participant E as 25-email job
  B->>A: POST /api/consent {marketing: true, ...} (if the cookie says 0)
  B->>A: POST /api/newsletter/subscribe {email}
  A->>A: rate limit, consent.allows(marketing) else 409
  A->>P: upsert by email_hash (new or unsubscribed: pending with a new token hash, pending: new token, confirmed: no change)
  alt row is pending
    A->>V: SET newsletter_confirm_sent:<h> 1 NX EX 600
    A->>V: INCREX newsletter_sends:<h>:<date> EX 86400 ENX UBOUND 3
    A->>E: enqueue newsletter_confirm (if both allowed)
  end
  A-->>B: 202 check_your_email
  B->>A: POST /api/newsletter/confirm {token} (from the confirm page)
  A->>P: UPDATE ... SET status = 'confirmed' WHERE confirm_token_hash = sha256(token) AND confirm_expires_at > now()
  A->>E: enqueue newsletter_welcome with List-Unsubscribe headers
  A-->>B: 200 confirmed
```

Upsert (one statement; `:token_hash` is `sha256` of a fresh `secrets.token_urlsafe(32)`, sent only in the email):

```sql
INSERT INTO shop.newsletter_subscribers AS s
  (email, email_hash, user_id, locale, country, source, policy_version, confirm_token_hash, confirm_expires_at)
VALUES (:email, :email_hash, :user_id, :locale, :country, :source, :policy_version, :token_hash, now() + interval '48 hours')
ON CONFLICT (email_hash) DO UPDATE
  SET email = EXCLUDED.email, user_id = COALESCE(EXCLUDED.user_id, s.user_id), locale = EXCLUDED.locale,
      source = EXCLUDED.source, policy_version = EXCLUDED.policy_version, status = 'pending',
      confirm_token_hash = EXCLUDED.confirm_token_hash, confirm_expires_at = EXCLUDED.confirm_expires_at,
      unsubscribed_at = NULL, unsubscribe_reason = NULL
  WHERE s.status <> 'confirmed'
RETURNING s.id, s.status;
```

Verified on `postgres:18`: a new address returns `pending` version 1, a repeat `pending` version 2 with the new token, a confirmed address returns no row (`INSERT 0 0`), the unsubscribe update returns `unsubscribed` once and no row the second time (idempotent), and subscribing again after that returns `pending` with the email set. No row returned means the address is already confirmed: nothing is sent and the response is the same `202`. Re-subscribing a `pending` address issues a new token (the old link stops working), but the email goes out only if `newsletter_confirm_sent` and `newsletter_sends` allow it. A token that never arrives because a cap blocked it is fine: the address owner can try again after 10 minutes, or the next day.

The order matters: the counters are taken only after PostgreSQL decided that an email would be sent, so a confirmed address does not burn its own quota, and the response does not depend on the counters (no timing signal beyond normal jitter).

### 5.2 Unsubscribe

```python
import base64, hashlib, hmac, uuid

def unsubscribe_signature(secret: bytes, subscriber_id: uuid.UUID) -> str:
    """Signs 'unsub:' + the 16 UUID bytes. No expiry: an unsubscribe link must keep working."""
    mac = hmac.new(secret, b"unsub:" + subscriber_id.bytes, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).rstrip(b"=").decode()

def signature_ok(secret: bytes, subscriber_id: uuid.UUID, sig: str) -> bool:
    return hmac.compare_digest(unsubscribe_signature(secret, subscriber_id), sig)

def list_unsubscribe_headers(base_url: str, subscriber_id: uuid.UUID, sig: str) -> dict[str, str]:
    url = f"{base_url}/api/newsletter/unsubscribe?s=subscriber:{subscriber_id}&sig={sig}"
    return {"List-Unsubscribe": f"<{url}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}
```

The secret is `NEWSLETTER_UNSUBSCRIBE_SECRET` (Kubernetes Secret, locally `.env`). Rotating it breaks old links, so the verifier also accepts `NEWSLETTER_UNSUBSCRIBE_SECRET_PREVIOUS` when set. The headers point at the API (`/api/newsletter/unsubscribe`), because mail providers `POST` there directly; the body link in the email points at the frontend page, which shows the result and offers to resubscribe.

```mermaid
sequenceDiagram
  participant M as Mail provider or browser
  participant A as Flask api
  participant P as PostgreSQL
  M->>A: POST /api/newsletter/unsubscribe?s=subscriber:<id>&sig=<sig>
  A->>A: verify HMAC (compare_digest), else 403
  A->>P: UPDATE ... SET status = 'unsubscribed', email = NULL, confirm_token_hash = NULL, confirm_expires_at = NULL, unsubscribed_at = now(), unsubscribe_reason = 'one_click' WHERE id = :id AND status <> 'unsubscribed'
  A-->>M: 200 unsubscribed (also when already unsubscribed)
```

Consent withdrawal: the `POST /api/consent` handler of 17/07 calls `newsletter.on_marketing_withdrawn(user_id)` when a signed-in user turns `marketing` off, which runs the same update with reason `consent_withdrawn` for rows with that `user_id` or with the hash of the account email. A guest's withdrawal can't be tied to an address; the unsubscribe link in each email covers that case.

### 5.3 Contact form

```mermaid
sequenceDiagram
  participant B as Browser /contact
  participant A as Flask api
  participant V as valkey-state
  participant P as PostgreSQL
  participant E as 25-email job
  B->>A: POST /api/contact {..., website: ""}
  A->>A: rate limit rule /api/contact (per IP or user)
  alt website not empty (honeypot)
    A-->>B: 202 {reference: random contact id} (nothing stored)
  end
  A->>V: INCREX contact_sends:<h>:<date> EX 86400 ENX UBOUND 5
  A->>V: SET contact_dedupe:<hash> contact:<newId> NX EX 600
  alt nil (same message within 10 min)
    A->>V: GET contact_dedupe:<hash>
    A-->>B: 202 {reference: first id}
  end
  A->>P: INSERT contact_messages (id = newId, ip_prefix = truncate_ip(ip))
  A->>E: enqueue contact_ack {reference} (no user text in the email)
  A-->>B: 202 {reference}
```

The acknowledgement email contains the reference, the topic and the shop's support hours, in the sender's locale, and **none of the submitted text** (not even the name): otherwise the form would let anyone send arbitrary text from the shop's domain to any address. The daily cap of 5 per address bounds the rest. Staff replies are sent with `Reply-To: SUPPORT_REPLY_TO`, and the sender's later email replies go to the support mailbox, outside this system in v1.

## 6. Consistency, concurrency and failure modes

| Case | Behaviour |
|------|-----------|
| Two subscribe requests for one address at once | `ON CONFLICT (email_hash)` serialises them; the second token wins. `SET ... NX EX 600` lets only one confirmation email out, carrying whichever token that request wrote; if it was the first (overwritten) token, the link returns `404 invalid_token` and the page offers to resend. Accepted: rare, recoverable, no duplicate email |
| Email job enqueue fails after commit | The row stays `pending`; the user can resubscribe after 10 minutes. The enqueue runs after commit so no email is sent for a rolled-back row |
| Valkey down on subscribe | The counters can't be checked: the API stores the row and **does not send** (fail closed for outbound email), still answers `202`; logged `newsletter.send.skipped{reason="valkey"}` |
| Valkey down on contact | Rate limiting follows feature 12's failure rule; the daily cap and dedupe are skipped (fail open), the message is stored and acknowledged. Losing a customer's message is worse than a duplicate |
| PostgreSQL down | `503 dependency_unavailable` for both forms; nothing is sent |
| Token expired | `410 token_expired`; the page shows the subscribe box prefilled |
| Staff edit races | `PATCH` requires `If-Match`; a stale version gets `409 version_conflict`. Two replies at once are both stored and both sent (no lock: they are separate messages) |
| Account deletion during a pending confirmation | The deletion transaction unsubscribes the row (`account_deleted`, email NULL); a later click on the link gets `404 invalid_token` |

## 7. Security

- **Consent**: subscribe refuses without `marketing` consent; the subscriber row records `policy_version`. The proof of opt-in is the confirm click (`confirmed_at`), not the form post.
- **Tokens**: confirm tokens are 256-bit, stored only as `sha256` (like session tokens, ADR 0015), single use (cleared on confirm), 48 h. Unsubscribe links are HMAC-signed, constant-time compared, and carry no email.
- **CSRF**: the unsubscribe `POST` is exempt (RFC 8058 requires a cross-site `POST` without cookies; the signature authorises it and it can only remove a subscription). Subscribe, confirm and contact require CSRF only when a session cookie is present (conventions section 8); anonymous calls have no session to ride.
- **Enumeration**: subscribe never says whether an address is known; contact never says anything about the address.
- **Honeypot**: an `aria-hidden`, `tabindex="-1"`, off-screen `website` input; a filled one gets a normal-looking `202` with a random reference and stores nothing (`contact_honeypot_total`).
- **Spam in the inbox**: staff can set `spam`; spam messages are purged after 30 days instead of the retention period.
- **Logs** never contain the email, name, phone, subject or body (log events carry `emailHash` prefixes of 8 characters at most and the message ID). `ip_prefix` uses `platform/logprivacy.truncate_ip` (17/11): `/24` or `/48`, never the full address.
- **Staff access**: `support` and `admin` read and reply (the inbox is a support task, unlike the read-only subset 18 gives `support` for traces, errors and health). Every staff action logs `staff.contact.*` with the staff uid.
- **Privacy** (17/08): export adds `newsletter` (`status`, `locale`, `confirmedAt`, `unsubscribedAt`) and `contactMessages` (with replies), matched by `user_id` or by the hash of the account email. Account deletion unsubscribes (`account_deleted`) and deletes the user's contact messages (and their replies by cascade). The `contact-purge` CronJob deletes messages older than `CONTACT_RETENTION_DAYS` (default 365) and `spam` ones older than 30 days. Suppression rows (`unsubscribed`, email NULL) hold only a hash and are kept so a deleted user's address isn't mailed again if re-entered by someone else without confirmation (it still needs a fresh double opt-in).
- Valkey ACL: covered by the `app-api` and `app-worker` roles (00-platform section 7); keys `newsletter_confirm_sent:*`, `newsletter_sends:*`, `contact_sends:*`, `contact_dedupe:*`, `rl:*`, `lock:job:*`.

## 8. Observability

- Metrics: `newsletter_subscribe_total{result="pending|already_confirmed|consent_required|capped"}`, `newsletter_confirm_total{result="ok|invalid|expired"}`, `newsletter_unsubscribe_total{reason}`, `newsletter_subscribers{status}` (gauge from the business collector of 08), `contact_messages_total{topic,result="stored|duplicate|capped"}`, `contact_honeypot_total`, `contact_inbox_open` (gauge: `new` + `open`), `contact_first_reply_seconds` (histogram, created to first reply).
- Log events: `newsletter.subscribed` (`subscriberId`, `source`, `locale`), `newsletter.confirmed`, `newsletter.unsubscribed` (`reason`), `newsletter.send.skipped` (`reason`), `contact.received` (`messageId`, `topic`), `contact.honeypot`, `staff.contact.replied` (`messageId`, `staffUid`), `staff.contact.status` (`messageId`, `from`, `to`).
- Trace spans: `newsletter.subscribe`, `newsletter.confirm`, `newsletter.unsubscribe`, `contact.submit`, `contact.reply`.
- Alert: `contact_inbox_open > 50` for 1 day (warning); `newsletter_subscribe_total{result="capped"}` rate above 1 per second for 10 minutes (someone is pushing addresses).

## 9. Test plan (TDD)

1. Unit `test_unsubscribe_signature_round_trip`, `test_tampered_signature_rejected`, `test_previous_secret_still_verifies`, `test_list_unsubscribe_headers_format` (RFC 8058 values).
2. Unit `test_email_hash_is_lowercased_sha256`, `test_contact_dedupe_hash_ignores_trailing_whitespace`.
3. Integration (PG) `test_newsletter_constraints` and `test_contact_constraints` (the cases verified in section 3).
4. Contract `test_subscribe_without_marketing_consent_is_409`; `test_subscribe_response_is_identical_for_every_state` (new, pending, confirmed, unsubscribed give the same status and body).
5. Integration `test_subscriber_is_pending_until_confirmed`, `test_confirm_clears_token_and_sends_welcome`, `test_expired_token_is_410`, `test_get_confirm_changes_nothing`, `test_resubscribe_after_unsubscribe_needs_new_confirmation`.
6. Integration (Valkey) `test_confirmation_resent_at_most_every_10_minutes` (`SET ... NX EX 600`), `test_at_most_3_confirmations_per_address_per_day` (`INCREX ... UBOUND 3` returns `[3, 0]` on the fourth), `test_valkey_down_stores_but_does_not_send`.
7. Integration `test_one_click_unsubscribe` (form body `List-Unsubscribe=One-Click`, no cookie, no CSRF), `test_unsubscribe_is_idempotent`, `test_unsubscribe_forgets_the_address`, `test_tampered_signature_is_403`, `test_welcome_email_has_list_unsubscribe_headers` (25's fake sender captures the headers).
8. Integration `test_withdrawing_marketing_unsubscribes_signed_in_user`.
9. Contract `test_contact_message_stored_and_acknowledged` (ack email has the reference and no submitted text), `test_contact_order_must_belong_to_sender`, `test_honeypot_stores_nothing`.
10. Integration `test_contact_rate_limited_per_ip` (rule `/api/contact` sliding), `test_contact_daily_cap_per_address` (`[5, 0]` → `429 too_many_messages`), `test_identical_resubmission_returns_same_reference` (`SET ... NX EX 600` nil, then `GET`), `test_contact_ip_is_truncated`.
11. Integration (staff) `test_support_can_read_and_reply`, `test_customer_cannot_read_inbox`, `test_patch_requires_if_match`, `test_reply_marks_answered_and_sends_with_reply_to`.
12. Integration (privacy) `test_export_includes_newsletter_and_contact`, `test_account_deletion_unsubscribes_and_deletes_messages`, `test_contact_purge_after_retention` (and `spam` after 30 days).
13. Frontend `NewsletterBox.test.jsx` (consent checkbox posts `/api/consent` first; the same message for every outcome; `429` shows `Retry-After`), `ContactForm.test.jsx` (honeypot not focusable, server field errors, reference shown), `NewsletterConfirmPage.test.jsx`, `NewsletterUnsubscribePage.test.jsx`, `StaffContactInbox.test.jsx`.

## 10. Issue breakdown

- [`29-newsletter-contact/01`](../../issues/29-newsletter-contact/01-subscribers-and-double-opt-in.md) Subscribers and double opt-in
- [`29-newsletter-contact/02`](../../issues/29-newsletter-contact/02-unsubscribe-and-consent-withdrawal.md) Signed and one-click unsubscribe, consent withdrawal
- [`29-newsletter-contact/03`](../../issues/29-newsletter-contact/03-contact-form.md) Contact form with abuse controls and acknowledgement
- [`29-newsletter-contact/04`](../../issues/29-newsletter-contact/04-staff-contact-inbox.md) Staff contact inbox
- [`29-newsletter-contact/05`](../../issues/29-newsletter-contact/05-privacy-and-retention.md) Export, deletion and retention
- [`29-newsletter-contact/06`](../../issues/29-newsletter-contact/06-frontend-wiring.md) Newsletter boxes, contact page, confirm and unsubscribe pages

## 11. Open questions

- The interface of 25-email is assumed to be "enqueue a template with `to`, `locale`, `params`, extra `headers` and an idempotency key"; this feature follows whatever names 25 settles on.
- Campaign sending (a separate feature) must call `consent.allows` only for signed-in context; for the list itself, `status = 'confirmed'` is the consent.
