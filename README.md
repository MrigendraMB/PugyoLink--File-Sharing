# PugyoLink

PugyoLink is a secure, temporary file-sharing web application built with React, TypeScript, Tailwind CSS, Express, Supabase PostgreSQL & Auth (Google Sign-In), and Backblaze B2 private S3-compatible object storage. Users can upload files as guests (backed by signed `HttpOnly` rotating guest cookies) or sign in with Google OAuth to retain permanent ownership, bundle up to 25 files per share link, set automatic expiration windows (`24h`, `48h`, `7d`), enforce optional password protection and download limits, and revoke or monitor shares in real time.

## Tech Stack

- **Frontend (`frontend/src/`)**: React 19, TypeScript, Tailwind CSS v4, `@supabase/supabase-js` (PKCE OAuth), Lucide icons, Vite 6
- **Backend (`backend/src/`, `server.ts`)**: Node.js, Express 4, TypeScript (`tsx`), Zod validation, `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, `@supabase/supabase-js` (`service_role` server store)
- **Database (`supabase/migrations/`)**: Supabase PostgreSQL with strict Row Level Security (RLS), advisory-locked quota reservations, transactional download authorizations, and an idempotent deletion outbox
- **Object Storage**: Private Backblaze B2 bucket via S3-compatible direct browser presigned `PUT` / multipart `UploadPart` / `GET` URLs (zero large file payloads proxied through Express)

## Project Structure

```text
PugyoLink/
├── frontend/
│   ├── src/
│   │   ├── assets/          # Static imagery copied into dist/ on build
│   │   ├── components/      # UI views, modals, upload dropzones, share pages
│   │   ├── services/        # API client, B2 XHR uploader, AuthCoordinator, Supabase config
│   │   ├── App.tsx
│   │   ├── main.tsx
│   │   └── types.ts
│   └── tests/               # Frontend behavioral tests (AuthCoordinator, env validation)
├── backend/
│   ├── src/
│   │   ├── config/          # Fail-closed env loader, Supabase & B2 S3 client factories
│   │   ├── controllers/     # HTTP request/response handlers
│   │   ├── middleware/      # Auth/guest rotation, CSRF/Origin, security headers, rate limiter
│   │   ├── routes/          # Express route wiring + per-endpoint rate limits
│   │   ├── services/        # Upload, Share, Download, Auth, File, Cleanup, Preview & Supabase stores
│   │   ├── types/
│   │   ├── utils/           # Crypto (HMAC, AES-GCM, scrypt), filename sanitization, logger
│   │   └── validators/      # Zod request schemas
│   └── tests/               # Backend security, rollback, quota, rate-limiter, and migration tests
├── supabase/
│   └── migrations/
│       ├── 0001_initial_schema.sql
│       └── 0002_outbox_and_upload_hardening.sql
├── docs/
│   ├── ARCHITECTURE.md
│   ├── API.md
│   ├── DATABASE.md
│   └── DEPLOYMENT.md
├── server.ts                # Unified Express + Vite dev/prod entrypoint (port 3000)
├── vite.config.ts           # Vite build configuration + production VITE_SUPABASE_* guard
├── index.html
└── package.json
```

## Architecture & Upload/Download Flow

1. **Direct-to-Storage Uploads**:
   - Browser calls `POST /api/uploads` with `{ filename, sizeBytes, mimeType, expirationWindow }`.
   - Server verifies active storage quota and concurrent upload limits atomically via `reserve_upload_quota`, creates a server-generated storage key (`uploads/{ownerType}/{ownerId}/{uuid}`), and issues presigned Backblaze B2 `PutObject` (`<= 5 MiB`) or `CreateMultipartUpload` + `UploadPart` (`> 5 MiB`) URLs with signed `Content-Length` (`B2_SIGN_CONTENT_LENGTH=true`).
   - Browser uploads bytes directly to Backblaze B2 via XHR (tracking progress and ETag). If initialization fails mid-way, the server rolls back the multipart upload immediately or queues durable outbox retries (`deletion_outbox`).
   - Browser calls `POST /api/uploads/:id/complete`; server reconciles against B2 `ListParts` (deterministic part counts & sizes) and `HeadObject` size before atomically marking the file `available`.
2. **Supabase vs. Backblaze B2 Responsibilities**:
   - **Supabase PostgreSQL & Auth**: Google OAuth identity verification, guest session hashes, file metadata, quota reservations, share bundles, password hashes, idempotent download authorization records, and the deletion outbox.
   - **Backblaze B2**: Private encrypted-at-rest binary object storage with short-lived presigned upload/download URLs (`ResponseContentDisposition: attachment` and safe `Content-Type` overrides).
3. **Authentication & Guest Transfer**:
   - Anonymous visitors receive an `HttpOnly; SameSite=Lax` HMAC-signed guest cookie rotated atomically with a 30-second concurrency grace window.
   - Signing in with Google routes through `/auth/callback` using `AuthCoordinator` (synchronous `onAuthStateChange` token cache + single-flight `POST /api/auth/claim-guest`) to transfer guest files and shares without GoTrue lock contention.

## Local Development Setup

### Preview Mode (No Cloud Credentials Required)

```bash
npm install
npm run dev
```

Runs Express + Vite on `http://localhost:3000` in `APP_MODE=preview`, using an isolated `.pugyolink_data/preview/` store and signed `/api/preview-storage/*` presigned upload/download simulation.

### Production Mode

1. Copy `.env.example` to `.env` and fill in `APP_MODE=production`, cryptographic secrets (`SESSION_SIGNING_SECRET`, `CSRF_SECRET`, `CRON_SECRET`), Supabase (`SUPABASE_*` and public `VITE_SUPABASE_*`), and Backblaze B2 (`B2_*`) credentials. Never prefix `SUPABASE_SERVICE_ROLE_KEY` or `B2_*` with `VITE_`.
2. Apply migrations in order:
   - `supabase/migrations/0001_initial_schema.sql`
   - `supabase/migrations/0002_outbox_and_upload_hardening.sql`
3. Build and run:

```bash
npm run build
npm start
```

Note: `npm run build` with `APP_MODE=production` fails closed if `VITE_SUPABASE_URL` or `VITE_SUPABASE_ANON_KEY` is missing, malformed, or accidentally set to a `service_role` JWT.

## Testing & Verification

```bash
npm run lint          # TypeScript typecheck (tsc --noEmit)
npm run test:backend  # Backend API, security, quota, rollback, rate-limit, and SQL migration tests
npm run test:frontend # Frontend AuthCoordinator and Vite Supabase config validation tests
npm test              # Runs both backend and frontend test suites
npm run build         # Builds production bundle into dist/
```

## Documentation

- [Architecture Overview](docs/ARCHITECTURE.md)
- [REST API Reference](docs/API.md)
- [Database Schema & RLS](docs/DATABASE.md)
- [Deployment, B2 CORS & OAuth Setup Guide](docs/DEPLOYMENT.md)
