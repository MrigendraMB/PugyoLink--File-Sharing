# PugyoLink Production Deployment Guide

## 1. Environment Variables

Configure all required environment variables from `.env.example` before building and starting with `APP_MODE=production`:

- `APP_MODE=production`
- `NODE_ENV=production`
- `APP_URL=https://files.yourdomain.com`
- `API_URL=https://files.yourdomain.com`
- `SESSION_SIGNING_SECRET` (64+ hex chars)
- `CSRF_SECRET` (64+ hex chars)
- `CRON_SECRET` (64+ hex chars)
- `GUEST_COOKIE_CROSS_SITE=false` *(keep `false` for normal first-party deployments; uses `HttpOnly; Secure; SameSite=Lax; Path=/`)*
- `ENABLE_IN_PROCESS_CLEANUP=false` *(recommended in production; use an external scheduler calling `/api/internal/cleanup`)*
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` *(server-only; NEVER prefix `SUPABASE_SERVICE_ROLE_KEY` with `VITE_`)*
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` *(public browser config baked into `dist/` during `npm run build`; production builds fail closed if missing, invalid, or set to a `service_role` key)*
- `B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET_NAME`, `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`
- `B2_SIGN_CONTENT_LENGTH=true` *(signs `Content-Length` on presigned `PutObject` and `UploadPart` URLs; set `false` only as an emergency fallback if a custom S3 proxy alters `Content-Length`)*
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` *(optional but recommended for multi-instance deployments; if omitted, rate limiting and password brute-force backoff operate per instance in memory)*

---

## 2. Supabase Database & Google OAuth Setup

1. **Apply SQL Migrations in Order**:
   - Run `supabase/migrations/0001_initial_schema.sql`
   - Run `supabase/migrations/0002_outbox_and_upload_hardening.sql`
   - Run `supabase/migrations/0003_grant_service_role_table_privileges.sql`
   - Run `supabase/migrations/0004_fix_authorize_share_download_ambiguity.sql`
   Apply via `supabase db push` or the Supabase SQL Editor.
2. **Verify RLS & RPC Grants**:
   Confirm all 8 tables have RLS enabled and none of the `SECURITY DEFINER` RPCs (including `complete_deletion_outbox_item` and `mark_file_available_if_active`) are executable by `anon` or `authenticated`.
3. **Configure Google OAuth**:
   - In **Google Cloud Console -> Credentials**, create a Web Application OAuth 2.0 Client:
     - Authorized JavaScript Origins: `http://localhost:3000` (local) and `https://files.yourdomain.com` (prod).
     - Authorized Redirect URI: `https://<SUPABASE_PROJECT_REF>.supabase.co/auth/v1/callback`.
   - In **Supabase Dashboard -> Authentication -> Providers -> Google**, enable Google and paste your Google Client ID and Client Secret.
   - In **Supabase Dashboard -> Authentication -> URL Configuration**:
     - Site URL: `https://files.yourdomain.com`
     - Additional Redirect URLs:
       - `http://localhost:3000/**`
       - `https://files.yourdomain.com/**`
   - After Google redirects back to `/auth/callback`, `AuthCoordinator` updates the session token synchronously and invokes `POST /api/auth/claim-guest` (idempotently) so guest uploads transfer to the signed-in Google account.

---

## 3. Backblaze B2 Private Bucket & CORS Configuration

1. Create a **Private** Backblaze B2 bucket (never public).
2. Create an Application Key scoped solely to that bucket (`readFiles`, `writeFiles`, `deleteFiles`, `listBuckets`).
3. Configure B2 S3-compatible Bucket CORS rules allowing direct browser `PUT` / `GET` / `HEAD` from your `APP_URL`, allowing `content-length` alongside `content-type` / `x-amz-*`, and exposing `ETag`:

```json
[
  {
    "corsRuleName": "pugyolink-browser-direct-uploads",
    "allowedOrigins": ["https://files.yourdomain.com", "http://localhost:3000"],
    "allowedOperations": ["s3_put", "s3_get", "s3_head"],
    "allowedHeaders": [
      "content-type",
      "content-length",
      "authorization",
      "x-amz-date",
      "x-amz-content-sha256"
    ],
    "exposeHeaders": ["ETag"],
    "maxAgeSeconds": 3600
  }
]
```

4. **AWS SDK v3 Checksum & Content-Length Signing Verification**:
   `backend/src/config/storage.ts` configures `S3Client` with:
   - `forcePathStyle: true`
   - `requestChecksumCalculation: "WHEN_REQUIRED"`
   - `responseChecksumValidation: "WHEN_REQUIRED"`
   `backend/src/services/b2-storage.service.ts` passes `ContentLength` to `PutObjectCommand` and `UploadPartCommand` when `B2_SIGN_CONTENT_LENGTH=true` (producing `X-Amz-SignedHeaders=content-length;host`).
   - **Live B2 Verification Required**: Before enabling in production traffic, test both a single `PUT` (`<= 5 MiB`) and a multipart `UploadPart` (`> 5 MiB`) from a real browser against your Backblaze B2 bucket to verify B2 accepts `content-length` in `X-Amz-SignedHeaders` with your bucket's CORS rule. If any B2 S3 proxy incompatibility is observed, temporarily set `B2_SIGN_CONTENT_LENGTH=false` (server `HeadObject` and `ListParts` still validate final sizes).

---

## 4. Production Cleanup Scheduler

When `ENABLE_IN_PROCESS_CLEANUP=false`, automated cleanup is **not active** until you configure an external scheduler (e.g., Cloud Scheduler, GitHub Actions cron, or `cron`) to invoke the cleanup endpoint:

```bash
curl -fsS -X POST https://files.yourdomain.com/api/internal/cleanup \
  -H "Authorization: Bearer ${CRON_SECRET}" \
  -H "Content-Type: application/json" \
  -d '{"batchSize": 50}'
```

---

## 5. Live Supabase + Backblaze B2 Verification Runbook

After deploying staging credentials:
1. Verify `GET /api/health` returns `appMode: "production"`, `supabaseConfigured: true`, `frontendSupabaseConfigured: true`, `b2Configured: true`, `b2SignContentLength: true`, and `rateLimiterBackend: "redis_rest"` (if Upstash Redis is configured).
2. Run a small (`< 5 MiB`) and large (`> 5 MiB` multipart) browser upload to confirm B2 CORS + signed `content-length` + `ETag` exposure + `ListParts` + `HeadObject` succeed.
3. Verify an active `.html` or `.svg` download returns `Content-Disposition: attachment` and `Content-Type: application/octet-stream`.
4. Trigger `POST /api/internal/cleanup` after expiry/deletion and confirm `deletion_outbox` rows move to `completed` and objects disappear from the B2 bucket.
5. Verify Google OAuth login from guest mode transfers guest uploads into the authenticated account on `/auth/callback`.
