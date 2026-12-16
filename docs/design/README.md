# Backend design

Design documents for the Valkey e-commerce backend: a Python 3.14 + Flask service that implements the 14 challenge areas of [HACKATHON.md](../../HACKATHON.md) behind the existing React storefront, plus the rest of a complete shop (milestone M6: staff console, reviews, wishlist and alerts, flash sales, email, returns, invoices, sellers, newsletter and contact).

The ground rules:

- **PostgreSQL 18 is the system of record.** Users, catalog, inventory, orders, payments, coupons, ads and deliveries live there.
- **Built for shoppers anywhere**: amounts are integer minor units with a currency, tax and shipping are data per country, search and embeddings are multilingual, privacy consent is opt-in ([ADR 0016](adr/0016-global-commerce.md)).
- **Assets live in an S3-compatible store**: Amazon S3 in AWS, RustFS 1.0.7 locally.
- **Valkey does everything else**: read models and search (Valkey Search 1.3, JSON 1.1), sessions, carts, counters, leaderboards, rate limits, queues and streams, notifications, geo, caches, Bloom filters. FalkorDB on Valkey holds the recommendation graph.
- Every feature is built test-first against real containers.

## Read in this order

1. [conventions.md](conventions.md): versions, where data lives, the Valkey key registry, verified command forms, security, code and test conventions. **Authoritative.**
2. [schema.sql](schema.sql): the PostgreSQL schema (validated on `postgres:18`), and [reference-data.sql](reference-data.sql): demo currencies, countries, tax and shipping rates, FX rates.
3. The ADRs below.
4. [features/00-platform.md](features/00-platform.md), then the feature you work on.
5. [modules/](modules/README.md): one TDD guide per Valkey bundle capability (Path Hash, JSON, Bloom, Search, vector search, LDAP) and the 2026-12-10 plan review.
6. [critical-path.md](critical-path.md): the dependency graph, the critical path, parallel tracks and dates.
7. [ci-cd.md](ci-cd.md) for build and deploy, [valkey-modules-review.md](valkey-modules-review.md) for the module review.
8. Interactive diagrams: `python3 -m http.server -d docs/design/diagrams 8000`, then open <http://localhost:8000>.

## Architecture

```mermaid
flowchart LR
  B[Browser: React storefront] --> CF[CloudFront + WAF]
  CF -->|static| S3S[(S3 site bucket)]
  CF -->|/api/*| API
  CF -->|/api/stream/*, /api/delivery/*/track| RT
  subgraph node["EC2 Graviton, k3s"]
    API[Flask api]
    RT[Flask realtime SSE]
    W[relay, projector, jobs, CronJobs]
    PG[(PostgreSQL 18)]
    VS[(valkey-state)]
    VC[(valkey-cache)]
    FK[(FalkorDB)]
    OS[(OpenSearch)]
    PR[Prometheus + Grafana]
  end
  S3A[(S3 assets)]
  API --> PG & VS & VC & FK & S3A
  RT --> VS
  W --> PG & VS & FK & OS
  PR --> API
  PG -. outbox .-> W -. projections .-> VS
```

## Architecture decision records

| ADR | Decision |
|-----|----------|
| [0001](adr/0001-python-flask-modular-monolith.md) | Python 3.14 + Flask modular monolith, several process types from one image |
| [0002](adr/0002-postgresql-system-of-record.md) | PostgreSQL 18 is the system of record |
| [0003](adr/0003-s3-compatible-object-store.md) | Assets in S3 (AWS) / RustFS (local) |
| [0004](adr/0004-valkey-instances-and-roles.md) | Two Valkey instances: `valkey-state` and `valkey-cache` |
| [0005](adr/0005-valkey-glide-client.md) | Valkey GLIDE sync client and its rules |
| [0006](adr/0006-outbox-streams-projections.md) | Transactional outbox, Valkey Streams, version-guarded projections |
| [0007](adr/0007-search-read-model.md) | One Valkey Search index over product read models |
| [0008](adr/0008-falkordb-recommendation-graph.md) | FalkorDB as a separate graph service |
| [0009](adr/0009-valkey-large-object-evaluation.md) | `valkey-large-object` evaluated, not adopted |
| [0010](adr/0010-queues-and-background-jobs.md) | Queues on Valkey Streams, delayed jobs, CronJobs |
| [0011](adr/0011-k3s-on-graviton-runtime.md) | k3s on one EC2 Graviton instance behind a CloudFront VPC origin |
| [0012](adr/0012-ci-cd-github-actions-oidc.md) | GitHub Actions, OIDC, GHCR, SSM deploys |
| [0013](adr/0013-ids-money-and-time.md) | UUIDv7, `domain:uuidv7`, integer money (see 0016), UTC |
| [0014](adr/0014-tdd-test-strategy.md) | TDD with real containers |
| [0015](adr/0015-session-tokens.md) | Opaque session tokens hashed in Valkey |
| [0016](adr/0016-global-commerce.md) | Global commerce: currencies, tax, languages, addresses, privacy |
| [0017](adr/0017-transactional-email.md) | Transactional email: SES in AWS, Mailpit locally, jobs queue, hashed tokens, suppression |

## Features

