---
title: "[LDAP] OpenLDAP on k3s: two-replica StatefulSet with replication, NetworkPolicy, Secrets, nightly slapcat backup to S3"
labels: [backend, feature:ldap, ldap, infra, security, tdd]
milestone: "M5 Insights and AI"
depends_on: ["18-ldap/01-openldap-service", "18-ldap/02-valkey-ldap-module-and-acl-sync", "15-ci-cd/04-k8s-manifests"]
estimate: 2
start: 2027-07-06
due: 2027-07-07
---
## Context

[Feature 18](../../design/features/18-ldap.md) sections 6 and 7. Two OpenLDAP pods (`openldap-0`, `openldap-1`) with `syncrepl` mirror mode, so the Valkey module can fail over (space-separated `ldap.servers`). Only `valkey-state`, `valkey-cache`, `api` and the sync job may reach port 636.

## Tests to write first (red)

- [ ] `kubeconform` and `kustomize build` pass for the new manifests.
- [ ] Policy test (conftest): the Service is `ClusterIP`; no `hostPort`, `NodePort` or `LoadBalancer`; the pod runs as non-root with a read-only root file system.
- [ ] Integration (k3d in CI): a pod outside the allowed set can't open port 636; `valkey-state` can.
- [ ] Integration (k3d): a user added on `openldap-0` can sign in through `openldap-1` within 10 s (replication).
- [ ] Integration: the backup CronJob writes `ldap/<date>.ldif.gz` to the backups bucket and a restore into an empty pod returns the same entry count.

## Implementation (green)

- [ ] `k8s/base/openldap/`: StatefulSet (2 replicas, PVC 1 GiB), headless Service, NetworkPolicy, PodDisruptionBudget.
- [ ] Secrets `openldap-admin`, `valkey-ldap` (search bind password, CA), `openldap-tls` (server certificate from cert-manager with the internal CA).
- [ ] CronJob `ldap-backup` (`slapcat` → gzip → S3 `backups` bucket, 30-day lifecycle).

## Acceptance criteria

- [ ] Losing one OpenLDAP pod does not stop operator or staff sign-in.

## Out of scope

Directory changes through a UI.
