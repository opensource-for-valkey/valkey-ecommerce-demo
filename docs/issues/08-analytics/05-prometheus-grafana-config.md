---
title: "[Analytics] Prometheus scrape config and alert rules, Grafana dashboards as JSON, CI validation"
labels: [backend, feature:analytics, ops, observability, tdd]
milestone: "M5 Insights and AI"
depends_on: ["08-analytics/03-business-collector-and-hot-keys"]
estimate: 1
start: 2027-07-02
due: 2027-07-02
---
## Context

`08-analytics.md` section 5.3. `ops/prometheus/prometheus.yml` (pod discovery on the `metrics` port, `shop-business` job on the Service), `ops/prometheus/rules/shop.yml`, `ops/grafana/dashboards/shop-business.json` and `shop-system.json` with provisioning. Prometheus 3.16.0 and Grafana 13.3.2 run in namespace `monitoring` with no `NodePort`, `hostPort` or `LoadBalancer`.

## Tests to write first (red)

- [ ] CI step: `promtool check config` and `promtool check rules` (container `prom/prometheus:v3.16.0`) fail the build on errors.
- [ ] CI step: every dashboard JSON parses and every panel query passes `promtool` (queries extracted into a temporary rules file).
- [ ] Nightly: `test_prometheus_scrapes_metrics` (testcontainers: Prometheus scrapes a test app; `up == 1` for both jobs).

## Implementation (green)

- [ ] The files above, Kubernetes manifests for Prometheus and Grafana, `scripts/ci/check-monitoring.sh` (gum output).

## Acceptance criteria

- [ ] Alerts `ApiHighErrorRate`, `ApiSlow`, `ValkeySlow`, `NoOrdersFor30Minutes`, `AnalyticsConsumerLagging` exist and are documented in the runbook section of the dashboard.

## Out of scope

- Alertmanager receivers (paging setup).
