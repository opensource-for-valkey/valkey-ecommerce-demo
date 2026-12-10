---
title: "[Analytics] System metrics with prometheus_client multiprocess mode under Gunicorn, /metrics on the metrics port"
labels: [backend, feature:analytics, observability, tdd]
milestone: "M5 Insights and AI"
depends_on: ["00-platform/01-backend-skeleton", "00-platform/03-valkey-clients"]
estimate: 3
start: 2027-06-09
due: 2027-06-11
---
## Context

`docs/design/features/08-analytics.md` sections 5.2 and 7. `prometheus_client` 0.26.0, `PROMETHEUS_MULTIPROC_DIR` (in-memory `emptyDir`), Gunicorn hooks `on_starting` (wipe the directory) and `child_exit` (`multiprocess.mark_process_dead`). `/metrics` builds a fresh `CollectorRegistry` with `MultiProcessCollector`. A second Gunicorn bind on port 9100 serves `/metrics*` only; the public port returns 404 for them.

## Tests to write first (red)

- [ ] `test_request_is_observed_in_histogram` (`http_request_duration_seconds{method,route}` uses the URL rule, `unmatched` for 404s).
- [ ] `test_5xx_counted` in `http_requests_total{status="503"}`.
- [ ] `test_valkey_wrapper_observes_latency` (`valkey_command_duration_seconds{instance,command}`).
- [ ] `test_multiprocess_metrics_sum_workers` (Gunicorn, 2 `gthread` workers, 40 requests, one scrape shows 40).
- [ ] `test_dead_worker_files_are_marked` (kill a worker; counters stay, no duplicate series).
- [ ] `test_metrics_only_on_metrics_port` (public port 404, metrics port 200, `/api/*` 404 on the metrics port).
- [ ] `test_metrics_exposition_parses`.

## Implementation (green)

- [ ] `shop/observability/metrics.py` (metric objects, Flask hooks), `gunicorn.conf.py` hooks and the second bind.
- [ ] Kubernetes: container port `metrics` 9100, ClusterIP Service `api-metrics`, `NetworkPolicy` allowing only Prometheus from namespace `monitoring`.

## Acceptance criteria

- [ ] `curl` through the CloudFront distribution or the Ingress to `/metrics` returns 404.

## Out of scope

- Business metrics (issue 03).
