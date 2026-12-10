---
title: "[CI/CD] Kubernetes manifests: datastores, backend workloads, network policies, kustomize overlay"
labels: [infra, feature:ci-cd, k8s]
milestone: "M5 Insights and AI"
depends_on: ["00-platform/09-local-dev-stack"]
estimate: 3
start: 2027-06-22
due: 2027-06-24
---
## Context

[ci-cd.md](../../design/ci-cd.md) section 4. Namespaces `shop`, `data`, `observability`. CloudNativePG 1.30.2 cluster with the Barman Cloud plugin 0.16.0 (requires cert-manager v1.21.3), Valkey StatefulSets with the configs from `ops/valkey/`, FalkorDB StatefulSet.

## Tests to write first (red)

- [ ] `scripts/ci/check-manifests.sh` (gum) renders `kustomize build deploy/k8s/overlays/production` and fails when:
  - [ ] a Service is `NodePort` or `LoadBalancer`, or a container sets `hostPort`;
  - [ ] a container lacks resource limits, `runAsNonRoot`, or `allowPrivilegeEscalation: false`;
  - [ ] an image is referenced by tag instead of digest.
- [ ] A kind/k3d job in CI applies the overlay and waits for `valkey-state`, `valkey-cache` and the PostgreSQL cluster to be ready; a pod in namespace `default` can't connect to `valkey-state:6379` (network policy).

## Implementation (green)

- [ ] `deploy/k8s/base/**` and `overlays/production`.
- [ ] Network policies: default deny ingress in `data` and `observability`; allow from `shop` on service ports; `api-metrics` port 9100 only from Prometheus.
- [ ] Traefik `IngressRoute`: `/api/stream/` and `^/api/delivery/[^/]+/track$` to `realtime`, `/api/` to `api` (test: a request to `/api/delivery/x/track` reaches a realtime pod).
- [ ] Service accounts `shop-api`, `shop-jobs` with projected tokens (audience `sts.amazonaws.com`) and `AWS_ROLE_ARN`/`AWS_WEB_IDENTITY_TOKEN_FILE`; test that a pod gets `valkey-shop-app` credentials and that `curl http://169.254.169.254/latest/api/token` from a pod times out (hop limit 1).
- [ ] CloudNativePG backup credentials through `valkey-shop-backups` web identity; verify a base backup and WAL archive reach `s3://<backups>/cnpg/` (if the Barman Cloud plugin can't use web identity, record it in the issue and fall back to a scoped secret).
- [ ] CNPG `Cluster` (1 instance), `ObjectStore` for backups and WAL archiving to `s3://<backups>/cnpg/`, scheduled daily backup.

## Acceptance criteria

- [ ] `kubectl get svc -A` on the node shows no externally reachable datastore.

## Out of scope

The deploy workflow (15-ci-cd/05).
