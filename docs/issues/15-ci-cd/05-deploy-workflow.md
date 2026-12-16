---
title: "[CI/CD] deploy.yml: OIDC, cdk deploy, manifests to S3, SSM Run Command deploy, smoke tests, rollback"
labels: [ci, feature:ci-cd, aws]
milestone: "M5 Insights and AI"
depends_on: ["15-ci-cd/02-image-build", "15-ci-cd/03-aws-backend-stack", "15-ci-cd/04-k8s-manifests"]
estimate: 2
start: 2027-06-30
due: 2027-07-01
---
## Context

ADR 0012 and [ci-cd.md](../../design/ci-cd.md) sections 5 and 6. GitHub environment `production` with a required reviewer.

## Tests to write first (red)

- [ ] `scripts/smoke.sh` (gum) against the local compose stack: health, product list, search, login, add to cart, remove; non-zero exit on any failure (test with the API stopped).
- [ ] `deploy/node/deploy.sh` bats tests (or a shellspec suite): refuses a bundle whose SHA-256 doesn't match; stops before `kubectl apply` when the migration Job fails; runs `kubectl rollout undo` when a rollout times out.
- [ ] The workflow fails when run from a branch other than `main` (environment protection), shown on a throwaway branch.

## Implementation (green)

- [ ] `.github/workflows/deploy.yml`: `configure-aws-credentials` (pinned), `cdk deploy`, `kustomize edit set image ...@<digest>`, upload bundle, `aws ssm send-command`, poll `get-command-invocation`, print the node log.
- [ ] Pre-deploy Job: `alembic upgrade head`, `flask valkey init`, `flask streams init`, `flask search init`, in that order, before any Deployment changes.
- [ ] `deploy/node/deploy.sh` installed by user data; publishes the k3s OIDC discovery document and JWKS to the `oidc` bucket; first-run installs k3s (`k3s-arm64` + `sha256sum-arm64.txt`), cert-manager, CloudNativePG, Barman Cloud plugin from pinned URLs with checksums.
- [ ] `docs/runbooks/deploy.md`, `docs/runbooks/rollback.md`, `docs/runbooks/restore.md`.

## Acceptance criteria

- [ ] A merge to `main` reaches production after one approval, with no AWS credential stored in GitHub.
- [ ] A restore drill from the backups bucket succeeds and is recorded in `docs/runbooks/restore.md`.

## Out of scope

Multi-environment (staging) deploys; v1 has production only.
