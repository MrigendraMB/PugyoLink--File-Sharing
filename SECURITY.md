# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in PugyoLink, please **do not** open a public GitHub issue.

Instead, report it privately by contacting the repository maintainer via GitHub security advisories (the **Security -> Advisories -> Report a vulnerability** tab on this repository).

Please include:
- A description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation, if known

## Security Architecture Summary

PugyoLink is designed around the following security controls:
- **Private Object Storage**: Backblaze B2 buckets remain private; access is granted exclusively via short-lived presigned URLs (`900s` upload, `60s` download).
- **Server-Only Secrets**: `SUPABASE_SERVICE_ROLE_KEY`, `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`, `SESSION_SIGNING_SECRET`, `CSRF_SECRET`, and `CRON_SECRET` are never exposed to the client bundle. `vite build` fails closed if a `service_role` key is supplied to `VITE_SUPABASE_ANON_KEY`.
- **PostgreSQL RLS & Restricted RPCs**: All tables enable Row Level Security, and `SECURITY DEFINER` RPC functions revoke execution from `PUBLIC`, `anon`, and `authenticated`, granting `EXECUTE` solely to `service_role`.
- **Safe Downloads**: Presigned `GetObject` URLs enforce `Content-Disposition: attachment` and coerce active web content (`.html`, `.svg`, `.js`, etc.) to `application/octet-stream`.
- **CSRF, Origin & Rate Limiting**: Cookie-authenticated mutations require `X-Pugyo-CSRF` and validated `Origin`/`Referer`; password verification and download/upload endpoints enforce rate limiting and exponential failure backoff.
