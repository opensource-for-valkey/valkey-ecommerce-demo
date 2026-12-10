---
title: "[Platform] PostgreSQL 18 schema with Alembic, roles and touch_row trigger"
labels: [backend, feature:platform, database, tdd]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/01-backend-skeleton"]
estimate: 4
start: 2026-12-17
due: 2026-12-22
---
## Context

Implements [`schema.sql`](../../design/schema.sql) as Alembic revisions (ADR 0002, conventions section 10). SQLAlchemy 2.1.9, psycopg 3.3.9, Alembic 1.20.1.

## Tests to write first (red)

- [ ] `tests/integration/test_migrations.py`: `alembic upgrade head` on an empty `postgres:18` container succeeds; `pg_dump --schema-only --schema=shop` matches `docs/design/schema.sql` applied to a second empty database (normalised diff is empty).
- [ ] `alembic downgrade base` then `upgrade head` works in the test container.
- [ ] `touch_row`: updating a `vendors` row bumps `version` from 1 to 2 and moves `updated_at`.
- [ ] Defaults: an inserted row's `id` has `uuid_extract_version(id) = 7`.
- [ ] Global constraints: `users.phone` rejects a number without `+` (E.164); an unknown `country` or `currency` is rejected by the foreign keys; `addresses` rejects a latitude without a longitude; `orders` accepts an inclusive-tax total (`total = subtotal - discount + shipping`) and an exclusive-tax total (`... + tax_amount`) and rejects an exclusive order whose total forgot the tax; an order can't be `confirmed` without `reporting_total_amount`; `products.currency` has no default.
- [ ] `docs/design/reference-data.sql` applies after the migration (`test_reference_data_applies`).
- [ ] Constraints: `orders` rejects `total_amount <> subtotal - discount + shipping`; `inventory` rejects `reserved > on_hand`; `coupon_redemptions` rejects a second redemption by the same user.
- [ ] Roles: `shop_app` can `INSERT` into `shop.products` and cannot `CREATE TABLE`.

## Implementation (green)

- [ ] `alembic.ini`, `migrations/env.py` reading `DATABASE_URL` (migrator credentials).
- [ ] Baseline revision creating schema `shop`, functions, tables, indexes, triggers.
- [ ] Revision creating roles `shop_migrator`, `shop_app`, `shop_readonly` with grants (passwords from environment, not in the migration).
- [ ] `clients/pg.py`: SQLAlchemy engine per process, `pool_pre_ping=True`, `statement_timeout=5s` set per connection.

## Acceptance criteria

- [ ] CI job `migrations` runs the tests against `postgres:18`.
- [ ] No migration contains a password or a superuser grant.

## Out of scope

CloudNativePG cluster manifests (CI/CD plan).
