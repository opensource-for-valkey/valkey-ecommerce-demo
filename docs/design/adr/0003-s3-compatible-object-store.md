# ADR 0003: Assets in an S3-compatible object store (Amazon S3 in AWS, RustFS locally)

- Status: accepted
- Date: 2026-11-30

## Context

Product images, vendor logos, ad creatives and avatars are binary objects. Today they ship inside `frontend/public/assets` (about 400 product images from Amazon Berkeley Objects). Vendors and admins will upload new ones. The user asked for an S3-compatible object store.

## Decision

- Code talks to the S3 API only, through boto3 1.44.15 with `endpoint_url` when `S3_ENDPOINT_URL` is set, and path-style addressing for local stores.
- AWS: Amazon S3 bucket `assets`, private, Block Public Access on, read by CloudFront with Origin Access Control (the existing CDK stack already does this for the site bucket).
- Local development and CI: RustFS 1.0.7 (`rustfs/rustfs:1.0.7`, Apache-2.0).
- Uploads: the API returns a presigned `PUT` URL (5 minutes) with `Content-Type` and `Content-Length` conditions; the client uploads directly; the API then records `object_key` in PostgreSQL. Keys: `media/products/<productId>/<uuidv7>.<ext>`, `media/vendors/<vendorId>/logo.<ext>`, `media/ads/<adId>/<uuidv7>.<ext>`.
- PostgreSQL stores object keys, never URLs. Public URL = `ASSETS_BASE_URL + "/" + object_key`, where `ASSETS_BASE_URL` is the site origin (`https://<distribution>`; locally `http://localhost:3000`, whose dev server proxies `/media` to RustFS).
- Uploaded objects live under `media/` in the assets bucket, and CloudFront serves the behaviour `/media/*` from that bucket with OAC and `X-Content-Type-Options: nosniff`. The ~400 seeded product images keep keys `assets/products/<file>` (no leading slash) and are served by the site bucket's `/assets/*` path until a migration script copies them into `media/products/`.
- The nightly CronJob `assets-orphans` deletes objects under `media/` older than 24 h that no row references (`product_images.object_key`, `ads.image_key`, `vendors.logo_key`), so abandoned uploads don't accumulate.
- Invoice PDFs (feature 27) live under the private `documents/` prefix: no CloudFront behaviour, owner downloads only through 5-minute presigned URLs, and `assets-orphans` never scans it.
- Upload confirmation checks the first bytes of the object (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WebP `RIFF....WEBP`) with a ranged `GET`, not only the declared `Content-Type`.

## Alternatives considered

| Option | Why not |
|--------|---------|
| MinIO | The community repository was archived in 2026-04 and the server is AGPL-3.0. |
| SeaweedFS | Viable (Apache-2.0); more moving parts (master, volume, filer) for a single-node demo. Kept as the fallback. |
| Images in Valkey (`valkey-large-object`) | No persistence and a 0.x API (ADR 0009). |
| Images in PostgreSQL `bytea` | Bloats backups and the buffer cache; no CDN integration. |

## Consequences

- Same code path locally and in AWS; integration tests run against RustFS.
- Images can't be listed publicly; every URL goes through CloudFront or a presigned `GET`.

```mermaid
sequenceDiagram
  participant V as Vendor browser
  participant API as api
  participant S3 as S3 / RustFS
  participant PG as PostgreSQL
  V->>API: POST /api/products/:id/images (contentType, size)
  API->>API: check vendor owns product, type in {jpeg,png,webp}, size <= 5 MB
  API-->>V: presigned PUT url, objectKey (5 min)
  V->>S3: PUT objectKey (Content-Type, Content-Length)
  V->>API: POST /api/products/:id/images/confirm (objectKey)
  API->>S3: HEAD objectKey (size, type) and ranged GET of the first 12 bytes (magic bytes)
  API->>PG: INSERT product_images + UPDATE products (version+1) + outbox
```
