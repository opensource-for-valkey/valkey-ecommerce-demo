---
title: "[CI/CD] ci.yml: lint, unit, integration, migrations, frontend, docs, CDK synth, image scan"
labels: [ci, feature:ci-cd, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton"]
estimate: 2
start: 2027-02-01
due: 2027-02-02
---
## Context

[ci-cd.md](../../design/ci-cd.md) sections 1 and 2. Runs on every pull request and on `main`, on `ubuntu-24.04-arm`. Every action pinned by commit SHA (table in ci-cd.md).

## Tests to write first (red)

- [ ] A pull request that adds a failing unit test turns `backend-unit` red (demonstrated on a throwaway branch, linked in the PR).
- [ ] A pull request with a broken mermaid block turns `docs` red.
- [ ] `scripts/ci/check-pinned-actions.sh` (gum) fails when any `uses:` line is not a 40-character SHA; a test runs it on a fixture workflow.

## Implementation (green)

- [ ] `.github/workflows/ci.yml` with jobs `backend-lint`, `backend-unit`, `backend-integration`, `migrations`, `frontend`, `docs`, `cdk`, `image` and `permissions: contents: read`.
- [ ] `scripts/docs/check-design.sh` (gum): mermaid render, `schema.sql` on `postgres:18`, Python snippet parse, `diagrams.json` covers every ADR.
- [ ] `.github/dependabot.yml` for `github-actions`, `pip`, `npm`, `docker`.
- [ ] Concurrency group per branch with `cancel-in-progress: true`.

## Acceptance criteria

- [ ] A clean PR passes in under 12 minutes.
- [ ] No job has write permissions.

## Out of scope

Image publishing and deploys (15-ci-cd/02, 05).
