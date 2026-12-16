# ADR 0017: Transactional email through an `EmailProvider`, Amazon SES in AWS, Mailpit locally

- Status: proposed
- Date: 2026-12-16

## Context

v1 has no email provider, so feature 01 leaves out email verification and password reset, and shoppers learn about their orders only from in-app notifications (00-platform). A complete shop needs:

- verification and password-reset links that only the owner of the address can use;
- order emails (confirmed, shipped, delivered, cancelled, refunded) and return emails (feature 26);
- no lost email when a worker dies, and no duplicate flood when a job is retried;
- an end to sending to addresses that bounce or complain, because a provider suspends senders whose bounce rate is high;
- the rule from conventions section 5 and ADR 0016: no email address in a Valkey key, value or log line.

Checkout already solved the same shape of problem for payments: `PaymentProvider` (17/05) hides the service, a mock runs locally, and webhooks are verified before they change anything.

## Decision

1. **`EmailProvider` protocol** (`backend/src/shop/clients/email.py`), the only code that knows the service:

```python
class EmailProvider(Protocol):
    name: str
    def send(self, msg: OutgoingEmail) -> SendResult: ...                         # SendResult(provider_message_id)
    def parse_feedback(self, headers, raw_body: bytes, now: int) -> list[Feedback]: ...  # raises InvalidSignature
```

   - `SesProvider` (AWS): boto3 `sesv2.send_email` with `FromEmailAddress`, `Destination.ToAddresses`, `Content.Simple` (subject, text and HTML body), `ConfigurationSetName` and `EmailTags` `template=<template>`, and `Content.Simple.Headers` for the allow-listed extra headers (confirm the field with botocore in 25/01). Bounces and complaints reach the shop through the configuration set's event destination, an SNS topic with an HTTPS subscription to `POST /api/email/feedback/ses` (feature 25, issue 05).
   - `SmtpProvider` (local and CI): plain SMTP to Mailpit (`mailpit:1025`, web UI on `127.0.0.1:8025`). Mailpit catches every message, so nothing leaves the laptop.
   - `MemoryProvider` (unit and contract tests): keeps messages in a list and can raise on demand.

   `EMAIL_PROVIDER` (`ses`, `smtp`, `memory`) picks one at start-up.

2. **Every email is a row first**, written by one enqueue API in the caller's transaction:

   ```
   enqueue(conn, template=, category=, locale=, user_id= | to=, params=, headers=, idempotency_key=, token_purpose=)
   ```

   - `shop.email_messages` (PostgreSQL) records the template, category (`security`, `order`, `marketing`), locale, params, allow-listed extra headers (`List-Unsubscribe`, `List-Unsubscribe-Post` for RFC 8058 one-click, used by the newsletter of feature 29) and a unique `idempotency_key`, so an event delivered twice produces one email.
   - For an account, the row holds only a hash of the address, and the worker reads the address from `users` when it sends.
   - For a recipient without an account (`to=`), the address is kept in `email_messages.to_address`, in PostgreSQL only.

3. **Sending goes through the job queue of ADR 0010**: `XADD jobs:email MAXLEN ~ 100000 * emailId <uuid>`. The stream entry carries only the row ID. Up to 5 attempts with exponential backoff through `jobs:delayed`, then `jobs:email:dead`. The `email-sweep` CronJob re-enqueues rows still `queued` after 5 minutes. That covers a crash between the `INSERT` and the `XADD`.

4. **Link tokens are minted by the worker at send time**, not by the request. `secrets.token_urlsafe(32)` (256 bits) lives only in worker memory and in the email body. Valkey stores `email_token:<sha256(token)>` with a TTL (24 h for verification, 30 min for password reset), and a per-user pointer makes a newer token cancel the older one. Redeeming is `GETDEL`, so a token works once even when two requests race. The link carries the token in the URL fragment (`/account/reset#token=...`), so it never appears in CloudFront logs, the `Referer` header or server access logs. This is the session-token pattern of ADR 0015. A token is a random secret looked up in Valkey, so it needs no HMAC signature or signing key.

