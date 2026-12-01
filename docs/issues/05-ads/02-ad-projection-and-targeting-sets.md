---
title: "[Ads] Projector: ad read model and ads:category / ads:keyword targeting sets"
labels: [backend, feature:ads, valkey, tdd]
milestone: "M3 Search and discovery"
depends_on: ["05-ads/01-ad-creation-and-upload", "00-platform/06-projector"]
---
## Context

`05-ads.md` section 3. The projector handler for aggregate `ad` loads the row, reads the stored document for the old targeting and version, and calls `platform/scripts/ad_project.lua` with every old and new set key. Active ads are members of `ads:category:<categoryId>` and `ads:keyword:<word>` with score = bid; other statuses are removed from all sets.

## Tests to write first (red)

- [ ] `test_projector_writes_ad_and_targeting_sets`: an activated ad appears in each target set with score = bid; `JSON.GET ad:<uuid> $.version` equals the row version; `imageUrl` is `ASSETS_BASE_URL + "/" + image_key` (for example `http://localhost:3000/media/ads/<adUuid>/<uuidv7>.jpg`).
- [ ] `test_retargeting_removes_old_sets`: moving from category A to B leaves A without the ad.
- [ ] `test_pause_removes_from_all_sets` and `test_archive_removes_from_all_sets`.
- [ ] `test_bid_change_updates_scores`.
- [ ] `test_stale_event_is_ignored` (script returns 0, nothing changes).
- [ ] `test_concurrent_projection_retries`: a document changed between read and script returns `-1`; the handler re-reads and succeeds.
- [ ] `test_rebuild_ads` via `flask projections rebuild ad` produces the same sets.

## Implementation (green)

- [ ] `platform/scripts/ad_project.lua`.
- [ ] `features/ads/projection.py`: row to document mapper (API IDs, `startsAtTs`, `endsAtTs`), set key computation, up to 3 retries.

## Acceptance criteria

- [ ] After any sequence of create, retarget, pause, activate and archive events, the sets equal what PostgreSQL implies (property test with hypothesis).

## Out of scope

- Selection (issue 03).
