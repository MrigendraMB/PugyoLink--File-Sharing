# PugyoLink Production Deployment Guide

## 1. Environment Variables

Configure all required environment variables from `.env.example` before starting with `APP_MODE=production`:

- `APP_MODE=production`
- `NODE_ENV=production`
- `APP_URL=https://files.yourdomain.com`
- `API_URL=https://files.yourdomain.com`
- `SESSION_SIGNING_SECRET` (64+ hex chars)
- `CSRF_SECRET` (64+ hex chars)
- `CRON_SECRET` (64+ hex chars)
- `GUEST_COOKIE_CROSS_SITE=false` *(keep `false` for normal first-party deployments; uses `HttpOnly; Secure; SameSite=Lax; Path=/`)*
- `ENABLE_IN_PROCESS_CLEANUP=false` *(recommended in production; use an external scheduler calling `/api/internal/cleanup`)*
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` *(baked into frontend build via `npm run build`)*
- `B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET_NAME`, `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`

---

## 2. Supabase Database & Google OAuth Setup

1. **Apply SQL Migration**:
   Run `supabase/migrations/0001_initial_schema.sql` against your Supabase PostgreSQL project (`supabase db push` or Supabase SQL Editor).
2. **Verify RLS & RPC Grants**:
   Confirm all 8 tables have RLS enabled and none of the `SECURITY DEFINER` RPCs are executable by `anon` or `authenticated`.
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
   - After Google redirects back to `/auth/callback`, the frontend automatically invokes `POST /api/auth/claim-guest` so any uploads created while browsing as a guest transfer to the signed-in Google account.

---

## 3. Backblaze B2 Private Bucket & CORS Configuration

1. Create a **Private** Backblaze B2 bucket (never public).
2. Create an Application Key scoped solely to that bucket (`readFiles`, `writeFiles`, `deleteFiles`, `listBuckets`).
3. Configure B2 S3-compatible Bucket CORS rules allowing direct browser `PUT` / `GET` / `HEAD` from your `APP_URL` and exposing `ETag`:

```json
[
  {
    "corsRuleName": "pugyolink-browser-direct-uploads",
    "allowedOrigins": ["https://files.yourdomain.com", "http://localhost:3000"],
    "allowedOperations": ["s3_put", "s3_get", "s3_head"],
    "allowedHeaders": ["content-type", "authorization", "x-amz-date", "x-amz-content-sha256"],
    "exposeHeaders": ["ETag"],
    "maxAgeSeconds": 3600
  }
]
```

4. **AWS SDK v3 Checksum Compatibility Note**:
   `server/src/config/storage.ts` configures `S3Client` with:
   - `forcePathStyle: true`
   - `requestChecksumCalculation: "WHEN_REQUIRED"`
   - `responseChecksumValidation: "WHEN_REQUIRED"`
   This is required for `@aws-sdk/client-s3 >= 3.729.0` with Backblaze B2 so presigned browser `PUT` / `UploadPart` requests do not include uncomputed default CRC32 checksum headers.

---

## 4. Production Cleanup Scheduler

Keep `ENABLE_IN_PROCESS_CLEANUP=false` in multi-instance/Cloud Run deployments and invoke the cleanup endpoint every 5 minutes via Cloud Scheduler, GitHub Actions cron, or `cron`:

```bash
curl -fsS -X POST https://files.yourdomain.com/api/internal/cleanup \
  -H "Authorization: Bearer ${CRON_SECRET}" \
  -H "Content-Type: application/json" \
  -d '{"batchSize": 50}'
```

---

## 5. Live Supabase + Backblaze B2 Verification Runbook

After deploying staging credentials:
1. Verify `GET /api/health` returns `appMode: "production"`, `supabaseConfigured: true`, `b2Configured: true`.
2. Run a small (`< 5 MiB`) and large (`> 5 MiB` multipart) browser upload to confirm B2 CORS + `ETag` exposure + `ListParts` + `HeadObject` succeed.
3. Verify an active `.html` or `.svg` download returns `Content-Disposition: attachment` and `Content-Type: application/octet-stream`.
4. Trigger `POST /api/internal/cleanup` after expiry/deletion and confirm `deletion_outbox` rows move to `completed` and objects disappear from the B2 bucket.
