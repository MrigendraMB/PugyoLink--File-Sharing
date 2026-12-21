# Changelog

All notable changes to PugyoLink are documented in this file.

## [1.0.0] - 2026-12-21

### Added
- **Direct-to-B2 Presigned Uploads**: Browser-to-Backblaze-B2 single-part (`PutObject`, `<= 5 MiB`) and deterministic multipart (`UploadPart`, `> 5 MiB`) uploads with `Content-Length` signing (`B2_SIGN_CONTENT_LENGTH`) and server-side `ListParts` + `HeadObject` verification.
- **Guest & Google OAuth Authentication**: `HttpOnly` rotating guest session cookies with a 30-second concurrency grace window, Supabase PKCE Google OAuth (`AuthCoordinator`), and idempotent guest-to-user ownership transfer (`POST /api/auth/claim-guest`).
- **Share Bundles & Access Controls**: Expiring share links (`24h`, `48h`, `7d`), optional `scrypt` password protection with exponential brute-force backoff, atomic `max_downloads` enforcement, instant revocation, and QR code previews.
- **Idempotent Download Authorization**: Transactional `authorize_share_download` PostgreSQL RPC with `Idempotency-Key` caching, encrypted presigned URL storage, safe `attachment` content disposition headers, and frontend `DownloadCoordinator` rapid-click deduplication.
- **Durable Cleanup Outbox**: `deletion_outbox` with lease-based claiming, exponential retry backoff, and `POST /api/internal/cleanup` cron endpoint.
- **Dual-Mode Local Preview**: Isolated local preview storage/DB adapter (`APP_MODE=preview`) and fail-closed production startup/build validation (`APP_MODE=production`).
- **Branding & Documentation**: PugyoLink SVG favicon (`public/favicon.svg`), comprehensive `README.md`, `.env.example`, `SECURITY.md`, `CONTRIBUTING.md`, and `supabase/migrations/0001`–`0004`.
