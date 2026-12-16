---
title: "[LDAP] OpenLDAP 2.6 service: Alpine image, directory tree, memberof overlay, seed users and TLS for local and CI"
labels: [backend, feature:ldap, ldap, security, tdd, infra]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/09-local-dev-stack"]
estimate: 3
start: 2027-01-22
due: 2027-01-26
---
## Context

[Feature 18](../../design/features/18-ldap.md) section 3.1 and [modules/ldap.md](../../design/modules/ldap.md). The stack has no directory server. `osixia/openldap` is unmaintained (OpenLDAP 2.4.57, expired bundled certificate) and Bitnami moved its image to the unmaintained `bitnamilegacy` namespace, so the project builds a small image from Alpine's maintained `openldap` packages. The `memberof` overlay must be on so `memberOf` can be used in the Valkey module's search filter.

## Tests to write first (red)

- [ ] Integration `test_openldap_starts_with_tls_only`: `ldapwhoami -H ldaps://openldap:636` with the test CA succeeds; a simple bind on `ldap://` without StartTLS is refused (`olcSecurity: tls=1`).
- [ ] Integration `test_seed_tree`: `ou=people`, `ou=groups`, `ou=services` exist; `olivia`, `sam`, `ana` exist; `cn=valkey-operators` has `olivia`.
- [ ] Integration `test_memberof_overlay`: a search for `uid=olivia` returns `memberOf: cn=valkey-operators,ou=groups,dc=valkeymarket,dc=example`; removing her from the group removes the attribute.
- [ ] Integration `test_service_accounts_are_read_only`: `cn=valkey-search` can search `ou=people` but can't modify an entry and can't read `userPassword`.
- [ ] Integration `test_passwords_are_hashed`: `slapcat` shows `userPassword:: e1NTSEF9...` (`{SSHA}`), never a clear-text password.
- [ ] Image scan: Trivy reports no HIGH or CRITICAL vulnerabilities in the image.

## Implementation (green)

- [ ] `ops/openldap/Dockerfile` from `alpine:3.22` with `openldap`, `openldap-back-mdb`, `openldap-overlay-memberof`, `openldap-overlay-ppolicy`, `openldap-clients`; runs as a non-root user; config in `slapd.d` (cn=config).
- [ ] `ops/openldap/bootstrap/*.ldif`: base DN `dc=valkeymarket,dc=example`, overlays, `olcAccess` rules, `olcSecurity: tls=1`.
- [ ] `ops/openldap/seed.ldif` for local and CI; passwords come from `.env` (`LDAP_SEED_*`), placeholders in `.env.example`.
- [ ] `scripts/dev/ldap-certs.sh` (gum): creates a local CA and a server certificate for `openldap` under `.cache/ldap-certs/` (gitignored).
- [ ] `compose.yaml`: service `openldap` on the internal network only, no published port.

## Acceptance criteria

- [ ] `docker compose up openldap` is healthy in under 15 s.
- [ ] No secret or private key is committed.

## Out of scope

Valkey configuration (18-ldap/02), Kubernetes (18-ldap/05).
