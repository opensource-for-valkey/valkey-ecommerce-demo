---
title: "[LDAP] Directory health metric from INFO ldap, ACL LOG auth failures, sync metrics and alerts"
labels: [backend, feature:ldap, ldap, observability, tdd]
milestone: "M5 Insights and AI"
depends_on: ["18-ldap/02-valkey-ldap-module-and-acl-sync", "08-analytics/03-business-collector-and-hot-keys", "09-observability/01-trace-ids-and-json-logs"]
estimate: 2
start: 2027-07-01
due: 2027-07-02
---
## Context

[Feature 18](../../design/features/18-ldap.md) section 8. `INFO ldap` on each Valkey instance reports `ldap_server_<n>:host=<host>,status=healthy|unhealthy`. Failed LDAP sign-ins appear in `ACL LOG` with `reason auth`. The metrics collector (feature 08, `app-metrics` role) already reads `INFO`; it needs `+acl|log` added after the removals.

## Tests to write first (red)

- [ ] Unit `test_parse_info_ldap`: two servers, one unhealthy → `valkey_ldap_server_healthy{server="..."} 1` and `0`.
- [ ] Integration `test_ldap_health_metric`: stopping OpenLDAP flips the gauge to `0` within 5 s.
- [ ] Integration `test_acl_log_auth_failures_counted`: three failed operator sign-ins → `valkey_acl_auth_failures_total{user="olivia"} 3`, the entries are forwarded once (by `entry-id`).
- [ ] Integration `test_sync_metrics`: `ldap_acl_sync_runs_total{result="ok"}` and `ldap_acl_sync_users{role}` after a run.
- [ ] Config test: Prometheus rules `ValkeyLdapAllServersDown` (all servers 0 for 2 m) and `LdapAclSyncFailing` (3 failed runs) pass `promtool test rules`.

## Implementation (green)

- [ ] Collector: `INFO ldap` and `ACL LOG 128` per instance; `app-metrics` role gets `+acl|log` after `-@dangerous`.
- [ ] Grafana panel "Directory" on the operations dashboard.

## Acceptance criteria

- [ ] An outage of every LDAP server pages within 3 minutes; shoppers see no errors.

## Out of scope

OpenLDAP's own `cn=monitor` metrics.
