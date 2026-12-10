# LDAP (valkey-ldap 1.1.1) with OpenLDAP 2.6

## What it is

The `ldap` module lets Valkey check `AUTH <user> <password>` (and `HELLO 3 AUTH ...`) against an LDAP directory instead of, or as well as, the passwords in the ACL. It does **not** create users or decide permissions: the user must already exist as a Valkey ACL user, and that ACL user's rules decide what the connection may do. LDAP only proves the password.

ValkeyMarket uses it so people (operators, on-call, support) sign in to `valkey-state` and `valkey-cache` with their directory account, and leaving the directory group removes their access. Application processes keep local ACL passwords from Kubernetes Secrets. The design is in [feature 18](../features/18-ldap.md).

## Verified behaviour (bundle 9.2.0 + ldap 1.1.1, OpenLDAP 2.6.10, 2026-12-10)

Tested with `bitnamilegacy/openldap:2.6.10` and `osixia/openldap:1.5.0` (OpenLDAP 2.4.57) on a private Docker network.

| Case | Result |
|------|--------|
| `bind` mode, `ldap.bind_dn_prefix "uid="`, `ldap.bind_dn_suffix ",ou=people,dc=valkeymarket,dc=example"`, ACL user `olivia` with `resetpass` (no local password) | `AUTH olivia <ldap password>` succeeds; a wrong password gives `WRONGPASS invalid username-password pair or user is disabled` |
| LDAP account exists, no ACL user of that name (`sam`) | `ERR Failed to authenticate with ACL` |
| ACL user is `off` | Refused even with the right LDAP password |
| ACL rules after LDAP sign-in | Enforced as usual (`NOPERM` for `SET` with `+@read`) |
| ACL user with a local password **and** an LDAP password | Both passwords work. The module tries LDAP first and falls back to the ACL password; the server log shows the failed LDAP search for local-only users such as `admin` |
| `search+bind` mode (`ldap.auth_mode search+bind`, `ldap.search_base`, `ldap.search_bind_dn`, `ldap.search_bind_passwd`) | Works. Valid values for `ldap.auth_mode` are only `bind` and `search+bind` |
| `ldap.search_filter "employeeType=valkey-operator"` | Members pass, others get `WRONGPASS`. The module builds `(&(<filter>)(uid=<user>))`, so the filter must be given **without** outer parentheses; `(employeeType=...)` and `(&(...)(...))` reject everyone. A compound filter is written `&(objectClass=inetOrgPerson)(employeeType=valkey-operator)` |
| `ldaps://host:1636` with `ldap.tls_ca_cert_path` set to the issuing CA | Works |
| `ldap://host:1389` with `ldap.use_starttls yes` | Works |
| `ldaps://` without a CA path, or with an expired server certificate | Refused; the log says `self-signed certificate in certificate chain` or `certificate has expired` (the certificate inside `osixia/openldap:1.5.0` has expired) |
| `ldap.servers "ldaps://nowhere:636 ldaps://vk-openldap:1636"` | Space-separated list; the dead server is marked unhealthy and the next one answers. A comma-separated list is rejected (`invalid port number`) |
| `HELLO 3 AUTH olivia <ldap password>` | Works (GLIDE and redis-py style clients authenticate this way) |
| `ldap.return_auth_errors yes` | Returns the LDAP error text to the client (`rc=49 (invalidCredentials)`). Keep `no` |
| `CONFIG GET ldap.search_bind_passwd` | Returns the password in clear text. Only `ops` has `@admin`; application roles already exclude it |
| `INFO ldap` | `ldap_server_0:host=vk-openldap,status=healthy` per configured server |
| `ACL LOG` after a failed LDAP sign-in | One entry, `reason auth`, `username olivia` |
| `ldap.*` defaults | `auth_mode bind`, `bind_dn_prefix cn=`, `search_filter objectClass=*`, `search_attribute uid`, `search_scope sub`, `connection_pool_size 2`, `timeout_connection 10`, `timeout_ldap_operation 10`, `failure_detector_interval 1`, `use_starttls no` |

## Traps

1. **`default` user.** `valkey-cli --user x --pass wrong PING` prints `AUTH failed` and then runs `PING` as `default`, which still answers on the stock bundle. `default` must be `off` (already a project rule, conventions section 8), or a failed LDAP sign-in silently becomes an anonymous session.
2. **Every `AUTH` asks LDAP first**, including application users that only have local passwords. Keep `ldap.timeout_connection` and `ldap.timeout_ldap_operation` short (2 s) and the failure detector on, so a directory outage costs at most one timeout before the server is marked unhealthy. Test it (`test_app_auth_works_when_ldap_is_down`).
3. **Group membership is enforced twice**: by `ldap.search_filter` and by which ACL users exist. The ACL sync job (feature 18, issue `18-ldap/02`) creates and deletes ACL users from the directory group; the filter is the second check.
4. **Images.** `osixia/openldap` is unmaintained (OpenLDAP 2.4.57, expired bundled certificate) and Bitnami moved its images to the unmaintained `bitnamilegacy` namespace. Production uses a small image built from Alpine's `openldap` packages (issue `18-ldap/01`).

## TDD order

1. **Unit**: the ACL sync plan. Given directory members and current ACL users, `plan(members, acl_users)` returns `SETUSER` for new members (with `resetpass` and the role), `DELUSER` for removed ones, and never touches `ops`, `default` or `app-*` users.
2. **Integration, module** (OpenLDAP and the bundle on one Docker network, TLS with a CA generated per test session): `test_ldap_bind_signs_in_existing_acl_user`, `test_wrong_password_is_wrongpass`, `test_ldap_user_without_acl_user_is_refused`, `test_search_filter_without_parentheses`, `test_non_member_is_refused`, `test_ldaps_requires_trusted_ca`, `test_starttls`, `test_failover_to_second_server`, `test_app_auth_works_when_ldap_is_down`, `test_return_auth_errors_is_off`.
3. **Integration, sync job**: adding `uid=olivia` to `cn=valkey-operators` and running the job lets her sign in with role `ops-read`; removing her deletes the ACL user and kills her open connections (`CLIENT KILL USER olivia`).
4. **Integration, staff sign-in** (issue `18-ldap/03`): the backend binds as the user through `ldap3`, maps groups to `admin` or `support`, and five failures lock the account for 15 minutes with `INCREX`.
5. **Observability**: `valkey_ldap_server_healthy{server}` comes from `INFO ldap`; an alert fires when every server is unhealthy for 2 minutes.