| # | Feature | HACKATHON challenge | Issues |
|---|---------|---------------------|--------|
| 00 | [Platform](features/00-platform.md) | General guidelines | [00-platform](../issues/00-platform/) |
| 01 | [Authentication](features/01-auth.md) | 1 | [01-auth](../issues/01-auth/) |
| 02 | [Catalog](features/02-catalog.md) | 2 | [02-catalog](../issues/02-catalog/) |
| 03 | [Cart and coupons](features/03-cart-coupons.md) | 3 | [03-cart-coupons](../issues/03-cart-coupons/) |
| 04 | [Trending and leaderboards](features/04-trending.md) | 4 | [04-trending](../issues/04-trending/) |
| 05 | [Ads](features/05-ads.md) | 5 | [05-ads](../issues/05-ads/) |
| 06 | [Full-text search](features/06-full-text-search.md) | 6 | [06-full-text-search](../issues/06-full-text-search/) |
| 07 | [Vector search](features/07-vector-search.md) | 7 | [07-vector-search](../issues/07-vector-search/) |
| 08 | [Analytics](features/08-analytics.md) | 8 | [08-analytics](../issues/08-analytics/) |
| 09 | [Observability](features/09-observability.md) | 9 | [09-observability](../issues/09-observability/) |
| 10 | [Checkout and inventory](features/10-checkout.md) | 10 | [10-checkout](../issues/10-checkout/) |
| 11 | [Delivery](features/11-delivery.md) | 11 | [11-delivery](../issues/11-delivery/) |
| 12 | [Rate limiting](features/12-rate-limiting.md) | 12 | [12-rate-limiting](../issues/12-rate-limiting/) |
| 13 | [Recommendations](features/13-recommendations.md) | 13 | [13-recommendations](../issues/13-recommendations/) |
| 14 | [Agentic search](features/14-agentic-search.md) | 14 | [14-agentic-search](../issues/14-agentic-search/) |
| 17 | [Global commerce](features/17-global-commerce.md) | all (cross-cutting) | [17-global-commerce](../issues/17-global-commerce/) |
| 18 | [Directory sign-in (LDAP)](features/18-ldap.md) | | [18-ldap](../issues/18-ldap/) |
| 19 | [Storefront on the API](features/19-storefront-api.md) | | [19-storefront-api](../issues/19-storefront-api/) |
| 20 | [Storefront screens](features/20-storefront-screens.md) | | [20-storefront-screens](../issues/20-storefront-screens/) |
| 21 | [Staff console](features/21-staff-console.md) | | [21-staff-console](../issues/21-staff-console/) |
| 22 | [Reviews and ratings](features/22-reviews.md) | | [22-reviews](../issues/22-reviews/) |
| 23 | [Wishlist and alerts](features/23-wishlist-alerts.md) | | [23-wishlist-alerts](../issues/23-wishlist-alerts/) |
| 24 | [Flash sales](features/24-flash-sales.md) | | [24-flash-sales](../issues/24-flash-sales/) |
| 25 | [Email](features/25-email.md) | | [25-email](../issues/25-email/) |
| 26 | [Returns and refunds](features/26-returns.md) | | [26-returns](../issues/26-returns/) |
| 27 | [Invoices and credit notes](features/27-invoices.md) | | [27-invoices](../issues/27-invoices/) |
| 28 | [Sellers](features/28-sellers.md) | | [28-sellers](../issues/28-sellers/) |
| 29 | [Newsletter and contact](features/29-newsletter-contact.md) | | [29-newsletter-contact](../issues/29-newsletter-contact/) |
| 15 | [CI/CD](ci-cd.md) | | [15-ci-cd](../issues/15-ci-cd/) |
| 16 | Backlog (deferred HACKATHON items) | 6, 5, 7, 14 | [16-backlog](../issues/16-backlog/) |

## Milestones

Generated from the `milestone` field of the 181 issue drafts; dates are in [critical-path.md](critical-path.md) (no issue depends on one in a later milestone, and there are no dependency cycles):

| Milestone | Issues |
|-----------|--------|
| M1 Platform and auth | 00-platform (9), 01-auth (6), 09-observability (1), 12-rate-limiting (4), 15-ci-cd (1), 17-global-commerce (5), 18-ldap (3) |
| M2 Catalog and cart | 00-platform (1), 02-catalog (5), 03-cart-coupons (6), 04-trending (1), 06-full-text-search (3), 17-global-commerce (2), 19-storefront-api (1) |
| M3 Search and discovery | 05-ads (4), 06-full-text-search (4), 07-vector-search (4), 13-recommendations (1), 17-global-commerce (3), 19-storefront-api (2) |
| M4 Checkout and delivery | 00-platform (1), 04-trending (2), 10-checkout (5), 11-delivery (6), 17-global-commerce (1), 19-storefront-api (3) |
| M5 Insights and AI | 04-trending (2), 05-ads (1), 08-analytics (5), 09-observability (4), 13-recommendations (5), 14-agentic-search (6), 15-ci-cd (4), 16-backlog (1), 17-global-commerce (1), 18-ldap (2) |
| M6 Complete shop | 20-storefront-screens (6), 21-staff-console (9), 22-reviews (6), 23-wishlist-alerts (6), 24-flash-sales (7), 25-email (6), 26-returns (7), 27-invoices (7), 28-sellers (6), 29-newsletter-contact (6) |

## Validation

`scripts/docs/check-design.sh` renders every mermaid block with Mermaid CLI 12.2.0, applies `schema.sql` to a throwaway `postgres:18` container, parses the Python snippets, and checks that `diagrams/diagrams.json` has an entry for every ADR. CI runs it in the `docs` job.
