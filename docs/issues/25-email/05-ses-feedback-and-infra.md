---
title: "[Email] SES in the AWS stack (DKIM identity, configuration set, SNS topic) and the verified bounce/complaint webhook"
labels: [backend, infra, feature:email, tdd, security, aws]
milestone: "M6 Complete shop"
depends_on: ["25-email/01-email-delivery", "15-ci-cd/03-aws-backend-stack", "15-ci-cd/04-k8s-manifests"]
estimate: 4
start: 2027-09-16
due: 2027-09-21
---
## Context

[Feature 25](../../design/features/25-email.md) sections 5 (feedback) and 7, and [ADR 0017](../../design/adr/0017-transactional-email.md).

- In AWS, `SesProvider` sends through the domain identity, using the node's IAM role.
- The configuration set publishes `BOUNCE` and `COMPLAINT` events to an SNS topic, and the topic has an HTTPS subscription to `POST /api/email/feedback/ses` (through CloudFront, like every `/api/*` route).
- The endpoint verifies the SNS signature before it trusts anything.

## Tests to write first (red)

- [ ] Unit SNS verifier (test CA and certificate):
  - `test_feedback_accepts_valid_signature_v2`;
  - `test_feedback_rejects_bad_signature` (`401`);
  - `test_feedback_rejects_signature_v1`;
  - `test_feedback_rejects_foreign_cert_url` (`http://`, another host, a path trick such as `sns.eu-west-1.amazonaws.com.evil.example`);
  - `test_feedback_rejects_unknown_topic` (`403`);
  - `test_feedback_rejects_old_timestamp`;
  - `test_body_over_64kb_is_413`.
- [ ] Integration:
  - `test_feedback_replay_is_ignored` (`sns_msg:<MessageId>`);
  - `test_permanent_bounce_suppresses_order_emails` (row `bounced`, suppression `bounce`, the next order email is `suppressed`);
  - `test_complaint_still_allows_requested_reset`;
  - `test_transient_bounce_only_counts`;
  - `test_subscription_confirmation_fetches_only_sns_host`.
- [ ] Privacy `test_feedback_logs_and_rows_hold_only_address_hashes`.
- [ ] CDK assertions (`infra` tests):
  - `EmailIdentity` with Easy DKIM;
  - `ConfigurationSet` with an SNS event destination for `BOUNCE` and `COMPLAINT` only;
  - a topic policy that allows `ses.amazonaws.com` with `aws:SourceAccount`;
  - the node role allows `ses:SendEmail` only on the identity and configuration set ARNs, with `ses:FromAddress`;
  - no SMTP credentials.
- [ ] Local `flask email simulate-feedback <emailId> bounce` runs the same handler after the signature step.

## Implementation (green)

- [ ] `features/email/feedback.py`: `SesProvider.parse_feedback`, a certificate cache (24 h, in process), suppression upsert, message status update; endpoint `POST /api/email/feedback/ses` (raw body, no session, no CSRF).
- [ ] `rate_limit_rules` row `('/api/email/feedback/', 600, 600, 60, 'fixed')`.
- [ ] `infra/` (15-ci-cd/03 stack): SES identity, DKIM CNAMEs output (or Route 53 records when the zone is in the account), configuration set, SNS topic and HTTPS subscription, IAM grant, and SSM parameters `EMAIL_FROM`, `SES_REGION`, `SES_CONFIGURATION_SET`, `SES_FEEDBACK_TOPIC_ARN`. k8s ConfigMap entries (15-ci-cd/04).
- [ ] `REDACT_FIELDS` += `subscribeurl`, `signature` (09-observability).
- [ ] Runbook in `infra/README.md`: request SES production access; until then verify demo inboxes.

## Acceptance criteria

- [ ] In the deployed stack, a message to `bounce@simulator.amazonses.com` (SES mailbox simulator) makes the address suppressed within a minute; `complaint@simulator.amazonses.com` gives a `complaint` suppression.

## Out of scope

A second provider, dedicated IPs, the SES virtual deliverability manager.
