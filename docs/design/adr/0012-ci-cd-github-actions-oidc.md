# ADR 0012: GitHub Actions with OIDC to AWS, images on GHCR, deploys through SSM Run Command

- Status: accepted
- Date: 2026-11-30

## Context

The repository is on GitHub. Deploys today run from a laptop (`infra/deploy.sh -y`, ADA credentials). The backend adds container images and Kubernetes manifests. No long-lived AWS keys may be stored in GitHub.

## Decision

- **GitHub Actions**, every third-party action pinned to a full commit SHA (versions and SHAs in [ci-cd.md](../ci-cd.md)), Dependabot for action and package updates.
- **OIDC**: an IAM OpenID Connect provider for `token.actions.githubusercontent.com` and one role, `valkey-shop-deploy`, whose trust policy requires `aud = sts.amazonaws.com` and `sub = repo:<owner>/valkey-ecommerce-demo:environment:production`. The role can only: assume the CDK bootstrap roles (`cdk-hnb659fds-*`), put objects in the deploy-artifacts bucket, and `ssm:SendCommand` the `AWS-RunShellScript` document on instances tagged `app=valkey-shop`.
- **Images** on GHCR (`ghcr.io/<owner>/valkey-shop-backend`), built natively on `ubuntu-24.04-arm` runners for `linux/arm64` (and `ubuntu-24.04` for `linux/amd64`, merged into one manifest), with SBOM and provenance attestations and a keyless cosign signature. The package is public, so k3s pulls without a token.
- **Deploy**: the workflow uploads the rendered `kustomize` bundle to S3, then SSM Run Command on the instance downloads it, runs the Alembic migration Job, `kubectl apply -k`, waits for rollouts and runs the smoke test. Production deploys need an approval on the GitHub `production` environment.
- **Frontend**: the same workflow runs `cdk deploy ValkeyShopStaticSite` through the OIDC role, replacing laptop deploys (the `deploy.sh` script stays for manual use).

## Alternatives considered

| Option | Why not |
|--------|---------|
| Static AWS access keys in GitHub secrets | Long-lived credentials; ruled out. |
| Amazon ECR | AWS-only registry; GHCR keeps images portable and free for public packages. |
| Argo CD / Flux on the cluster | Good GitOps tools, but another controller on a single small node. SSM keeps the deploy path inside AWS IAM with no inbound access. Revisit with multi-node. |
| SSH from Actions | Needs a public IP, open port 22 and a stored key. |

## Consequences

- A compromised workflow on another branch can't deploy: the role trusts only the `production` environment, which only `main` may use.
- The deploy is a pull from S3 by the instance; the runner never reaches the cluster network.

```mermaid
sequenceDiagram
  participant GH as GitHub Actions (main)
  participant STS as AWS STS
  participant REG as ghcr.io
  participant S3 as deploy-artifacts bucket
  participant SSM as SSM Run Command
  participant K as k3s node
  GH->>GH: tests, build arm64 + amd64, sign, attest
  GH->>REG: push image@sha256
  GH->>STS: AssumeRoleWithWebIdentity (OIDC, environment production)
  GH->>S3: put manifests-<sha>.tar.gz
  GH->>SSM: SendCommand (tag app=valkey-shop)
  SSM->>K: deploy.sh <sha>
  K->>S3: get manifests-<sha>.tar.gz
  K->>REG: pull image@sha256
  K->>K: migration Job, kubectl apply -k, rollout status, smoke
  K-->>SSM: exit code
  SSM-->>GH: command status
```