5. **Templates per locale**: Jinja2 (already a Flask dependency) files `features/email/templates/<template>/<locale>.{subject,txt,html}`. The HTML templates are autoescaped. `en` and `es` ship at launch (`ENABLED_LOCALES`). The locale is `users.locale` matched against `ENABLED_LOCALES` (17/03 `match_locale`), else `DEFAULT_LOCALE`. Money is formatted with the money helpers of 17/02, and times use `users.timezone`.

6. **Suppression**: a permanent bounce or a complaint inserts `shop.email_suppressions (address_hash, reason)`. Before each send the worker checks that table:
   - a suppressed address gets no `order` or `marketing` email;
   - a complaint still allows a password reset the user asked for, but a hard bounce does not;
   - the row status becomes `suppressed` and the metric counts it.

7. **Privacy**:
   - Valkey and logs see `emailId`, `userId`, `template` and the provider message ID, never the address, the token or the body.
   - Feedback payloads are hashed (`sha256(lower(address))`) as soon as they are parsed.
   - Account deletion (17/08) deletes the user's `email_messages` rows. Suppression rows are kept, because they hold only a hash and stop mail to a dead address.

## Alternatives considered

| Option | Why not |
|--------|---------|
| Send inline in the request | A slow provider makes registration and checkout slow, and a provider outage fails the request. |
| Put the address and the rendered body in the job | Personal data and live tokens would sit in a Valkey stream that `XRANGE`, RDB files and `MONITOR` expose. |
| Mint tokens in the request and pass them to the job | The raw token would sit in the stream until the job runs. |
| Signed (HMAC) stateless tokens | They can't be single-use or revoked without a server-side record, which brings back the Valkey lookup, and they add a key to rotate. |
| Amazon SNS email, a third-party API (SendGrid, Postmark) | SES is in the same AWS account as the rest of the stack (ADR 0011), uses the node's IAM role and needs no new secret. Another service can be added later as one more `EmailProvider`. |
| SMTP to SES | It needs SMTP credentials as a secret. The SES API works with the instance role. |
| Celery or a mail library with its own queue | Same reason as ADR 0010: a second Valkey client next to GLIDE. |

## Consequences

- An email can be sent twice if a worker dies after SES accepts the message and before the row becomes `sent`. This is rare and harmless for these kinds, and the alternative (losing it) is worse.
- In SES sandbox mode only verified recipients receive mail. The demo account must request production access, or verify the demo inboxes.
- New PostgreSQL tables `email_messages` and `email_suppressions`, a `users.email_verified_at` column, new Valkey keys `email_token:*`, `email_token_user:*`, `pwreset_req:*`, `email_resend:*` and `sns_msg:*`, and a `jobs:email` queue.
- Details and tests: [25-email](../features/25-email.md).

```mermaid
flowchart LR
  API[api: register, forgot password] -->|INSERT email_messages + XADD| Q[jobs:email]
  OUT[events:order, events:return] -->|email consumer group| ROW[(email_messages)]
  ROW -->|XADD emailId| Q
  SWEEP[email-sweep CronJob] -->|re-enqueue queued rows| Q
  Q -->|XREADGROUP workers| W[email worker]
  W -->|mint token, SET email_token:hash EX| V[(valkey-state)]
  W -->|check suppression, read address| PG[(PostgreSQL)]
  W -->|EmailProvider.send| SES[Amazon SES / Mailpit]
  W -->|error, attempt < 5| D[jobs:delayed]
  W -->|attempt = 5| DLQ[jobs:email:dead]
  SES -->|bounce, complaint via SNS| FB[POST /api/email/feedback/ses]
  FB -->|verify SNS signature, hash address| SUP[(email_suppressions)]
```
