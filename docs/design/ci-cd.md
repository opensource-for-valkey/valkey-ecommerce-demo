# CI/CD and AWS deployment plan

Decisions: [ADR 0011](adr/0011-k3s-on-graviton-runtime.md) (runtime) and [ADR 0012](adr/0012-ci-cd-github-actions-oidc.md) (pipeline). Versions were checked on 2026-11-30.

## 1. Pipeline at a glance

```mermaid
flowchart LR
  PR[pull request] --> CI
  subgraph CI[ci.yml]
    L[lint + types] --> UT[unit]
    UT --> IT[integration: testcontainers]
    FE[frontend jest + build]
    DOC[docs: mermaid, schema.sql]
    CDK[cdk synth + cdk-nag]
    IMG[image build + Trivy]
  end
  CI -->|merge to main| MAIN[main]
  MAIN --> BUILD[images.yml: arm64 + amd64, sign, attest, push GHCR]
  BUILD --> DEP[deploy.yml]
  subgraph DEP[deploy.yml: environment production, approval]
    OIDC[OIDC assume valkey-shop-deploy] --> INFRA[cdk deploy stacks]
    INFRA --> ART[upload manifests to S3]
    ART --> RUN[SSM Run Command: migrate, apply, rollout]
    RUN --> SMOKE[smoke tests]
  end
  NIGHTLY[nightly.yml] --> OSIT[OpenSearch forwarder test]
  NIGHTLY --> DEPS[dependency audit]
```

## 2. Workflows

All jobs run with `permissions: contents: read` unless they need more. Runners: `ubuntu-24.04-arm` (native ARM64, free for public repositories; both `rlunar/valkey-ecommerce-demo` and `opensource-for-valkey/valkey-ecommerce-demo` are public) and `ubuntu-24.04` for the AMD64 image.

| Workflow | Trigger | Jobs |
|----------|---------|------|
| `ci.yml` | `pull_request`, `push` to `main` | `backend-lint` (ruff, mypy, import-linter), `backend-unit`, `backend-integration` (testcontainers; Docker is on the runner), `migrations` (`alembic upgrade head` vs `schema.sql`), `frontend` (`CI=true npx react-scripts test --watchAll=false`, `npm run build`), `docs` (render every mermaid block with Mermaid CLI 12.2.0, apply `schema.sql` to `postgres:18`, check `diagrams.json` against the ADR list), `cdk` (`npx cdk synth` with cdk-nag, no deploy), `image` (build arm64 image, Trivy scan, fail on fixable HIGH/CRITICAL) |
| `images.yml` | `push` to `main` | Build `linux/arm64` on `ubuntu-24.04-arm` and `linux/amd64` on `ubuntu-24.04`, push by digest, merge into one manifest tagged `sha-<commit>`; SBOM and provenance attestations; cosign keyless signature. `permissions: packages: write, id-token: write, attestations: write` |
| `deploy.yml` | `workflow_run` of `images.yml` on `main`, or manual | Environment `production` (required reviewer). OIDC role, `cdk deploy`, manifests to S3, SSM Run Command, smoke tests. `permissions: id-token: write, contents: read` |
| `nightly.yml` | `schedule` daily | Log-forwarder test against `opensearchproject/opensearch:3.10.1`, `uv pip audit`/`npm audit` report, rebuild image to pick up base-image fixes |
| `docs-issues.yml` | manual | Runs `scripts/create-issues.sh --apply` with `GITHUB_TOKEN` (`issues: write`) |

### Pinned actions

Every `uses:` line pins a full commit SHA with the tag as a comment. Dependabot (`.github/dependabot.yml`, ecosystems `github-actions`, `pip` (uv), `npm`, `docker`) proposes updates weekly.

