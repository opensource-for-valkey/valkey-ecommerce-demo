---
title: "[CI/CD] CDK ValkeyShopBackend stack: VPC, Graviton instance, buckets, CloudFront VPC origin, OIDC role"
labels: [infra, feature:ci-cd, aws]
milestone: "M5 Insights and AI"
depends_on: []
estimate: 4
start: 2027-06-16
due: 2027-06-21
---
## Context

ADR 0011 and [ci-cd.md](../../design/ci-cd.md) section 3. `infra/lib/backend-stack.ts`, us-east-1, cdk-nag on. The `/api/*` behaviours are added to the existing distribution in `static-site-stack.ts`.

## Tests to write first (red)

- [ ] `infra/test/backend-stack.test.ts` (Jest + `aws-cdk-lib/assertions`):
  - [ ] the instance has no public IP, requires IMDSv2 with hop limit 1, is `m8g.xlarge` with an ARM64 AMI;
  - [ ] the instance role has no S3 access to `assets` or `backups`; roles `valkey-shop-app` (`assets/media/*` only) and `valkey-shop-backups` (`backups/cnpg/*` only) trust only the k3s OIDC provider with `aud = sts.amazonaws.com` and their service-account `sub`;
  - [ ] the distribution has behaviours `/media/*` (assets bucket, OAC, `nosniff`), `/oidc/*` (oidc bucket, OAC), `/api/*`, `/api/stream/*` and `/api/delivery/*/track`;
  - [ ] its security group has exactly one ingress rule, port 80, from the CloudFront VPC origin;
  - [ ] all buckets block public access, enforce SSL and are encrypted;
  - [ ] the deploy role trust policy requires `token.actions.githubusercontent.com:aud = sts.amazonaws.com` and `sub = repo:<owner>/valkey-ecommerce-demo:environment:production`;
  - [ ] the deploy role can `ssm:SendCommand` only with the `AWS-RunShellScript` document and only on instances tagged `app=valkey-shop`;
  - [ ] the `/api/*`, `/api/stream/*` and `/api/delivery/*/track` behaviours use `CACHING_DISABLED` and `ALL_VIEWER_AND_CLOUDFRONT_2022`.
- [ ] `npx cdk synth` produces no unsuppressed cdk-nag error.

## Implementation (green)

- [ ] `backend-stack.ts` with the resources of ci-cd.md section 3; DLM snapshot policy; data volume `RETAIN`.
- [ ] Static-site stack: VPC origin, behaviours, origin custom header `X-Origin-Verify` read from a CDK context value supplied by `deploy.sh` (never committed).
- [ ] `infra/deploy.sh` deploys both stacks in order (backend first), keeps `-y` and the mandatory `ACCOUNT_ID`.
- [ ] `scripts/aws/put-secrets.sh` (gum): reads `.env.production` (gitignored) and writes the SSM `SecureString` parameters; `.env.production.example` with placeholders.

## Acceptance criteria

- [ ] `./deploy.sh -y` creates the backend stack in a fresh account with ADA credentials.
- [ ] No secret value appears in the synthesized template except the origin-verify header, which is documented as visible to CloudFront administrators and rotated by redeploying.

## Out of scope

Kubernetes workloads (15-ci-cd/04); multi-node HA (ADR 0011).
