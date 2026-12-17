# PugyoLink REST API Reference

All API routes are served under `/api`. State-changing cookie-authenticated requests enforce `Origin`/`Referer` validation against `APP_URL`/`API_URL` and require `X-Pugyo-CSRF: 1` (or `X-Requested-With: XMLHttpRequest`).

Sensitive endpoints emit `Cache-Control: no-store, no-cache, must-revalidate, private`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` on share/download paths.

---

## Health & Session Authentication

### `GET /api/health`
Returns `{ ok, appMode, supabaseConfigured, frontendSupabaseConfigured, b2Configured, b2SignContentLength, rateLimiterBackend }`.

### `POST /api/auth/guest`
Creates a cryptographically random guest session, persists its SHA-256 hash in `guest_sessions`, and sets the signed `HttpOnly; Secure; SameSite=Lax; Path=/` `pugyo_guest` cookie.

### `DELETE /api/auth/guest`
Revokes the active guest session in PostgreSQL and clears the `pugyo_guest` cookie.

### `GET /api/auth/me`
Returns the current resolved identity (`user`, `guest`, or unauthenticated), `googleOAuthEnabled`, `frontendSupabaseConfigured`, active profile preferences (if signed in), and server-enforced quotas.

### `PATCH /api/auth/profile` *(User Bearer JWT required)*
Updates `displayName`, `email`, `defaultExpiration` (`24h | 48h | 7d`), or `defaultDownloadLimit`.

### `POST /api/auth/claim-guest` *(User Bearer JWT required)*
Atomically transfers any `files` and `share_links` owned by the verified `pugyo_guest` cookie to the signed-in `auth.users` account, revokes the guest session, and clears the guest cookie.

### `DELETE /api/auth/account` *(User Bearer JWT required)*
Queues all non-deleted user files into `deletion_outbox`, removes user ownership rows, and deletes the Supabase user.

---

## Direct-to-B2 Upload Lifecycle

### `POST /api/uploads` *(User or Guest)*
Atomically reserves storage quota and upload concurrency slots in PostgreSQL (`reserve_upload_quota`), generates a server-side UUID storage key, and returns either:
- **Single-part (`sizeBytes <= 5 MiB`)**: `{ fileId, strategy: "single", putUrl, contentType }`
- **Multipart (`sizeBytes > 5 MiB`)**: `{ fileId, strategy: "multipart", partSizeBytes, totalParts, presignedUrls }`

### `POST /api/uploads/:id/parts` *(Owner)*
Signs additional presigned `UploadPart` URLs for valid part numbers `1..totalParts`.

### `POST /api/uploads/:id/complete` *(Owner)*
Reconciles multipart chunks directly against Backblaze B2 `ListParts`, completes the multipart upload, verifies exact object presence and size via `HeadObject`, and transitions the file to `available`. Mismatched or oversized objects are deleted and marked `failed`.

### `POST /api/uploads/:id/cancel` *(Owner, Retry-Safe)*
Queues multipart abort + object deletion into `deletion_outbox` and releases reserved quota immediately.

### `GET /api/uploads/:id/status` *(Owner)*
Returns sanitized file metadata and upload status.

---

## File Management

### `GET /api/files` *(Owner)*
Lists non-deleted files owned by the caller (never exposes `storageKey`).

### `GET /api/files/:id` *(Owner)*
Returns metadata for a single owned file.

### `PATCH /api/files/:id` *(Owner)*
Updates sanitized `originalFilename` or extends `expirationWindow`.

### `DELETE /api/files/:id` *(Owner)*
Atomically marks the file `deletion_pending`, revokes all linked share links, and enqueues object deletion in `deletion_outbox`.

---

## Share Links & Downloads

### `POST /api/shares` *(Owner)*
Creates a multi-file share bundle from available owned files. Mints a 256-bit CSPRNG token (`shareToken`), stores only `token_hash` (SHA-256) and `token_prefix`, hashes optional `password` with salted `scrypt`, and returns `{ share, shareToken, shareUrl }` once.

### `GET /api/shares` *(Owner)*
Lists shares owned by the caller.

### `GET /api/shares/:token` *(Public)*
Resolves public share metadata (`status`, `hasPassword`, `expiresAt`, `downloads`, `downloadLimit`, `files`). Revoked or expired shares omit `files`.

### `POST /api/shares/:token/verify-password` *(Public, Brute-Force Protected)*
Verifies `password` against `scrypt` hash and returns a short-lived HMAC-signed `unlockToken` (5 minutes). Applies exponential `429 RATE_LIMITED` lockout after 5 consecutive failures.

### `PATCH /api/shares/:id` *(Owner)*
Updates `expirationWindow`, `password`, `maxDownloads`, or sets `regenerateToken: true` to mint a fresh `shareToken`.

### `POST /api/shares/:id/revoke` *(Owner)*
Revokes (`{ restore: false }`) or restores (`{ restore: true }`) a share link.

### `GET /api/shares/:id/stats` *(Owner)*
Returns `downloadCount`, `maxDownloads`, and recent `download_events`.

### `POST /api/downloads/:token/authorize` *(Public, Idempotent)*
Requires header `Idempotency-Key` (8–128 chars) and `X-Share-Unlock-Token` if password-protected. Body: `{ fileId }`.
- Atomically validates revocation, share expiry, file availability, password unlock, idempotency cache, and `maxDownloads`.
- Returns `{ downloadUrl, expiresAt, downloadCount, maxDownloads, reused, authorizationSemantics: "server_authorization" }`.
- Retrying with the same `Idempotency-Key` within 60 seconds returns the original decrypted presigned URL without incrementing `download_count`.
- Retrying an expired `Idempotency-Key` after 60 seconds returns `409 Conflict` (`AUTHORIZATION_EXPIRED`).

---

## Internal Cleanup Scheduler

### `POST /api/internal/cleanup`
Requires `Authorization: Bearer <CRON_SECRET>`. Reaps stale reservations and expired files into `deletion_outbox`, claims a bounded batch via `FOR UPDATE SKIP LOCKED`, executes B2 abort/delete calls, and schedules exponential retries or `dead_letter` on failures.
