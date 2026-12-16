---
title: "[LDAP] Valkey ldap module in search+bind over ldaps, ops-read and ops-admin roles, ldap-acl-sync CronJob"
labels: [backend, feature:ldap, ldap, valkey, security, tdd]
milestone: "M1 Platform and auth"
depends_on: ["18-ldap/01-openldap-service", "00-platform/03-valkey-clients", "00-platform/07-job-queue"]
estimate: 4
start: 2027-02-04
due: 2027-02-09
---
## Context

[Feature 18](../../design/features/18-ldap.md) sections 3.2 and 6, [modules/ldap.md](../../design/modules/ldap.md) (verified behaviour). The module only proves passwords; the ACL user must exist and its role decides permissions. The sync job turns directory group membership into ACL users without local passwords (`resetpass`), on both `valkey-state` and `valkey-cache`.

## Tests to write first (red)

- [ ] Unit `test_sync_plan`: new members → `ACL SETUSER <uid> on resetpass role=ops-read`; members of `valkey-admins` → `role=ops-admin`; departed → `ACL DELUSER` then `CLIENT KILL USER`; `ops`, `default`, `app-*` and `uid`s not matching `^[a-z][a-z0-9.-]{1,31}$` are never touched (`ldap_sync_rejected_uid`).
- [ ] Integration `test_ldap_bind_signs_in_existing_acl_user` and `test_hello_auth_uses_ldap` (`HELLO 3 AUTH`).
- [ ] Integration `test_wrong_password_is_wrongpass`, `test_ldap_user_without_acl_user_is_refused` (`ERR Failed to authenticate with ACL`), `test_acl_user_off_is_refused`.
- [ ] Integration `test_search_filter_without_parentheses` (`memberOf=...` passes members; `(memberOf=...)` refuses everyone) and `test_non_member_is_refused`.
- [ ] Integration `test_ldaps_requires_trusted_ca`, `test_starttls`, `test_failover_to_second_server` (space-separated `ldap.servers`), `test_return_auth_errors_is_off`.
- [ ] Integration `test_ops_read_cannot_write`, `test_ops_read_cannot_config_get`, `test_ops_admin_cannot_flushall`, `test_ops_admin_cannot_config_set`.
- [ ] Integration `test_app_auth_works_when_ldap_is_down`: both LDAP servers unreachable; `app-api` signs in with its local password within 2.5 s.
- [ ] Integration `test_default_user_is_off`: a failed `AUTH` leaves the connection unauthenticated (`NOAUTH` on the next command).
- [ ] Integration `test_sync_adds_member`, `test_sync_removes_departed_member` (open connection killed), `test_sync_is_idempotent`, `test_sync_lock` (`lock:job:ldap-acl-sync`).

## Implementation (green)

- [ ] `ops/valkey/valkey.conf`: the `ldap.*` block of feature 18 section 3.2; `ldap.search_bind_passwd` and the CA from the Secret `valkey-ldap`.
- [ ] Pre-deploy Job: `ACL SETROLE ops-read ...` and `ACL SETROLE ops-admin ...` (grants after removals).
- [ ] `features/ldap/sync.py`: `plan(members, acl_users)`, `apply(plan, clients)`; `flask ldap sync`; CronJob every 5 minutes on both instances.
- [ ] Key registry: `lock:job:ldap-acl-sync` (conventions section 6).

## Acceptance criteria

- [ ] An operator added to `cn=valkey-operators` can run `valkey-cli --user <uid> --askpass INFO` within 5 minutes; after removal, the next sync drops the user and their open connection.
- [ ] Shoppers are unaffected when the directory is down.

## Out of scope

Staff sign-in to the admin API (18-ldap/03). Metrics and alerts (18-ldap/04).
