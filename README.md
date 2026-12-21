# PugyoLink

> **Send it. It's there.** — Temporary, private file sharing with direct-to-cloud uploads, expiring links, password protection, and download limits.

**[Live Demo](https://pugyolink-file-sharing.onrender.com)** · [Features](#key-features) · [Architecture](#architecture) · [Getting Started](#getting-started) · [How It Works](#how-it-works) · [API Overview](#api-overview) · [Security](#security)

PugyoLink is a full-stack file-sharing web app built for fast, temporary, and private transfers. Anyone can drop files and generate a shareable link immediately as a guest—or sign in with Google to keep managing their transfers.

Unlike traditional upload apps that stream large files through the web server, PugyoLink sends file bytes **directly from the browser to a private Backblaze B2 bucket** using short-lived presigned URLs, while the Express API and Supabase PostgreSQL enforce quotas, ownership, expiration, passwords, download limits, and reliable cleanup.

---

## Screenshots

> **Placeholder:** Replace these entries with real screenshots under `docs/screenshots/` before publishing.

| Landing & Upload | Share & Download | Owner Dashboard |
|---|---|---|
| *Placeholder: `docs/screenshots/landing-upload.png`* | *Placeholder: `docs/screenshots/share-download.png`* | *Placeholder: `docs/screenshots/dashboard.png`* |

---

## Key Features

- **Guest & Google Sign-In**: Start uploading immediately without creating an account, or sign in with Google OAuth to claim and manage your guest uploads.
- **Direct-to-Cloud Uploads**: Transfers go straight from the browser to private Backblaze B2 storage, supporting both small single-part uploads and large multipart uploads with progress tracking.
- **Flexible Share Controls**: Bundle up to 25 files per link with automatic expiration (`24h`, `48h`, `7d`), optional password protection, download limits, QR codes, and instant revocation.
- **Reliable Download Limits**: Concurrent and duplicate requests are handled atomically so rapid clicks or retries never over-count downloads.
- **Automatic Cleanup**: Failed uploads, expired links, and deleted files are queued in a retryable deletion outbox so orphaned storage objects are removed reliably.
- **Zero-Config Local Preview**: Run locally without any cloud credentials using an isolated preview store and simulated presigned storage endpoints.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript, Tailwind CSS v4, Vite 8, `@supabase/supabase-js`, `lucide-react`, `qrcode` |
| **Backend** | Node.js, Express 4, TypeScript (`tsx`), Zod, AWS SDK v3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) |
| **Auth & Database** | Supabase Auth (Google OAuth PKCE), Supabase PostgreSQL (Row Level Security + RPC functions) |
| **Object Storage** | Backblaze B2 (private S3-compatible bucket) |
| **Rate Limiting** | Bounded in-memory limiter, with optional distributed Upstash Redis REST support |

---

## Architecture

The browser interacts directly with Backblaze B2 for file bytes while the Express backend coordinates authentication, metadata, quotas, and access control through Supabase.

```mermaid
flowchart LR
    Browser["React SPA (Browser)"]
    Express["Express API Server"]
    SupaAuth["Supabase Auth (Google OAuth)"]
    SupaDB["Supabase PostgreSQL (RLS + RPCs)"]
    B2["Backblaze B2 (Private S3 Bucket)"]
    Redis["Upstash Redis REST (Optional)"]

    Browser <-->|"HTTPS JSON + Session Auth"| Express
    Browser <-->|"PKCE OAuth"| SupaAuth
    Browser -->|"Presigned PUT / UploadPart (Direct Bytes)"| B2
    B2 -->|"Presigned GET Attachment (Direct Bytes)"| Browser
    Express -->|"Verify JWT"| SupaAuth
    Express <-->|"Database Queries & RPCs"| SupaDB
    Express -->|"Multipart, Verification, Cleanup & Presigning"| B2
    Express <-.->|"Rate Limit & Backoff Counters"| Redis
```

For deeper architectural details, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and **npm**
- *(Optional for local preview; required for production)*:
  - A **Supabase** project (PostgreSQL + Google OAuth)
  - A **Backblaze B2** private bucket with an S3-compatible application key
  - *(Optional)* An **Upstash Redis** REST database for multi-instance rate limiting

