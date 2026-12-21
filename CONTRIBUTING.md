# Contributing to PugyoLink

Thank you for your interest in contributing to PugyoLink!

## Local Setup

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/MrigendraMB/PugyoLink--File-Sharing.git
   cd PugyoLink--File-Sharing
   npm install
   ```
2. Copy `.env.example` to `.env` (preview mode works out of the box with no cloud credentials):
   ```bash
   cp .env.example .env
   npm run dev
   ```

## Development Guidelines

- **TypeScript**: Keep strict types passing (`npm run lint`).
- **Tests**: Add or update tests in `backend/tests/` or `frontend/tests/` for any bug fix or behavioral change.
- **Security**:
  - Never commit `.env` files, API keys, tokens, or presigned URLs.
  - Never prefix server-only secrets (`SUPABASE_SERVICE_ROLE_KEY`, `B2_*`, `SESSION_SIGNING_SECRET`, `CSRF_SECRET`, `CRON_SECRET`) with `VITE_`.
  - Keep database migrations non-destructive and incremental under `supabase/migrations/`.
  - Preserve RLS policies and `service_role`-only grants on `SECURITY DEFINER` RPCs.

## Verification Checklist

Before opening a pull request, verify all checks pass locally:

```bash
npm run lint
npm test
npm run build
```
