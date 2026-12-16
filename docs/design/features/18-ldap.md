# 18. Directory sign-in with OpenLDAP and the Valkey LDAP module

> Not a HACKATHON.md challenge: uses the `ldap` module of the Valkey bundle. Depends on: 00-platform (Valkey clients, ACL file, local stack), 01-auth (session store, login limits), 09-observability (admin endpoints, logs), 15-ci-cd (Kubernetes manifests). Module behaviour: [modules/ldap.md](../modules/ldap.md).

## 1. Goal and scope

People who run ValkeyMarket sign in with one directory account:

- **Operators** connect to `valkey-state` and `valkey-cache` with `valkey-cli` or GLIDE using their directory password. Their Valkey permissions come from a role (`ops-read` or `ops-admin`); leaving the directory group removes their access within 5 minutes.
- **Staff** (admins, support) sign in to the admin API (`/api/admin/*`, feature 09) with the same account.

Customers do not use LDAP. Their accounts stay in PostgreSQL with bcrypt (feature 01). Application processes keep local ACL passwords.

Out of scope: password changes and self-service (done in the directory), multi-factor sign-in (a later IdP in front of the admin UI), SASL/Kerberos, LDAP for PostgreSQL or Grafana.

## 2. Requirements traceability

| Requirement | Where this design meets it | Test |
|-------------|----------------------------|------|
| Operators authenticate to Valkey with directory credentials | `ldap` module in `search+bind` mode over `ldaps://` (section 3.2) | `test_ldap_bind_signs_in_existing_acl_user` |
| Only members of the operator groups can sign in | ACL sync job creates ACL users only for members; `ldap.search_filter` checks membership again | `test_non_member_is_refused`, `test_sync_removes_departed_member` |
| Permissions are least privilege | ACL roles `ops-read` (reads, `INFO`, `SLOWLOG GET`, `FT.INFO`, `HOTKEYS GET`) and `ops-admin` (everything outside `@dangerous`, plus `CONFIG GET`, `SLOWLOG`, `CLIENT KILL`, `HOTKEYS`, `FT.DROPINDEX`) | `test_ops_read_cannot_write` |
| Directory outage does not stop the shop | App users have local passwords; LDAP timeouts 2 s; failure detector | `test_app_auth_works_when_ldap_is_down` |
| Break-glass access when the directory is down | `ops` keeps its local password (Kubernetes Secret), audited | `test_ops_local_password_still_works` |
| Credentials only over TLS | `ldaps://` with a pinned CA; `ldap.return_auth_errors no` | `test_ldaps_requires_trusted_ca`, `test_return_auth_errors_is_off` |
| Staff sign in to the admin API with the directory | `POST /api/staff/login` binds as the user with `ldap3`; groups map to `admin` or `support` | `test_staff_login_maps_groups_to_roles` |
| Brute force on staff sign-in is limited | `INCREX staff_login_attempts:<uidHash> EX 900 ENX UBOUND 5` before the bind | `test_staff_login_locks_after_five_failures` |
| Directory health is visible | `INFO ldap` exported as `valkey_ldap_server_healthy`; alert | `test_ldap_health_metric` |

## 3. Data model

### 3.1 Directory (OpenLDAP 2.6, base `dc=valkeymarket,dc=example`)

```
dc=valkeymarket,dc=example
├── ou=people          uid=<login>  (inetOrgPerson: uid, cn, sn, mail, userPassword {SSHA}...)
├── ou=groups          cn=valkey-operators, cn=valkey-admins, cn=shop-admins, cn=shop-merchandisers, cn=shop-support  (groupOfNames, member: <dn>)
└── ou=services        cn=valkey-search (read-only bind for the module), cn=shop-api (read-only bind for staff sign-in and the sync job)
```

- The `memberof` overlay is enabled, so people entries carry `memberOf`. The module filter is `memberOf=cn=valkey-operators,ou=groups,dc=valkeymarket,dc=example` (no outer parentheses: the module wraps it as `(&(<filter>)(uid=<user>))`, verified).
- Service accounts can read `ou=people` and `ou=groups` and nothing else (`olcAccess`). `userPassword` is readable by nobody except `self` (for bind) and `cn=admin`.
- Local seed: `ops/openldap/seed.ldif` with `olivia` (operator), `sam` (support), `ana` (admin) and fake passwords from `.env`.

### 3.2 Valkey

`ops/valkey/valkey.conf` (both instances), values from the Secret `valkey-ldap`:

```
ldap.servers "ldaps://openldap-0.openldap:636 ldaps://openldap-1.openldap:636"
ldap.auth_mode search+bind
ldap.search_base "ou=people,dc=valkeymarket,dc=example"
ldap.search_attribute uid
ldap.search_filter "memberOf=cn=valkey-operators,ou=groups,dc=valkeymarket,dc=example"
ldap.search_bind_dn "cn=valkey-search,ou=services,dc=valkeymarket,dc=example"
ldap.search_bind_passwd "${VALKEY_LDAP_SEARCH_PASSWORD}"
ldap.tls_ca_cert_path /etc/valkey/ldap/ca.crt
ldap.timeout_connection 2
ldap.timeout_ldap_operation 2
ldap.return_auth_errors no
```

