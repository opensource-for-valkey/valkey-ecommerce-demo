---
title: "[CI/CD] images.yml: native arm64 + amd64 build, GHCR push by digest, SBOM, provenance, cosign"
labels: [ci, feature:ci-cd]
milestone: "M5 Insights and AI"
depends_on: ["15-ci-cd/01-ci-workflow"]
estimate: 2
start: 2027-06-28
due: 2027-06-29
---
## Context

ADR 0012. `ghcr.io/<owner>/valkey-shop-backend`, public package, built on native runners (no QEMU).

## Tests to write first (red)

- [ ] `docker buildx imagetools inspect ghcr.io/<owner>/valkey-shop-backend:sha-<commit>` lists `linux/arm64` and `linux/amd64` (checked by a workflow step that fails otherwise).
- [ ] `cosign verify --certificate-identity-regexp 'https://github.com/<owner>/valkey-ecommerce-demo/.github/workflows/images.yml@.*' --certificate-oidc-issuer https://token.actions.githubusercontent.com <image>@<digest>` succeeds in the workflow.
- [ ] `gh attestation verify oci://<image>@<digest> --repo <owner>/valkey-ecommerce-demo` succeeds.

## Implementation (green)

- [ ] Matrix build per platform, push by digest, merge job creates the manifest list and tags `sha-<commit>` and `main`.
- [ ] `permissions: contents: read, packages: write, id-token: write, attestations: write` on the build jobs only.

## Acceptance criteria

- [ ] The image runs as a non-root user and its Trivy scan has no fixable HIGH or CRITICAL finding.

## Out of scope

Deploying the image (15-ci-cd/05).
