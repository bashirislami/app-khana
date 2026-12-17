# Open App — Android + marketplace API

The Android app remains a native WebView shell with the existing UI preserved. APK delivery is handled by Android DownloadManager and Android's package installer; the API below supplies the marketplace backend.

## Backend layout

- `backend/src/index.js`: Cloudflare Worker API.
- `backend/migrations/0001_init.sql`: D1 schema for apps, versions, ads, and events.
- `backend/wrangler.toml`: D1 + R2 bindings (replace the D1 ID before deploy).

## Deploy (Cloudflare)

1. Create a D1 database named `openapp-db`.
2. Create an R2 bucket named `openapp-apks`.
3. Replace `database_id` in `backend/wrangler.toml`.
4. From the `backend` folder run:
   `wrangler d1 migrations apply openapp-db --remote`
5. Set an admin secret: `wrangler secret put ADMIN_TOKEN`.
6. Deploy: `wrangler deploy`.
7. Upload each APK to R2 using a unique object key (example: `apps/com.example.app/1.apk`).
8. Create the app, version, and publish records using the admin API.

## API

- `GET /health`
- `GET /api/v1/apps?q=&category=&type=app|game&featured=1&limit=50`
- `GET /api/v1/ads?slot=home_top`
- `POST /api/v1/events` with `{ "type":"impression|click|download", "id":"..." }`
- `GET|HEAD /download/{app_id}/{version_id}` — APK response supports byte ranges for resumable clients.
- Admin endpoints require `Authorization: Bearer ADMIN_TOKEN`:
  - `GET /api/v1/admin/analytics` — ad CTR and 30-day app download totals.
  - `GET /api/v1/admin/ads` — campaign list and status.
  - `POST /api/v1/admin/apps`
  - `POST /api/v1/admin/versions`
  - `POST /api/v1/admin/ads`
  - `POST /api/v1/admin/publish`

App and version records are drafts until explicitly published. APK objects must be uploaded to R2 before publishing a version. Public download responses include APK MIME type, attachment filename, ETag, and byte-range headers.

## Important boundaries

This repository does not contain AppKhana's private source code or private APIs. The backend here is an independent implementation of marketplace patterns (catalog, campaigns, analytics, versioning, and resumable HTTP delivery), not a claim to reproduce its proprietary internals.

## Build Android

GitHub Actions builds `app-debug.apk` on push to `main` and manual dispatch. Install and test on a physical Android device before production use.
