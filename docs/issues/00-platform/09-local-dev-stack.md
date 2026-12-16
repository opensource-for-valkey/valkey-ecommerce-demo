---
title: "[Platform] Local development stack: compose file, .env.example, S3 client on RustFS"
labels: [backend, feature:platform, devex, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton"]
estimate: 2
start: 2027-01-20
due: 2027-01-21
---
## Context

`compose.yaml` at the repo root starts `valkey-state` and `valkey-cache` (`valkey/valkey-bundle:9.2-alpine` with the two config files), `postgres:18`, `rustfs/rustfs:1.0.7`, `falkordb/falkordb:6.2.1-valkey`, and, under the `observability` profile, OpenSearch 3.10.1, Prometheus 3.16.0 and Grafana 13.3.2. Every port is published on `127.0.0.1` only.

## Tests to write first (red)

- [ ] `tests/integration/test_s3_client.py` against RustFS: `put_object`/`get_object` on the assets bucket; a presigned `PUT` URL accepts the declared `Content-Type` and rejects another.
- [ ] `scripts/check-compose.sh` (gum) fails if any `ports:` entry in `compose.yaml` lacks the `127.0.0.1:` prefix; a test runs it.

## Implementation (green)

- [ ] `compose.yaml`, `.env.example` with placeholders for every setting in conventions section 9 (including `VALKEY_<USER>_PASSWORD` for `OPS`, `API`, `REALTIME`, `WORKER`, `PROJECTOR`, `METRICS`, `ORIGIN_VERIFY_SECRET`, `ADS_TOKEN_SECRET`, `MOCK_WEBHOOK_SECRET`, `LLM_API_KEY`) and for the global settings (`CATALOG_CURRENCY=INR`, `DEFAULT_CURRENCY=USD`, `REPORTING_CURRENCY=EUR`, `DEFAULT_LOCALE=en`, `ENABLED_LOCALES=en,es`, `SEARCH_LANGUAGES=en,es`, `EMBED_MODEL=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, `FX_PROVIDER=ecb`, `CONSENT_POLICY_VERSION=2026-12-01`), `.env` in `.gitignore`.
- [ ] CRA dev-server proxy (`frontend/src/setupProxy.js`) for `/api` to the backend and `/media` to the RustFS assets bucket.
- [ ] `clients/s3.py`: boto3 with `endpoint_url` when `S3_ENDPOINT_URL` is set, path-style addressing for RustFS.
- [ ] `scripts/dev-up.sh` (gum spinner): `docker compose up -d`, wait for health, `alembic upgrade head`, `flask seed reference`, `flask seed catalog`, `flask fx sync` (one run of the `fx-sync` job), `flask projections rebuild all`.

## Acceptance criteria

- [ ] A fresh clone reaches a seeded backend with `cp .env.example .env && scripts/dev-up.sh`.

## Out of scope

Kubernetes manifests (15-ci-cd/04).