| Action | Tag | Commit |
|--------|-----|--------|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | v7.1.0 | `949feb2413d6458794dcd2491c4babbbce0c15c1` |
| `actions/upload-artifact` | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| `astral-sh/setup-uv` | v10.4.0 | `1db35dd8eee11c5894872e0b383ae6c406cf738d` |
| `aws-actions/configure-aws-credentials` | v6.3.2 | `dc15517bef6b1d2dbba9c6871a971c61ecfbc08e` |
| `docker/setup-buildx-action` | v4.4.1 | `f87e5991a6d7451dcb8d9637bfbc97413f497069` |
| `docker/login-action` | v4.8.0 | `8aa5831fb8d48d8f76594c7ddde61ae58019f550` |
| `docker/metadata-action` | v6.2.0 | `dc802804100637a589fabce1cb79ff13a1411302` |
| `docker/build-push-action` | v7.4.0 | `c3c9e263c25d99ce0380d002d59b67737d91b0dc` |
| `aquasecurity/trivy-action` | v0.36.0 | `ed142fd0673e97e23eac54620cfb913e5ce36c25` |
| `sigstore/cosign-installer` | v4.1.4 | `881c63bd87e38389154debd8331404ce7ca8a3ab` |

Example (OIDC step):

```yaml
- uses: aws-actions/configure-aws-credentials@dc15517bef6b1d2dbba9c6871a971c61ecfbc08e # v6.3.2
  with:
    role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/valkey-shop-deploy
    aws-region: us-east-1
```

`AWS_ACCOUNT_ID` is a repository **variable**, not a secret: the account ID is not a credential, and no AWS secret is stored in GitHub.

## 3. AWS resources (CDK)

A new stack, `ValkeyShopBackend`, in `infra/lib/backend-stack.ts`, deployed to us-east-1 with the existing `ValkeyShopStaticSite` stack (the CloudFront WAF and log delivery require us-east-1; the backend region is the CDK context value `backendRegion`, default `us-east-1`).

**Cache keys (when API caching is turned on).** CloudFront caching is off for `/api/*` in v1. If public catalog GETs are cached at the edge later, the cache policy must key on the headers `Accept-Language` and `X-Currency` and on the query parameters `currency` and `locale`; otherwise one shopper's currency is served to another (feature 02).

**Global users.** CloudFront serves the storefront and `/media/*` from edge locations worldwide. API calls cross to one region, so a shopper in Asia-Pacific sees roughly 200 ms of network time per call to us-east-1. v1 accepts that; the mitigations are fewer round trips per page, public catalog responses that vary by currency and locale (cacheable at the edge later), and a second region (ADR 0011, future). Data residency: personal data of EU and UK residents is stored in the backend region; an operator who needs it in the EU sets `backendRegion` to an EU region and records the transfer basis in the privacy policy (ADR 0016 section 8). cdk-nag `AwsSolutionsChecks` stays on; every suppression has a written reason.

