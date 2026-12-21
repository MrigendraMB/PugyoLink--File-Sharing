# Contributing to PugyoLink

PugyoLink is published as a portfolio project under **All Rights Reserved** ([LICENSE](LICENSE)).

## Permission Required

This source code is **not open source**. You may **not** fork, copy, modify, reuse, or distribute this codebase—or submit derivative code contributions—without **prior written permission** from the copyright holder (Mrigendra Man Baidhya).

You are welcome to:
- View the source code for evaluation and portfolio review.
- Report bugs or suggest improvements by opening a GitHub issue.
- Report security concerns privately as described in [SECURITY.md](SECURITY.md).

## Authorized Contributor Guidelines

If you have received prior written permission to contribute:

- **TypeScript**: Keep strict types passing (`npm run lint`).
- **Tests**: Add or update tests in `backend/tests/` or `frontend/tests/` for any behavioral change or bug fix.
- **Security**:
  - Never commit `.env` files, API keys, tokens, or presigned URLs.
  - Never prefix server-only secrets (`SUPABASE_SERVICE_ROLE_KEY`, `B2_*`, `SESSION_SIGNING_SECRET`, `CSRF_SECRET`, `CRON_SECRET`) with `VITE_`.
  - Keep database migrations non-destructive and incremental under `supabase/migrations/`.
  - Preserve RLS policies and `service_role`-only grants on `SECURITY DEFINER` RPCs.
- **Verification**: Ensure `npm run lint`, `npm test`, and `npm run build` pass before submitting changes for review.
