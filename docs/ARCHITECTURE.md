# PugyoLink Architecture Overview

## 1. Explicit Runtime Modes (`APP_MODE`)

- **`APP_MODE=production` (Fail-Closed)**: Validates all required environment secrets (`APP_URL`, `API_URL`, `SESSION_SIGNING_SECRET`, `CSRF_SECRET`, `CRON_SECRET`, `SUPABASE_*`, `B2_*`) at boot. Aborts startup immediately if any secret is missing. Never falls back to local disk or preview auth.
- **`APP_MODE=preview` (Explicit Preview Mode)**: When Supabase or Backblaze B2 secrets are absent, uses an isolated `.pugyolink_data/preview/` adapter with signed `/api/preview-storage/*` presigned URL simulation so UI and upload/download flows can be exercised locally without cloud credentials.

---

## 2. Guest Session Security & Concurrent Rotation

- Guest cookies default to `HttpOnly; Secure; SameSite=Lax; Path=/` (signed HMAC envelope around a 256-bit opaque token).
- Only SHA-256 hashes are stored in `guest_sessions`.
- **Rotation & Concurrency**: Rotation occurs at most once every 5 minutes (`GUEST_ROTATION_COOLDOWN_SECONDS=300`) under a PostgreSQL `FOR UPDATE` row lock (`resolve_or_rotate_guest_session`). The previous hash shifts to `prev_token_hash` with a 30-second grace period (`GUEST_GRACE_SECONDS=30`), allowing concurrent in-flight browser requests to succeed without triggering secondary rotation or false revocations.
- **Replay Detection**: Presenting `prev_token_hash` after the 30-second grace window revokes the entire guest session (`compromised`), clears the cookie, and rejects the request with `401`.

---

## 3. Direct-to-B2 Upload Verification & Quota Reservations

1. `POST /api/uploads` acquires a per-owner advisory lock (`pg_advisory_xact_lock`) inside `reserve_upload_quota`, checking active storage (`pending + uploading + available`) and concurrent active uploads (`pending + uploading`) before reserving a `pending` row (`reserved_expires_at = now() + 2 hours`).
2. Server generates `uploads/{ownerType}/{ownerId}/{uuid}` storage keys (never accepting client paths) and sanitizes filenames (`basename`, control char stripping, length clamp).
3. Small files (`<= 5 MiB`) use presigned single `PutObject`; larger files use multipart `CreateMultipartUpload` + `UploadPart`.
4. `POST /api/uploads/:id/complete` reconciles directly with B2 `ListParts` (ignoring client-submitted part lists/ETags), completes multipart upload, and verifies exact `HeadObject` size before marking `available`. Invalid objects are deleted immediately.
5. `POST /api/uploads/:id/cancel` is retry-safe: it queues multipart abort + object deletion in `deletion_outbox` and immediately releases quota.

---

## 4. Atomic Download Authorization & Idempotency

- **Server-Authorization Semantics**: `download_count` tracks server-side download URL authorizations (`POST /api/downloads/:token/authorize`), one authorization per file download request.
- **Idempotency Replay**: `download_authorizations` stores an AES-256-GCM encrypted copy of the 60-second presigned `GetObject` URL keyed by `(share_id, file_id, idempotency_key)`. Retrying within 60 seconds returns the exact original URL without incrementing `download_count`. Retrying after `url_expires_at` returns `409 Conflict` (`AUTHORIZATION_EXPIRED`).
- **Download Content Safety**: Presigned `GetObject` URLs force `ResponseContentDisposition: attachment` and override active formats (`.html`, `.htm`, `.svg`, `.xml`, `.js`, etc.) to `ResponseContentType: application/octet-stream`.