ACL roles, created by the pre-deploy Job as `ops` next to the `app-*` roles (00-platform section 7). Grants come after removals (rules apply left to right):

```
ACL SETROLE ops-read  ~* &* -@all +@read +@connection -@dangerous +info +slowlog|get +latency|latest +ft.info +ft._list +hotkeys|get +client|list
ACL SETROLE ops-admin ~* &* +@all -@dangerous -ft._debug +info +config|get +slowlog +latency +client|kill +client|list +hotkeys +ft.dropindex
```

Verified on the bundle: `ops-read` runs `GET`, `INFO`, `SLOWLOG GET`, `FT._LIST`, `HOTKEYS GET`, `CLIENT LIST` and gets `NOPERM` for `SET`, `CONFIG GET`, `KEYS` and `FLUSHALL`. `ops-admin` runs `SET`, `CONFIG GET`, `CLIENT KILL` and gets `NOPERM` for `CONFIG SET`, `FLUSHALL`, `KEYS`, `ACL LIST` and `FT._DEBUG`.

Operator ACL users are created by the sync job, never by hand:

```
ACL SETUSER olivia on resetpass role=ops-read     -> OK   (no local password: only LDAP can sign in)
ACL DELUSER olivia                                -> 1
CLIENT KILL USER olivia                           -> <n>  (drops open sessions after removal)
```

New keys (registry, conventions section 6):

| Key | Type | TTL | Feature |
|-----|------|-----|---------|
| `staff_session:<sha256(token)>` | Hash `uid role csrf createdAt ip` | field TTL 8 h, slid on every request | 18 |
| `staff_login_attempts:<sha256(uid)>` | Counter (`INCREX ... EX 900 ENX UBOUND 5`) | 15 min | 18 |
| `lock:job:ldap-acl-sync` | String lock (`SET NX PX`) | 60 s | 18 |

PostgreSQL: none. Staff are not rows in `users`; the directory is their system of record.

## 4. API

| Method | Path | Auth | Request | Response | Errors |
|--------|------|------|---------|----------|--------|
| POST | `/api/staff/login` | none, rate-limited | `{uid, password}` | `200 {uid, role, csrfToken, expiresAt}`, cookie `__Host-staff` | `401 invalid_credentials`, `429 too_many_attempts`, `503 directory_unavailable` |
| POST | `/api/staff/logout` | staff session + CSRF | | `204` | |
| GET | `/api/staff/me` | staff session | | `{uid, role, groups}` | `401` |

Every admin and staff route uses `require_staff(permission)` ([feature 21](21-staff-console.md) section 7.1), with the permission matrix there. Roles: `admin` (`cn=shop-admins`), `merchandiser` (`cn=shop-merchandisers`, seed user `mia`) and `support` (`cn=shop-support`; also reads and replies in the contact inbox, feature 29). With `LDAP_ENABLED=false` (unit tests and quick local runs) the existing check `users.role = 'admin'` applies instead.

## 5. Flows

```mermaid
sequenceDiagram
  participant O as Operator (valkey-cli)
  participant V as valkey-state
  participant L as OpenLDAP
  O->>V: HELLO 3 AUTH olivia password
  V->>L: bind cn=valkey-search, search uid=olivia AND memberOf
  L-->>V: dn uid=olivia,ou=people
  V->>L: bind as that dn with the password
  L-->>V: success
  V-->>O: OK, rules of role ops-read
```

```mermaid
sequenceDiagram
  participant J as ldap-acl-sync CronJob
  participant L as OpenLDAP
  participant V as valkey-state and valkey-cache
  J->>V: SET lock:job:ldap-acl-sync NX PX 60000
  J->>L: search members of valkey-operators and valkey-admins
  J->>V: ACL LIST
  J->>J: plan SETUSER for new, DELUSER for removed
  J->>V: ACL SETUSER uid on resetpass role=ops-read
  J->>V: ACL DELUSER uid then CLIENT KILL USER uid
```

```mermaid
sequenceDiagram
  participant B as Admin browser
  participant A as Flask api
  participant V as valkey-state
  participant L as OpenLDAP
  B->>A: POST /api/staff/login uid password
  A->>V: INCREX staff_login_attempts EX 900 ENX UBOUND 5
  A->>L: bind cn=shop-api, search uid, read memberOf
  A->>L: bind as user dn with the password
  A->>V: HSETEX staff_session EX 28800 FIELDS 5 ...
  A-->>B: 200, cookie __Host-staff
```

## 6. Consistency, concurrency and failure modes

