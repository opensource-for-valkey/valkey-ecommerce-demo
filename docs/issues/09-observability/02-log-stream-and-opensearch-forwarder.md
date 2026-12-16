---
title: "[Observability] logs:app stream handler and log-forwarder consumer: OpenSearch bulk, XACKDEL ACKED only after success"
labels: [backend, feature:observability, valkey, opensearch, tdd]
milestone: "M5 Insights and AI"
depends_on: ["09-observability/01-trace-ids-and-json-logs", "00-platform/03-valkey-clients", "00-platform/07-job-queue", "17-global-commerce/11-log-privacy"]
estimate: 5
start: 2027-06-04
due: 2027-06-10
---
## Context

`09-observability.md` sections 3 and 5.2. `ValkeyStreamHandler` batches `XADD logs:app MAXLEN ~ 100000 * level service traceId doc` from a background thread and never blocks. The forwarder (jobs process type, dedicated blocking client) re-reads its own pending entries (`0`), claims idle ones (`XAUTOCLAIM ... 60000`), reads `COUNT 500 BLOCK 5000`, bulk-indexes into `logs-app-YYYY.MM.DD` with `_id` = entry ID (opensearch-py 3.2.0), and runs `XACKDEL logs:app log-forwarder ACKED` only for items OpenSearch accepted or rejected as poison (4xx other than 429). Buffer: about 460 bytes per entry, about 16 min of backlog at 100 lines/s.

## Tests to write first (red)

- [ ] `test_stream_handler_ships_lines` (1200 lines, `XLEN` 1200) and `test_stream_handler_never_blocks` (Valkey stopped).
- [ ] `test_entry_deleted_after_both_groups` (`XACKDEL` replies 2 then 1).
- [ ] With the OpenSearch 3.10.1 container (nightly) and a mock in per-PR runs:
  - [ ] `test_logs_reach_opensearch`
  - [ ] `test_ism_policy_attached_and_30_days` (policy document says `30d`; `_plugins/_ism/explain` shows the policy on a new index) and `test_clientip_is_mapped_as_ip_and_cidr_term_query_works` (a CIDR value is refused at index time and found by a `term` query). Deletion after 30 days is not tested (can't wait); the issue records that.
  - [ ] `test_outage_then_recovery_loses_nothing` (entries stay pending while OpenSearch is unreachable)
  - [ ] `test_resend_does_not_duplicate`
  - [ ] `test_poison_document_is_acked_and_counted`
  - [ ] `test_trimmed_entry_counts_as_lost` (pending entry without fields)
- [ ] `test_forwarder_claims_dead_consumer_entries`.
- [ ] `test_lines_logged_before_forwarder_starts_are_forwarded` (groups created by `streams init`, lines added, then the forwarder starts and sends them).

## Implementation (green)

- [ ] `shop/observability/stream_handler.py`, `workers/log_forwarder.py`, index template (with `clientIp` of type `ip`) and the ISM policy `logs-app-30d` (delete 30 days after index creation, attached through `ism_template` on `logs-app-*`) applied at start-up.
- [ ] Groups `log-forwarder` and `alerting` on `logs:app` are created by `flask streams init` (`XGROUP CREATE logs:app <group> 0 MKSTREAM`, pre-deploy Job, `BUSYGROUP` ignored); the forwarder never creates groups. Test fixtures call the same `streams init`.
- [ ] OpenSearch internal users `log-forwarder` and `shop-reader`; passwords from Secrets, `.env.example` placeholders.
- [ ] Metrics `logs_dropped_total`, `logs_lost_total`, `log_forward_batches_total{result}`, `log_forward_rejected_total`; alerts `LogForwarderBacklog`, `LogsLost`.

## Acceptance criteria

- [ ] A 10-minute OpenSearch stop at 50 lines/s loses no line (nightly test).

## Out of scope

- OpenSearch Dashboards saved objects.
- Searching or deleting logs per person (logs hold no personal data beyond the pseudonymous `userId`, ADR 0016 section 8).