### Installation & Local Preview

Run PugyoLink locally with no cloud credentials required:

```bash
git clone https://github.com/MrigendraMB/PugyoLink--File-Sharing.git
cd PugyoLink--File-Sharing
npm install
npm run dev
```

This starts Express and Vite on `http://localhost:3000` in `APP_MODE=preview`, using an isolated local `.pugyolink_data/preview/` store and simulated upload/download endpoints.

### Environment Variables

To connect real Supabase and Backblaze B2 services, copy the template and fill in your credentials:

```bash
cp .env.example .env
```

- **Server-only secrets** (Supabase service role key, Backblaze B2 keys, signing/CSRF/cron secrets, Redis token) must stay on the backend and must never be prefixed with `VITE_`.
- **Frontend public config** (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) is embedded into the client bundle at build time for Google OAuth.
- See [`.env.example`](.env.example) for the complete list of variables and safe placeholder values.

### Cloud-Backed Local Development

1. Apply all migrations in `supabase/migrations/` in order (`0001` through `0004`) via `supabase db push` or the Supabase SQL Editor.
2. Configure Backblaze B2 bucket CORS rules allowing `PUT`, `GET`, and `HEAD` from `http://localhost:3000` (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).
3. Populate your Supabase and Backblaze B2 variables in `.env` and run `npm run dev`.

### Testing & Verification

```bash
npm run lint          # TypeScript typecheck (tsc --noEmit)
npm run test:backend  # Backend unit & integration tests (tsx --test)
npm run test:frontend # Frontend coordinator & config validation tests (tsx --test)
npm test              # Runs both backend and frontend test suites
npm run build         # Builds production client bundle into dist/
```

---

## How It Works

### 1. Authentication & Guest Transfer
- Anonymous visitors receive a signed, `HttpOnly` rotating guest session cookie so they can upload and manage temporary transfers right away.
- Signing in with Google uses Supabase PKCE OAuth. `AuthCoordinator` (`frontend/src/services/authCoordinator.ts`) caches the session token synchronously and invokes a single-flight transfer endpoint (`POST /api/auth/claim-guest`) so guest files and share links move seamlessly into the signed-in account.

### 2. Direct-to-B2 Upload Flow
1. The browser calls `POST /api/uploads` with file metadata and the chosen expiration window.
2. The backend atomically checks storage quotas and active upload concurrency via PostgreSQL, creates a server-generated object key, and returns short-lived presigned upload URLs (`PutObject` for files up to 5 MiB; S3 multipart `UploadPart` for larger files).
3. The browser uploads file bytes directly to Backblaze B2 via XHR with live progress tracking.
4. On completion, the browser notifies `POST /api/uploads/:id/complete`. The server verifies uploaded parts (`ListParts`) and final object size (`HeadObject`) against the reserved size before marking the file available.

### 3. Download Authorization & Idempotency
1. Public share metadata is loaded from `GET /api/shares/:token` (share tokens are stored only as cryptographic hashes).
2. Password-protected shares verify the password through `POST /api/shares/:token/verify-password` and issue a short-lived unlock token.
3. Clicking **Download** goes through `DownloadCoordinator` (`frontend/src/services/downloadCoordinator.ts`), which blocks rapid duplicate clicks while a request is in flight and reuses the same `Idempotency-Key` when retrying a failed attempt.
4. `POST /api/downloads/:token/authorize` runs a transactional PostgreSQL RPC that enforces revocation, expiry, password verification, and download limits before returning a short-lived (60s) presigned download URL.

---

## Security

- **Private Storage Only**: Files live in a private Backblaze B2 bucket and are only accessible via short-lived presigned URLs (15 min upload, 60s download).
- **Database Access Controls**: All 8 PostgreSQL tables enable Row Level Security (RLS), and `SECURITY DEFINER` RPC functions restrict execution to the backend service role.
- **Safe Downloads**: Presigned download URLs force `Content-Disposition: attachment` with sanitized filenames and coerce active web content types (e.g., HTML, SVG, JS) to `application/octet-stream`.
- **Fail-Closed Production Configuration**: Production startup aborts if required secrets are missing, and production Vite builds fail if client Supabase variables are invalid or accidentally set to a privileged key.
- **Abuse & Request Protections**: Enforces Origin/CSRF checks on cookie-authenticated mutations, rate limiting, and exponential backoff on repeated failed password attempts.
- **Log Redaction**: Application logging automatically redacts tokens, bearer headers, signatures, cookies, and URLs.

