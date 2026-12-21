# PugyoLink Database Schema & Integrity Rules

Schema migrations live in `supabase/migrations/` and must be applied in order:

1. `supabase/migrations/0001_initial_schema.sql`
2. `supabase/migrations/0002_outbox_and_upload_hardening.sql`
3. `supabase/migrations/0003_grant_service_role_table_privileges.sql`
4. `supabase/migrations/0004_fix_authorize_share_download_ambiguity.sql`

---

## Tables & Foreign Keys

1. **`public.profiles`** (`id -> auth.users(id) ON DELETE CASCADE`)
   - Stores display name, email, avatar URL, and default expiration / download limit settings.
   - Auto-populated on Google OAuth sign-in via trigger `on_auth_user_created`.
2. **`public.guest_sessions`**
   - Stores `token_hash` (UNIQUE), `prev_token_hash`, `prev_token_grace_until`, `last_rotated_at`, `revoked_at`, `expires_at`.
   - Raw guest cookies are never persisted in the database.
3. **`public.files`** (`owner_user_id -> profiles(id) ON DELETE RESTRICT`, `owner_guest_id -> guest_sessions(id) ON DELETE RESTRICT`)
   - Enforces XOR ownership check constraint (`owner_user_id IS NOT NULL XOR owner_guest_id IS NOT NULL`).
   - Tracks server-generated `storage_key` (UNIQUE), `size_bytes` (`1..2GB`), `upload_status` (`pending | uploading | available | failed | deletion_pending | deleted`), `b2_upload_id`, `reserved_expires_at`, and `expires_at`.
4. **`public.share_links`** (`owner_user_id -> profiles(id) ON DELETE CASCADE`, `owner_guest_id -> guest_sessions(id) ON DELETE CASCADE`)
   - Enforces XOR ownership check constraint.
   - Stores `token_hash` (UNIQUE), `token_prefix`, `expiration_window`, `expires_at`, `password_hash`, `max_downloads`, `download_count`, and `revoked_at`.
5. **`public.share_link_files`** (`share_id -> share_links(id) ON DELETE CASCADE`, `file_id -> files(id) ON DELETE CASCADE`)
   - Composite primary key `(share_id, file_id)` with `position` ordering.
6. **`public.download_authorizations`** (`share_id -> share_links(id) ON DELETE CASCADE`, `file_id -> files(id) ON DELETE CASCADE`)
   - Enforces `UNIQUE (share_id, file_id, idempotency_key)` and stores `encrypted_presigned_url`, `authorized_at`, and `url_expires_at`.
7. **`public.download_events`** (`share_id -> share_links(id) ON DELETE CASCADE`, `file_id -> files(id) ON DELETE SET NULL`)
   - Append-only audit stream (`authorized | idempotent_replay | denied_password | denied_limit | denied_expired | denied_revoked`).
8. **`public.deletion_outbox`** (`file_id -> files(id) ON DELETE SET NULL`)
   - Deduplicated retry queue using partial unique index:
     `UNIQUE (target_type, storage_key, COALESCE(b2_upload_id, '')) WHERE status IN ('pending', 'processing')`.
   - Keeping `file_id ON DELETE SET NULL` ensures `storage_key` and `b2_upload_id` are never lost even if metadata rows are purged during account deletion.

---

## Row Level Security & Restricted RPCs

- **RLS is enabled (`ENABLE ROW LEVEL SECURITY`) on all 8 tables.**
- `guest_sessions`, `download_authorizations`, and `deletion_outbox` have **zero** `anon` or `authenticated` policies (strictly server `service_role` only).
- All `SECURITY DEFINER` RPCs (`resolve_or_rotate_guest_session`, `reserve_upload_quota`, `transfer_guest_ownership`, `create_share_bundle`, `authorize_share_download`, `queue_file_deletion`, `complete_deletion_outbox_item`, `mark_file_available_if_active`, `reap_expired_resources`, `claim_deletion_outbox_batch`) have `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and `GRANT EXECUTE ... TO service_role`.
- **`0002_outbox_and_upload_hardening.sql` Guarantees**:
  - `queue_file_deletion(p_file_id, p_override_b2_upload_id)` persists an overridden `b2_upload_id` if multipart init failed prior to status update and clears `reserved_expires_at`.
  - `complete_deletion_outbox_item(...)` marks an outbox item completed and transitions `files.upload_status` to `'deleted'` **only when zero** `pending | processing | dead_letter` outbox items remain for that `file_id`.
  - `mark_file_available_if_active(...)` atomically updates `files` only when `upload_status IN ('pending', 'uploading')`, rejecting completion races against cancellation or expiration reaping.
- **`0003_grant_service_role_table_privileges.sql` Guarantees**:
  - Grants `USAGE` on schema `public`, `SELECT, INSERT, UPDATE, DELETE` on all tables, `USAGE, SELECT` on all sequences, and matching default privileges to `service_role` so direct backend `SupabaseStore` queries do not fail with PostgreSQL `42501`.
- **`0004_fix_authorize_share_download_ambiguity.sql` Guarantees**:
  - Replaces `public.authorize_share_download` to alias `public.share_links sl` and qualify `sl.download_count` in both `UPDATE` and `RETURNING`, preventing PostgreSQL `42702` ambiguity against the `RETURNS TABLE` column name while preserving `service_role`-only execution grants.
