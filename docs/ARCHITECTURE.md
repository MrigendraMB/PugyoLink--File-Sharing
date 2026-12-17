# PugyoLink Architecture Overview

## 1. Explicit Runtime Modes (`APP_MODE`)

- **`APP_MODE=production` (Fail-Closed)**: Validates all required server and browser environment variables (`APP_URL`, `API_URL`, `SESSION_SIGNING_SECRET`, `CSRF_SECRET`, `CRON_SECRET`, `SUPABASE_*`, `VITE_SUPABASE_*`, `B2_*`) at server boot and Vite build time (`vite.config.ts`). Aborts immediately if any required variable is missing or if a `service_role` JWT is supplied as `VITE_SUPABASE_ANON_KEY`.
- **`APP_MODE=preview` (Explicit Preview Mode)**: When Supabase or Backblaze B2 secrets are absent, uses an isolated `.pugyolink_data/preview/` adapter with signed `/api/preview-storage/*` presigned URL simulation (including signed `expectedSizeBytes` enforcement on `PUT`) so UI and upload/download flows run locally without cloud credentials.

---

## 2. Guest Session Security & Google OAuth Coordination

- Guest cookies default to `HttpOnly; Secure; SameSite=Lax; Path=/` (signed HMAC envelope around a 256-bit opaque token).
- Only SHA-256 hashes are stored in `guest_sessions`.
- **Rotation & Concurrency**: Rotation occurs at most once every 5 minutes (`GUEST_ROTATION_COOLDOWN_SECONDS=300`) under a PostgreSQL `FOR UPDATE` row lock (`resolve_or_rotate_guest_session`). The previous hash shifts to `prev_token_hash` with a 30-second grace period (`GUEST_GRACE_SECONDS=30`), allowing concurrent in-flight browser requests to succeed without triggering secondary rotation or false revocations.
- **Replay Detection**: Presenting `prev_token_hash` after the 30-second grace window revokes the entire guest session (`compromised`), clears the cookie, and rejects the request with `401`.
- **Frontend OAuth Coordination (`frontend/src/services/authCoordinator.ts`)**:
  - `onAuthStateChange` callbacks remain strictly synchronous (updating only an in-memory access token cache) and never re-enter `supabase.auth.getSession()`, preventing GoTrue lock deadlocks.
  - Guest ownership transfer (`POST /api/auth/claim-guest`) is serialized through a single-flight async queue, marks completion only on success (allowing safe retry after transient failures), and resets cleanly on sign-out or account switching.

---

## 3. Direct-to-B2 Upload Verification, Rollback & Quota Reservations

1. `POST /api/uploads` acquires a per-owner advisory lock (`pg_advisory_xact_lock`) inside `reserve_upload_quota`, checking active storage (`pending + uploading + available`) and concurrent active uploads (`pending + uploading`) before reserving a `pending` row (`reserved_expires_at = now() + 2 hours`).
2. Server generates `uploads/{ownerType}/{ownerId}/{uuid}` storage keys (never accepting client paths) and sanitizes filenames (`basename`, control char stripping, length clamp).
3. Small files (`<= 5 MiB`) use presigned single `PutObject`; larger files use deterministic 5 MiB+ multipart `CreateMultipartUpload` + `UploadPart`. Presigned `PutObject` and `UploadPart` URLs sign `Content-Length` when `B2_SIGN_CONTENT_LENGTH=true` (default).
4. **Init Failure Rollback**: If multipart initialization fails after `CreateMultipartUpload` succeeds, `UploadService` immediately calls `abortMultipartUpload`. If that abort also fails (e.g., transient B2 outage), it calls `queue_file_deletion(fileId, uploadId)` to transition the file to `deletion_pending` (releasing quota immediately) and enqueue retryable `'multipart'` + `'object'` jobs in `deletion_outbox`.
5. `POST /api/uploads/:id/complete` verifies `reserved_expires_at` has not expired, reconciles directly with B2 `ListParts` (enforcing exact part count, contiguous numbering `1..totalParts`, and deterministic per-part byte sizes), completes multipart upload, verifies exact `HeadObject` size, and transitions the row atomically via `mark_file_available_if_active` (preventing races with concurrent `cancelUpload` or reaping).
6. `POST /api/uploads/:id/cancel` and outbox cleanup ensure `files.upload_status` stays `'deletion_pending'` until BOTH `'multipart'` and `'object'` outbox jobs complete (`complete_deletion_outbox_item`).

---

## 4. Rate Limiting & Abuse Protection

- `backend/src/middleware/rate-limit.middleware.ts` exposes a `RateLimiter` abstraction applied across auth, upload, file, share, download, and internal cleanup routes:
  - **Distributed Store (`UpstashRedisRateLimiter`)**: Active when `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are configured; uses atomic Redis pipelines with fail-safe fallback to the in-memory limiter if Redis errors.
  - **Bounded In-Memory Store (`InMemoryRateLimiter`)**: Periodic + opportunistic TTL expiration pruning (`cleanupIntervalMs`) and bounded LRU eviction (`maxBuckets=10,000`). **Note**: When running without Redis, limits and brute-force backoff state are per-process/single-instance.

---

## 5. Atomic Download Authorization & Idempotency

- **Server-Authorization Semantics**: `download_count` tracks server-side download URL authorizations (`POST /api/downloads/:token/authorize`), one authorization per file download request.
- **Idempotency Replay**: `download_authorizations` stores an AES-256-GCM encrypted copy of the 60-second presigned `GetObject` URL keyed by `(share_id, file_id, idempotency_key)`. Retrying within 60 seconds returns the exact original URL without incrementing `download_count`. Retrying after `url_expires_at` returns `409 Conflict` (`AUTHORIZATION_EXPIRED`).
- **Download Content Safety**: Presigned `GetObject` URLs force `ResponseContentDisposition: attachment` and override active formats (`.html`, `.htm`, `.svg`, `.xml`, `.js`, etc.) to `ResponseContentType: application/octet-stream`.