For vulnerability reporting guidelines, see [SECURITY.md](SECURITY.md).

---

## Project Structure

```text
PugyoLink--File-Sharing/
├── backend/
│   ├── src/
│   │   ├── config/          # Environment loader, Supabase & B2 S3 client factories
│   │   ├── controllers/     # Express route controllers
│   │   ├── middleware/      # Auth/guest sessions, CSRF/Origin, security headers, rate limiter
│   │   ├── routes/          # Route definitions & per-endpoint rate limits
│   │   ├── services/        # Upload, Share, Download, Auth, File, Cleanup, Preview & Supabase stores
│   │   ├── types/           # Shared backend TypeScript interfaces
│   │   ├── utils/           # Crypto helpers, filename sanitization, redacted logger
│   │   └── validators/      # Zod request schemas
│   └── tests/               # Backend security, rollback, quota, rate-limit & migration tests
├── frontend/
│   ├── src/
│   │   ├── assets/          # Static imagery copied into dist/ on build
│   │   ├── components/      # Shared UI components, modals, icons, QR preview
│   │   ├── pages/           # Landing, UploadExperience, Download, Dashboard pages
│   │   ├── services/        # API client, AuthCoordinator, DownloadCoordinator, Supabase config
│   │   ├── utils/           # Formatting helpers
│   │   ├── App.tsx
│   │   ├── index.css
│   │   ├── main.tsx
│   │   └── types.ts
│   └── tests/               # Frontend coordinator & config validation tests
├── public/
│   └── favicon.svg          # PugyoLink SVG favicon
├── supabase/
│   └── migrations/          # Incremental SQL schema, hardening, grants & RPC fixes
├── docs/                    # Architecture, API, Database & Deployment docs
├── server.ts                # Unified Express + Vite dev/prod entrypoint
├── vite.config.ts           # Vite config + production Supabase env guard
├── index.html
├── .env.example
└── package.json
```

---

## API Overview

| Group | Method & Path | Access | Purpose |
|---|---|---|---|
| **Health** | `GET /api/health` | Public | Runtime mode, config flags, and rate-limiter status |
| **Auth** | `POST /api/auth/guest` | Public | Create guest session cookie |
| **Auth** | `DELETE /api/auth/guest` | Guest Cookie | Revoke guest session and clear cookie |
| **Auth** | `GET /api/auth/me` | Guest / User | Current identity, profile, and quota usage |
| **Auth** | `PATCH /api/auth/profile` | User JWT | Update display name and default share preferences |
| **Auth** | `POST /api/auth/claim-guest` | User JWT | Transfer guest files and shares to signed-in user |
| **Auth** | `DELETE /api/auth/account` | User JWT | Queue file deletion and delete account |
| **Uploads** | `POST /api/uploads` | Guest / User | Reserve quota and issue presigned upload URLs |
| **Uploads** | `POST /api/uploads/:id/parts` | Guest / User | Sign additional multipart part URLs |
| **Uploads** | `POST /api/uploads/:id/complete` | Guest / User | Verify uploaded object and mark file available |
| **Uploads** | `POST /api/uploads/:id/cancel` | Guest / User | Abort upload, release quota, and queue cleanup |
| **Uploads** | `GET /api/uploads/:id/status` | Guest / User | Check upload reservation status |
| **Files** | `GET /api/files` | Guest / User | List owner's files |
| **Files** | `GET /api/files/:id` | Guest / User | Get file metadata |
| **Files** | `PATCH /api/files/:id` | Guest / User | Update file metadata |
| **Files** | `DELETE /api/files/:id` | Guest / User | Queue file for deletion |
| **Shares** | `POST /api/shares` | Guest / User | Create share link with expiry, password, and limit |
| **Shares** | `GET /api/shares` | Guest / User | List owner's share links |
| **Shares** | `GET /api/shares/:token` | Public | Load public share metadata |
| **Shares** | `POST /api/shares/:token/verify-password` | Public | Verify password and issue unlock token |
| **Shares** | `PATCH /api/shares/:id` | Guest / User | Update expiration, password, or download limit |
| **Shares** | `POST /api/shares/:id/revoke` | Guest / User | Immediately revoke share link |
| **Shares** | `GET /api/shares/:id/stats` | Guest / User | View download count and audit events |
| **Downloads** | `POST /api/downloads/:token/authorize` | Public + `Idempotency-Key` | Authorize download and return presigned B2 `GET` URL |
| **Internal** | `POST /api/internal/cleanup` | `Bearer CRON_SECRET` | Reap expired resources and drain deletion outbox |