| Failure | Effect | Handling |
|---------|--------|----------|
| Every LDAP server down | Operators and staff can't sign in; shoppers unaffected | App users authenticate with local passwords after one 2 s timeout, then the failure detector skips LDAP; `ops` break-glass password; alert `ValkeyLdapAllServersDown` |
| One LDAP server down | None | Space-separated `ldap.servers`; the next healthy server answers (verified) |
| Member removed from the group | Access continues until the next sync | CronJob every 5 minutes; `ldap.search_filter` refuses new sign-ins at once |
| Two sync jobs at once | Duplicate `SETUSER` | Leader lock `lock:job:ldap-acl-sync`; `SETUSER` and `DELUSER` are idempotent |
| A directory `uid` collides with an app or system user (`ops`, `default`, `app-api`) | Takeover of a service user | The sync job refuses reserved names and `uid`s that don't match `^[a-z][a-z0-9.-]{1,31}$`; logs `ldap_sync_rejected_uid` |
| CA certificate rotation | TLS failures | Mount both old and new CA in one bundle during rotation |

## 7. Security

- `default` user off on both instances (a failed `AUTH` must not fall through to an anonymous session; verified that `valkey-cli` otherwise continues as `default`).
- Operators never get a local password (`resetpass`), so a leaked ACL file has no operator secrets.
- `ldap.search_bind_passwd` is readable with `CONFIG GET`: only `ops` and `ops-admin` hold `config|get`; `ops-read` and `app-*` roles don't.
- Staff sign-in escapes the `uid` with `ldap3.utils.conv.escape_filter_chars` before building the search filter; the bind uses the DN returned by the search, never a DN built from input.
- Same error for unknown `uid` and wrong password; constant-time compare is the directory's job.
- `ldap.return_auth_errors no`; LDAP error text is logged server-side only, without the password.
- OpenLDAP listens only on the cluster network (`ClusterIP`, NetworkPolicy allows `valkey-*`, `api` and the sync job). Plain `ldap://` 389 is disabled outside the pod (`olcSecurity: tls=1`).
- Password storage in the directory: `{SSHA}` minimum, `ppolicy` overlay with lockout after 10 failures.

## 8. Observability

- Metrics: `valkey_ldap_server_healthy{instance,server}` (from `INFO ldap`), `ldap_acl_sync_runs_total{result}`, `ldap_acl_sync_users{role}`, `staff_logins_total{result}`.
- Logs: `staff_login` (uid hash, role, result), `ldap_acl_sync` (added, removed, rejected), Valkey `ACL LOG` entries with `reason auth` forwarded by the metrics collector.
- Alerts: all LDAP servers unhealthy for 2 minutes; sync job failed 3 runs in a row.

## 9. Test plan (TDD)

Integration tests start OpenLDAP (the project image) and `valkey-bundle:9.2-alpine` on one Docker network, generate a CA and server certificate per test session, and load `seed.ldif`.

1. Unit `test_sync_plan`: new members → `SETUSER ... resetpass role=...`; removed → `DELUSER` + `CLIENT KILL`; reserved and malformed `uid`s rejected; a member of both groups gets `ops-admin`.
2. Unit `test_staff_role_from_groups`: `shop-admins` → `admin`, `shop-support` → `support`, neither → `403`.
3. Unit `test_uid_is_escaped_in_filter`: `*)(uid=*` is escaped.
4. Integration (module): the verified cases in [modules/ldap.md](../modules/ldap.md), section "TDD order", item 2.
5. Integration (roles): `test_ops_read_cannot_write`, `test_ops_read_cannot_config_get`, `test_ops_admin_cannot_flushall`.
6. Integration (sync): `test_sync_adds_member`, `test_sync_removes_departed_member` (open connection killed), `test_sync_is_idempotent`, `test_sync_lock`.
7. Integration (staff): `test_staff_login_maps_groups_to_roles`, `test_staff_login_wrong_password_401`, `test_staff_login_locks_after_five_failures`, `test_staff_login_directory_down_503`, `test_admin_endpoints_require_staff_session`.
8. Integration (failure): `test_app_auth_works_when_ldap_is_down` (both servers blackholed; app user signs in within 2.5 s), `test_ops_local_password_still_works`.
9. Contract: `/api/staff/*` shapes and error bodies.

## 10. Issue breakdown

- [`18-ldap/01`](../../issues/18-ldap/01-openldap-service.md) OpenLDAP image, schema, seed and TLS for local and CI
- [`18-ldap/02`](../../issues/18-ldap/02-valkey-ldap-module-and-acl-sync.md) Valkey `ldap` module configuration, operator roles and the ACL sync job
- [`18-ldap/03`](../../issues/18-ldap/03-staff-sign-in.md) Staff sign-in for the admin API
- [`18-ldap/04`](../../issues/18-ldap/04-ldap-observability.md) Health metrics, logs and alerts
- [`18-ldap/05`](../../issues/18-ldap/05-ldap-on-kubernetes.md) OpenLDAP on k3s: StatefulSet, NetworkPolicy, backups

## 11. Open questions

- Should staff sign-in move behind an OIDC provider with MFA (Keycloak federating this directory) after v1? This design keeps the directory as the only source so that change stays local to `/api/staff/login`.