| Resource | Configuration |
|----------|---------------|
| VPC | 2 AZs, public subnets (NAT only), private subnets with egress, one NAT gateway, S3 gateway endpoint, flow logs to the log bucket |
| EC2 instance | `m8g.xlarge`, Amazon Linux 2023 ARM64, private subnet, no public IP, IMDSv2 required with **hop limit 1** (pods can't reach the instance role), termination protection, root gp3 30 GiB encrypted, tag `app=valkey-shop` |
| Data volume | gp3 100 GiB encrypted, mounted at `/var/lib/rancher/k3s/storage`, `RemovalPolicy.RETAIN` |
| Snapshots | Data Lifecycle Manager: daily, keep 7 |
| Security group | Inbound port 80 from the CloudFront VPC origin only; no other inbound rule |
| Instance role (host only) | `AmazonSSMManagedInstanceCore`; `s3:GetObject` on `deploy-artifacts/*`; `s3:PutObject` on `oidc/*` (publishes the k3s JWKS); `ssm:GetParametersByPath` on `/valkey-shop/prod/`. Used by `deploy.sh` on the host; no pod can obtain it |
| Pod roles (web identity) | k3s runs with `--kube-apiserver-arg=service-account-issuer=https://<distribution>/oidc` (first issuer, used for signing) and `https://kubernetes.default.svc.cluster.local` (second). `deploy.sh` publishes `/.well-known/openid-configuration` and the JWKS (`kubectl get --raw /openid/v1/jwks`) to the private `oidc` bucket, served by the CloudFront behaviour `/oidc/*` (OAC). An IAM OIDC provider for that issuer trusts audience `sts.amazonaws.com`. Role `valkey-shop-app` (trust `sub = system:serviceaccount:shop:shop-api` or `shop-jobs`): `s3:GetObject`/`PutObject`/`DeleteObject` on `assets/media/*`. Role `valkey-shop-backups` (trust the CloudNativePG cluster's service account): read/write on `backups/cnpg/*`. Pods get a projected token with audience `sts.amazonaws.com` plus `AWS_ROLE_ARN` and `AWS_WEB_IDENTITY_TOKEN_FILE`, which boto3 reads natively |
| Buckets | `assets` (private, versioned), `backups` (private, versioned, Object Lock off, lifecycle 35 days), `deploy-artifacts` (private, lifecycle 30 days). All: Block Public Access, SSE-S3, `enforceSSL` |
| CloudFront | The static-site distribution gains behaviours `/media/*` (S3 origin = assets bucket with OAC, `CACHING_OPTIMIZED`, response headers policy with `X-Content-Type-Options: nosniff`), `/oidc/*` (S3 origin = oidc bucket with OAC) and `/api/*`, `/api/stream/*`, `/api/delivery/*/track` with a `VpcOrigin.withEc2Instance` origin (HTTP 80), `CachePolicy.CACHING_DISABLED`, `OriginRequestPolicy.ALL_VIEWER_AND_CLOUDFRONT_2022` (managed policy `AllViewerAndCloudFrontHeaders-2022-06`, the one AWS documents as forwarding `CloudFront-Viewer-Address`; the Traefik ingress has no host rule, so the forwarded viewer `Host` is fine), origin custom header `X-Origin-Verify`, read timeout 60 s, and the existing WAF web ACL with a rate-based rule for `/api/auth/*` |
| OIDC | `iam.OpenIdConnectProvider` for `token.actions.githubusercontent.com`, role `valkey-shop-deploy` (ADR 0012 trust and permissions) |
| Parameters | SSM Parameter Store `SecureString` under `/valkey-shop/prod/`: `valkey-ops-password`, `valkey-api-password`, `valkey-realtime-password`, `valkey-worker-password`, `valkey-projector-password`, `valkey-metrics-password`, `pg-app-password`, `pg-migrator-password`, `pg-readonly-password`, `origin-verify-secret`, `ads-token-secret`, `mock-webhook-secret`, `smoke-user-password`, `llm-api-key`, `opensearch-admin-password`, `grafana-admin-password`. Created by `scripts/aws/put-secrets.sh` (gum, ADA credentials, reads a local `.env.production` that is gitignored), never by CDK |

The `/api/*` behaviour and the VPC origin live in the static-site stack (the distribution's stack) and receive the instance from the backend stack, so deploy order is backend, then static site.

## 4. Kubernetes layout

```
deploy/k8s/
  base/
    namespaces.yaml               # shop, data, observability
    network-policies.yaml         # default deny ingress in data and observability
    data/  postgres-cluster.yaml  valkey-state.yaml  valkey-cache.yaml  falkordb.yaml
    shop/  api.yaml  realtime.yaml  relay.yaml  projector.yaml  jobs.yaml  cronjobs.yaml  ingress.yaml
    observability/  opensearch.yaml  prometheus.yaml  grafana.yaml
  overlays/production/
    kustomization.yaml            # image digest, replicas, resources
```

- Images are referenced by digest (`image@sha256:...`), set by `kustomize edit set image` in the deploy workflow.
- k3s ships an embedded network policy controller; `data` allows ingress only from pods in `shop` (and `observability` for exporters) on the service ports.
- Every Pod: `runAsNonRoot`, `readOnlyRootFilesystem` (except datastores' data volumes), `allowPrivilegeEscalation: false`, resource requests and limits.
- Ingress (Traefik `IngressRoute`): ``PathPrefix(`/api/stream/`)`` and ``PathRegexp(`^/api/delivery/[^/]+/track$`)`` go to the `realtime` Service; ``PathPrefix(`/api/`)`` goes to `api`. No host rule.
- Probes: `/healthz/live` (liveness), `/healthz/read` (readiness for `api`); workers expose a file-based liveness touch.

### Memory budget on `m8g.xlarge` (16 GiB)

| Component | Limit |
|-----------|-------|
| k3s, OS, Traefik | 1.5 GiB |
| PostgreSQL | 2 GiB (`shared_buffers` 512 MB) |
| `valkey-state` | 2 GiB (`maxmemory 1536mb`) |
| `valkey-cache` | 1 GiB (`maxmemory 768mb`) |
| FalkorDB | 512 MiB |
| api (2 pods) | 2 x 768 MiB (fastembed model loaded once per Gunicorn worker) |
| realtime, relay, projector (2), jobs (2) | 2.5 GiB total |
| Prometheus | 1 GiB |
| OpenSearch | 3 GiB (heap 1.5 GB), only with `m8g.2xlarge` or when Grafana is off |

`valkey-state` sizing rule: read models + index ≈ 3 x the JSON size of the catalog plus 1 KB per active session and cart; check `INFO memory` and `FT.INFO` after seeding and keep `used_memory` under 70% of `maxmemory`.

## 5. Deploy step on the node

`/opt/valkey-shop/deploy.sh <commit>` is installed by the instance user data and run by SSM Run Command:

1. `aws s3 cp s3://<deploy-artifacts>/manifests-<commit>.tar.gz` and verify its SHA-256 against the value passed in the command.
2. Create or update Kubernetes Secrets from `/valkey-shop/prod/*` parameters (`kubectl create secret generic ... --dry-run=client -o yaml | kubectl apply -f -`).
3. First run only: install k3s v1.37.2+k3s1 from the GitHub release binary `k3s-arm64` checked against `sha256sum-arm64.txt`, then cert-manager v1.21.3, CloudNativePG 1.30.2 (`cnpg-1.30.2.yaml`) and the Barman Cloud plugin 0.16.0 (`manifest.yaml`), each from a pinned release URL with checksum.
4. `kubectl apply -k data` and wait for PostgreSQL and Valkey to be ready. Publish the k3s OIDC discovery document and JWKS to the `oidc` bucket if they changed.
5. Run the pre-deploy Job and wait for it; stop on failure: `alembic upgrade head` as `shop_migrator`, then `flask valkey init` (ACL roles), `flask streams init` (every consumer group, ID `0`, `MKSTREAM`) and `flask search init` (new versioned index, waits for backfill), all as the Valkey `ops` user. No other process creates groups or indexes.
6. `kubectl apply -k overlays/production`; `kubectl rollout status` for every Deployment (timeout 5 min).
7. `scripts/smoke.sh` (gum): `/healthz/read`, product list, search, login with the smoke user, add to cart, remove, and `GET /api/delivery/DEL-XXX-00000000/track` with the smoke user's session returns `404 delivery_not_found` (proves `/track` reaches the realtime pods; `api` would return the generic 404).
8. On failure after step 6: `kubectl rollout undo` for the changed Deployments and exit non-zero.

Migrations follow expand/contract: a release may only add columns, tables or indexes that the previous release ignores; removals ship one release later. Old pods keep running during step 5, so a migration must never break the running code.

## 6. Frontend deploys

`deploy.yml` builds the frontend (`npm ci && npm run build`) and runs `npx cdk deploy ValkeyShopStaticSite --require-approval never` through the OIDC role, which assumes the CDK bootstrap roles. `infra/deploy.sh -y` remains for laptop deploys with ADA credentials and the mandatory `ACCOUNT_ID` from `infra/.env`.

## 7. Backups and recovery

| Data | Backup | RPO | Restore |
|------|--------|-----|---------|
| PostgreSQL | CloudNativePG + Barman Cloud plugin: daily base backup and continuous WAL archive to `s3://<backups>/cnpg/` | minutes | New `Cluster` with `bootstrap.recovery` from the object store |
| `valkey-state` | AOF + RDB on the data volume, daily EBS snapshot | 24 h for Valkey-only state (carts, counters); read models rebuild from PostgreSQL | Restore volume, or start empty and run `flask projections rebuild all` |
| `valkey-cache` | none | n/a | starts empty |
| FalkorDB | RDB on the data volume, daily EBS snapshot | 24 h | Restore volume, or rebuild the graph from `order_items` |
| Assets | S3 versioning | 0 | Restore object version |

A restore drill (`docs/runbooks/restore.md`) runs before the hackathon and after any change to the backup setup.

## 8. Issue breakdown

Issue drafts in [`docs/issues/15-ci-cd/`](../issues/15-ci-cd/).