See [docs/API.md](docs/API.md) for request and response schemas.

---

## Database Overview

Schema and transactional RPCs live in `supabase/migrations/`:

1. [`0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql): Core tables (`profiles`, `guest_sessions`, `files`, `share_links`, `share_link_files`, `download_authorizations`, `download_events`, `deletion_outbox`), RLS policies, and core `SECURITY DEFINER` RPCs.
2. [`0002_outbox_and_upload_hardening.sql`](supabase/migrations/0002_outbox_and_upload_hardening.sql): Multipart abort recovery hardening and atomic completion RPCs.
3. [`0003_grant_service_role_table_privileges.sql`](supabase/migrations/0003_grant_service_role_table_privileges.sql): Grants `service_role` table, sequence, and default privileges in `public`.
4. [`0004_fix_authorize_share_download_ambiguity.sql`](supabase/migrations/0004_fix_authorize_share_download_ambiguity.sql): Qualifies `share_links.download_count` inside `authorize_share_download` to prevent PL/pgSQL ambiguity.

See [docs/DATABASE.md](docs/DATABASE.md) for full table and RPC documentation.

---

## Production Deployment

1. Configure all required production variables from [`.env.example`](.env.example) with `APP_MODE=production` and `NODE_ENV=production`.
2. Apply migrations `0001`–`0004` in Supabase and set Google OAuth redirect URLs.
3. Configure Backblaze B2 private bucket CORS rules for your production origin (`PUT`, `GET`, `HEAD`, exposing `ETag`).
4. Run `npm run build` followed by `npm start`.
5. Schedule an external cron job to trigger `POST /api/internal/cleanup` with your `CRON_SECRET` bearer token.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the complete deployment runbook.

---

## Known Limitations

- **Local Preview Upload Size**: In `APP_MODE=preview` without B2 configured, the local preview upload endpoint is capped at `256mb`; production direct-to-B2 uploads support up to `MAX_FILE_SIZE_BYTES` (2 GiB default) via multipart uploads.
- **In-Memory Rate Limiting Fallback**: Without Upstash Redis configured, rate limits and password backoffs operate per server instance.
- **External Cleanup Trigger**: With `ENABLE_IN_PROCESS_CLEANUP=false`, expiration reaping and outbox retries depend on an external scheduler calling the cleanup endpoint.

---

## Future Improvements

- End-to-end Playwright test suite covering guest uploads, Google OAuth transfer, and B2 downloads.
- Resumable multipart uploads with client-side part retry and recovery.
- Optional malware-scanning webhook before marking uploaded objects available.
- Route-level code splitting to reduce the main Vite client bundle size below 500 kB.

---

## Contributing, Security & Changelog

- [CONTRIBUTING.md](CONTRIBUTING.md) — permission policy and authorized contributor guidelines
- [SECURITY.md](SECURITY.md) — private vulnerability reporting policy
- [CHANGELOG.md](CHANGELOG.md) — release history

---

## License & Copyright

Copyright © 2026 Mrigendra Man Baidhya. All rights reserved.

This repository is provided for portfolio and educational review purposes only.

No permission is granted to copy, modify, redistribute, publish, or use this source code, in whole or in part, for personal or commercial projects without prior written permission from the copyright holder.

Viewing this repository does not grant any license or ownership rights to its contents. See [LICENSE](LICENSE) for details.
