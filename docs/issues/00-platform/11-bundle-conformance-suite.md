---
title: "[Platform] Valkey bundle conformance suite: one test per verified module behaviour, run on every bundle digest change"
labels: [backend, feature:platform, valkey, tdd, ci]
milestone: "M1 Platform and auth"
depends_on: ["00-platform/03-valkey-clients", "15-ci-cd/01-ci-workflow"]
estimate: 3
start: 2027-02-04
due: 2027-02-08
---
## Context

[modules/README.md](../../design/modules/README.md) finding 3. About 30 behaviours of `valkey-bundle:9.2-alpine` that the design depends on are verified only in prose (conventions section 7, `valkey-modules-review.md`, the module guides). Moving to the 9.2.1 bundle, or a new Search or JSON release, could change one without any feature test noticing. This suite pins each behaviour as a test, grouped by module, and runs in CI whenever the bundle image digest in `compose.yaml` or the Kubernetes manifests changes.

## Tests to write first (red)

- [ ] `tests/conformance/test_bundle_versions.py`: `MODULE LIST` reports `json 10100`, `search 66304`, `bf 10001`, `ldap 16843263`; the test prints a clear diff when a version changes so the guide can be re-checked.
- [ ] Path Hash (`modules/path-hash.md`): `test_phprefixes_longest_first`, `test_phprefixes_is_byte_prefix`, `test_trailing_slash_prevents_sibling_match`, `test_pathscan_cursor_is_string`, `test_rename_swaps_pathhash_atomically`.
- [ ] JSON (`modules/json.md`): `test_lua_reads_json_get_as_array`, `test_merge_null_deletes`, `test_merge_replaces_arrays`, `test_merge_creates_missing_key`, `test_json_set_nested_path_on_missing_key_errors`, `test_cjson_empty_table_is_object`.
- [ ] Bloom (`modules/bloom.md`): `test_bf_insert_creates_with_capacity`, `test_bf_reserve_on_existing_key_errors`, `test_bf_mexists_never_false_negative`, `test_bf_false_positive_rate_within_bound`, `test_app_role_cannot_restore`.
- [ ] Search (`modules/search.md`): `test_tag_on_json_array_does_not_match`, `test_text_weight_other_than_1_rejected`, `test_sortby_offset_paging_loses_ties`, `test_aggregate_groupby_key_is_path`, `test_aggregate_without_max_returns_10`, `test_no_cjk_segmentation`, `test_emulate_release_default_is_1_0_0`, `test_flushall_drops_indexes`, `test_ft_create_needs_user_key_pattern`.
- [ ] Vector (`modules/vector-search.md`): `test_float16_json_array_indexed`, `test_doc_without_vector_still_indexed`, `test_vsim_filter_applies_to_vector_arm_only`, `test_hybrid_default_limit_10`.
- [ ] Core 9.2: `test_increx_reply_is_value_and_change`, `test_increx_missing_key_with_lbound_creates_nothing`, `test_hgetex_retimes_only_listed_fields`, `test_xackdel_acked_two_groups`, `test_acl_grant_after_removal_order`.
- [ ] LDAP (`modules/ldap.md`, needs the OpenLDAP container from 18-ldap/01; marked `ldap`): `test_search_filter_without_parentheses`, `test_ldap_user_without_acl_user_is_refused`, `test_ldaps_requires_trusted_ca`.

## Implementation (green)

- [ ] `tests/conformance/` with a session-scoped bundle container and a per-test key prefix; no `FLUSHALL` except in `test_flushall_drops_indexes`, which uses its own container.
- [ ] CI job `bundle-conformance` in `ci.yml`, triggered when the image digest changes and nightly.
- [ ] A test that fails must name the guide section to update (`pytest.fail(..., "see docs/design/modules/search.md trap 2")`).

## Acceptance criteria

- [ ] The suite runs in under 2 minutes in CI.
- [ ] Changing the bundle digest without updating the guides fails CI only where behaviour changed.

## Out of scope

Feature behaviour (each feature has its own tests). Performance numbers.
