---
title: "[Platform] Backend skeleton: uv project, Flask app factory, settings, errors, IDs, money"
labels: [backend, feature:platform, tdd]
milestone: "M1 Platform and auth"
depends_on: []
estimate: 3
start: 2026-12-14
due: 2026-12-16
---
## Context

Creates `backend/` as described in [00-platform](../../design/features/00-platform.md) and [conventions](../../design/conventions.md) sections 1, 4, 5 and 9. Python 3.14, Flask 3.1.3, Gunicorn 27.0.1 (`gthread`), pydantic-settings 2.16.3, uv 0.13.10.

## Tests to write first (red)

- [ ] `tests/unit/test_ids.py`: `parse_id("product", "product:<uuidv7>")` returns the UUID; wrong domain, malformed UUID and a UUIDv4 raise `InvalidId`; Hypothesis round-trip `to_api_id(d, parse_id(d, x)) == x`.
- [ ] `tests/unit/test_money.py`: `percentage_discount(1999, 10, max_discount=150) == 150`; `percentage_discount(999, 10, None) == 99` (rounds down); `tax_included(1180) == 180`; property `0 <= discount <= subtotal`.
- [ ] `tests/unit/test_errors.py`: `NotFound`, `ValidationError` (Pydantic), `RateLimited` render `{"error","message","details"}` with 404, 400, 429.
- [ ] `tests/unit/test_settings.py`: `VALKEY_URL` is accepted as an alias of `VALKEY_STATE_URL`; missing `DATABASE_URL` fails fast with a clear message.
- [ ] `tests/contract/test_health.py`: `GET /healthz/live` returns 200 `{"status":"ok"}` without touching any dependency.

## Implementation (green)

- [ ] `backend/pyproject.toml` (uv, `requires-python = ">=3.14,<3.15"`, exact pins from conventions section 1), `uv.lock`.
- [ ] `src/shop/app.py` `create_app(settings=None)`, blueprint registry, JSON error handlers.
- [ ] `settings.py`, `ids.py`, `money.py`, `errors.py`, `pagination.py` (opaque cursor).
- [ ] `gunicorn.conf.py`: `worker_class="gthread"`, `workers=2`, `threads=8`, `timeout=30`, `preload_app=False`.
- [ ] `backend/Dockerfile`: `python:3.14-slim`, non-root user, `uv sync --frozen --no-dev`.
- [ ] `ruff`, `mypy --strict src`, `pytest --cov=shop --cov-fail-under=85` wired into `make check`.

## Acceptance criteria

- [ ] `uv run pytest` passes; `uv run ruff check`, `uv run mypy` are clean.
- [ ] `docker build` produces an ARM64 and an AMD64 image; container runs as a non-root user.

## Out of scope

Database and Valkey clients (issues 02, 03).
