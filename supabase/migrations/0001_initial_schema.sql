-- ============================================================================
-- PugyoLink Initial PostgreSQL Schema, RLS Policies, and Atomic RPC Functions
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Profiles (1:1 with Supabase auth.users)
-- ----------------------------------------------------------------------------
CREATE TABLE public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT 'PugyoLink User',
  email TEXT NOT NULL,
  avatar_url TEXT,
  default_expiration TEXT NOT NULL DEFAULT '24h'
    CHECK (default_expiration IN ('24h', '48h', '7d')),
  default_download_limit INTEGER
    CHECK (default_download_limit IS NULL OR default_download_limit > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Auto-create profile when a user signs in via Google OAuth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name, email, avatar_url)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', split_part(COALESCE(NEW.email, 'User'), '@', 1)),
    COALESCE(NEW.email, ''),
    NEW.raw_user_meta_data ->> 'avatar_url'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 2. Guest Sessions (Hashed rotating credentials, zero client-chosen IDs)
-- ----------------------------------------------------------------------------
CREATE TABLE public.guest_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  prev_token_hash TEXT,
  prev_token_grace_until TIMESTAMPTZ,
  last_rotated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_guest_sessions_prev_hash
  ON public.guest_sessions (prev_token_hash)
  WHERE prev_token_hash IS NOT NULL;

CREATE INDEX idx_guest_sessions_expires
  ON public.guest_sessions (expires_at)
  WHERE revoked_at IS NULL;

-- ----------------------------------------------------------------------------
-- 3. Files (Server-generated storage keys, XOR ownership, quota reservation)
-- ----------------------------------------------------------------------------
CREATE TABLE public.files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  owner_guest_id UUID REFERENCES public.guest_sessions(id) ON DELETE RESTRICT,
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 2147483648),
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  upload_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (upload_status IN ('pending', 'uploading', 'available', 'failed', 'deletion_pending', 'deleted')),
  b2_upload_id TEXT,
  reserved_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT chk_files_xor_owner CHECK (
    (owner_user_id IS NOT NULL AND owner_guest_id IS NULL) OR
    (owner_user_id IS NULL AND owner_guest_id IS NOT NULL)
  )
);

CREATE INDEX idx_files_user_owner
  ON public.files (owner_user_id, upload_status, created_at DESC)
  WHERE owner_user_id IS NOT NULL;

CREATE INDEX idx_files_guest_owner
  ON public.files (owner_guest_id, upload_status, created_at DESC)
  WHERE owner_guest_id IS NOT NULL;

CREATE INDEX idx_files_available_expiry
  ON public.files (expires_at)
  WHERE upload_status = 'available';

CREATE INDEX idx_files_stale_reservation
  ON public.files (reserved_expires_at)
  WHERE upload_status IN ('pending', 'uploading');

-- ----------------------------------------------------------------------------
-- 4. Share Links & Multi-File Join Table
-- ----------------------------------------------------------------------------
CREATE TABLE public.share_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id UUID REFERENCES public.files(id) ON DELETE CASCADE,
  owner_user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  owner_guest_id UUID REFERENCES public.guest_sessions(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL DEFAULT '',
  expiration_window TEXT NOT NULL DEFAULT '24h'
    CHECK (expiration_window IN ('24h', '48h', '7d')),
  expires_at TIMESTAMPTZ NOT NULL,
  password_hash TEXT,
  max_downloads INTEGER CHECK (max_downloads IS NULL OR max_downloads > 0),
  download_count INTEGER NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_share_links_xor_owner CHECK (
    (owner_user_id IS NOT NULL AND owner_guest_id IS NULL) OR
    (owner_user_id IS NULL AND owner_guest_id IS NOT NULL)
  )
);

CREATE INDEX idx_share_links_user_owner
  ON public.share_links (owner_user_id, created_at DESC)
  WHERE owner_user_id IS NOT NULL;

CREATE INDEX idx_share_links_guest_owner
  ON public.share_links (owner_guest_id, created_at DESC)
  WHERE owner_guest_id IS NOT NULL;

CREATE INDEX idx_share_links_active_expiry
  ON public.share_links (expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE public.share_link_files (
  share_id UUID NOT NULL REFERENCES public.share_links(id) ON DELETE CASCADE,
  file_id UUID NOT NULL REFERENCES public.files(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (share_id, file_id)
);

CREATE INDEX idx_share_link_files_file_id ON public.share_link_files (file_id);

-- ----------------------------------------------------------------------------
-- 5. Download Authorizations (Idempotency Cache) & Audit Events
-- ----------------------------------------------------------------------------
CREATE TABLE public.download_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  share_id UUID NOT NULL REFERENCES public.share_links(id) ON DELETE CASCADE,
  file_id UUID NOT NULL REFERENCES public.files(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  encrypted_presigned_url TEXT,
  authorized_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  url_expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT uq_download_auth_idempotency UNIQUE (share_id, file_id, idempotency_key)
);

CREATE INDEX idx_download_auth_expiry
  ON public.download_authorizations (url_expires_at);

CREATE TABLE public.download_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  share_id UUID NOT NULL REFERENCES public.share_links(id) ON DELETE CASCADE,
  file_id UUID REFERENCES public.files(id) ON DELETE SET NULL,
  status TEXT NOT NULL
    CHECK (status IN ('authorized', 'idempotent_replay', 'denied_password', 'denied_limit', 'denied_expired', 'denied_revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_download_events_share_created
  ON public.download_events (share_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 6. Retry-Safe Deletion Outbox (Object & Multipart Abort Queue)
-- ----------------------------------------------------------------------------
CREATE TABLE public.deletion_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type TEXT NOT NULL CHECK (target_type IN ('object', 'multipart')),
  file_id UUID REFERENCES public.files(id) ON DELETE SET NULL,
  storage_key TEXT NOT NULL,
  b2_upload_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'completed', 'dead_letter')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 10 CHECK (max_attempts > 0),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_deletion_outbox_active_target
  ON public.deletion_outbox (target_type, storage_key, COALESCE(b2_upload_id, ''))
  WHERE status IN ('pending', 'processing');

CREATE INDEX idx_deletion_outbox_claimable
  ON public.deletion_outbox (status, next_retry_at)
  WHERE status IN ('pending', 'processing');

-- ----------------------------------------------------------------------------
-- 7. Row Level Security (Enabled on ALL tables)
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.share_link_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.download_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.download_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deletion_outbox ENABLE ROW LEVEL SECURITY;

-- Profiles: authenticated user can read and update their own profile only
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT TO authenticated
  USING (auth.uid() = id);

CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Files: authenticated user can read their own non-deleted files; mutations go through server RPCs
CREATE POLICY files_select_own ON public.files
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_user_id AND upload_status <> 'deleted');

-- Share links: authenticated user can read their own share links; public lookup is server-only
CREATE POLICY share_links_select_own ON public.share_links
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_user_id);

CREATE POLICY share_link_files_select_own ON public.share_link_files
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.share_links s
      WHERE s.id = share_link_files.share_id
        AND s.owner_user_id = auth.uid()
    )
  );

-- Download events: owners can read events on their own shares
CREATE POLICY download_events_select_own ON public.download_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.share_links s
      WHERE s.id = download_events.share_id
        AND s.owner_user_id = auth.uid()
    )
  );

-- Note: guest_sessions, download_authorizations, and deletion_outbox have NO anon/authenticated policies
-- and are accessible strictly via server-side service_role.

-- ----------------------------------------------------------------------------
-- 8. Security-Sensitive Atomic RPC Functions (service_role only)
-- ----------------------------------------------------------------------------

-- A. Atomic Guest Session Resolve, Rotate (30s grace), & Replay Theft Detection
CREATE OR REPLACE FUNCTION public.resolve_or_rotate_guest_session(
  p_presented_hash TEXT,
  p_new_hash TEXT,
  p_grace_seconds INTEGER DEFAULT 30,
  p_cooldown_seconds INTEGER DEFAULT 300,
  p_ttl_seconds INTEGER DEFAULT 604800
)
RETURNS TABLE (
  outcome TEXT,
  guest_id UUID,
  rotated BOOLEAN,
  expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.guest_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_row
  FROM public.guest_sessions gs
  WHERE gs.token_hash = p_presented_hash
     OR gs.prev_token_hash = p_presented_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, false, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked'::TEXT, NULL::UUID, false, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_row.expires_at <= now() THEN
    RETURN QUERY SELECT 'expired'::TEXT, NULL::UUID, false, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  -- Replay check on previous token hash
  IF v_row.prev_token_hash = p_presented_hash AND v_row.token_hash <> p_presented_hash THEN
    IF v_row.prev_token_grace_until IS NOT NULL AND v_row.prev_token_grace_until > now() THEN
      UPDATE public.guest_sessions
      SET last_seen_at = now()
      WHERE id = v_row.id;
      RETURN QUERY SELECT 'grace_valid'::TEXT, v_row.id, false, v_row.expires_at;
      RETURN;
    ELSE
      -- Replayed outside grace window: revoke compromised guest session immediately
      UPDATE public.guest_sessions
      SET revoked_at = now()
      WHERE id = v_row.id;
      RETURN QUERY SELECT 'compromised'::TEXT, NULL::UUID, false, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
  END IF;

  -- Current token matches: rotate atomically only if cooldown elapsed
  IF v_row.last_rotated_at + make_interval(secs => p_cooldown_seconds) <= now() THEN
    UPDATE public.guest_sessions
    SET prev_token_hash = v_row.token_hash,
        prev_token_grace_until = now() + make_interval(secs => p_grace_seconds),
        token_hash = p_new_hash,
        last_rotated_at = now(),
        last_seen_at = now(),
        expires_at = GREATEST(v_row.expires_at, now() + make_interval(secs => p_ttl_seconds))
    WHERE id = v_row.id
    RETURNING * INTO v_row;

    RETURN QUERY SELECT 'rotated'::TEXT, v_row.id, true, v_row.expires_at;
    RETURN;
  END IF;

  UPDATE public.guest_sessions
  SET last_seen_at = now()
  WHERE id = v_row.id;

  RETURN QUERY SELECT 'valid'::TEXT, v_row.id, false, v_row.expires_at;
END;
$$;

-- B. Atomic Upload Quota Reservation (Advisory Lock per Owner)
CREATE OR REPLACE FUNCTION public.reserve_upload_quota(
  p_owner_user_id UUID,
  p_owner_guest_id UUID,
  p_original_filename TEXT,
  p_storage_key TEXT,
  p_size_bytes BIGINT,
  p_mime_type TEXT,
  p_max_storage_bytes BIGINT,
  p_max_concurrent_uploads INTEGER,
  p_file_expires_at TIMESTAMPTZ,
  p_reservation_ttl_seconds INTEGER DEFAULT 7200
)
RETURNS TABLE (
  outcome TEXT,
  file_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_key TEXT;
  v_used_bytes BIGINT;
  v_active_uploads INTEGER;
  v_file_id UUID;
BEGIN
  IF (p_owner_user_id IS NULL AND p_owner_guest_id IS NULL) OR
     (p_owner_user_id IS NOT NULL AND p_owner_guest_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid owner identity';
  END IF;

  v_owner_key := COALESCE('user:' || p_owner_user_id::TEXT, 'guest:' || p_owner_guest_id::TEXT);
  PERFORM pg_advisory_xact_lock(hashtext(v_owner_key));

  IF p_owner_user_id IS NOT NULL THEN
    SELECT COALESCE(SUM(size_bytes), 0),
           COUNT(*) FILTER (WHERE upload_status IN ('pending', 'uploading'))
    INTO v_used_bytes, v_active_uploads
    FROM public.files
    WHERE owner_user_id = p_owner_user_id
      AND upload_status IN ('pending', 'uploading', 'available');
  ELSE
    SELECT COALESCE(SUM(size_bytes), 0),
           COUNT(*) FILTER (WHERE upload_status IN ('pending', 'uploading'))
    INTO v_used_bytes, v_active_uploads
    FROM public.files
    WHERE owner_guest_id = p_owner_guest_id
      AND upload_status IN ('pending', 'uploading', 'available');
  END IF;

  IF v_active_uploads >= p_max_concurrent_uploads THEN
    RETURN QUERY SELECT 'concurrency_limit'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  IF v_used_bytes + p_size_bytes > p_max_storage_bytes THEN
    RETURN QUERY SELECT 'storage_quota_exceeded'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  INSERT INTO public.files (
    owner_user_id,
    owner_guest_id,
    original_filename,
    storage_key,
    size_bytes,
    mime_type,
    upload_status,
    reserved_expires_at,
    expires_at
  )
  VALUES (
    p_owner_user_id,
    p_owner_guest_id,
    p_original_filename,
    p_storage_key,
    p_size_bytes,
    p_mime_type,
    'pending',
    now() + make_interval(secs => p_reservation_ttl_seconds),
    p_file_expires_at
  )
  RETURNING id INTO v_file_id;

  RETURN QUERY SELECT 'reserved'::TEXT, v_file_id;
END;
$$;

-- C. Explicit Guest-to-Google-Account Ownership Transfer
CREATE OR REPLACE FUNCTION public.transfer_guest_ownership(
  p_guest_id UUID,
  p_user_id UUID
)
RETURNS TABLE (
  transferred_files INTEGER,
  transferred_shares INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_files_count INTEGER := 0;
  v_shares_count INTEGER := 0;
  v_guest public.guest_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_guest
  FROM public.guest_sessions
  WHERE id = p_guest_id
  FOR UPDATE;

  IF NOT FOUND OR v_guest.revoked_at IS NOT NULL OR v_guest.expires_at <= now() THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  UPDATE public.files
  SET owner_user_id = p_user_id,
      owner_guest_id = NULL
  WHERE owner_guest_id = p_guest_id
    AND upload_status <> 'deleted';
  GET DIAGNOSTICS v_files_count = ROW_COUNT;

  UPDATE public.share_links
  SET owner_user_id = p_user_id,
      owner_guest_id = NULL
  WHERE owner_guest_id = p_guest_id;
  GET DIAGNOSTICS v_shares_count = ROW_COUNT;

  UPDATE public.guest_sessions
  SET revoked_at = now()
  WHERE id = p_guest_id;

  RETURN QUERY SELECT v_files_count, v_shares_count;
END;
$$;

-- D. Atomic Share Creation & Ownership Verification
CREATE OR REPLACE FUNCTION public.create_share_bundle(
  p_owner_user_id UUID,
  p_owner_guest_id UUID,
  p_file_ids UUID[],
  p_token_hash TEXT,
  p_token_prefix TEXT,
  p_expiration_window TEXT,
  p_expires_at TIMESTAMPTZ,
  p_password_hash TEXT,
  p_max_downloads INTEGER
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_share_id UUID;
  v_valid_count INTEGER;
  v_fid UUID;
  v_pos INTEGER := 0;
BEGIN
  IF array_length(p_file_ids, 1) IS NULL OR array_length(p_file_ids, 1) = 0 THEN
    RAISE EXCEPTION 'At least one file_id is required';
  END IF;

  SELECT COUNT(*) INTO v_valid_count
  FROM public.files f
  WHERE f.id = ANY(p_file_ids)
    AND f.upload_status = 'available'
    AND f.expires_at > now()
    AND (
      (p_owner_user_id IS NOT NULL AND f.owner_user_id = p_owner_user_id) OR
      (p_owner_guest_id IS NOT NULL AND f.owner_guest_id = p_owner_guest_id)
    );

  IF v_valid_count <> (SELECT COUNT(DISTINCT u) FROM unnest(p_file_ids) AS u) THEN
    RAISE EXCEPTION 'OWNERSHIP_OR_AVAILABILITY_ERROR';
  END IF;

  INSERT INTO public.share_links (
    file_id,
    owner_user_id,
    owner_guest_id,
    token_hash,
    token_prefix,
    expiration_window,
    expires_at,
    password_hash,
    max_downloads
  )
  VALUES (
    p_file_ids[1],
    p_owner_user_id,
    p_owner_guest_id,
    p_token_hash,
    p_token_prefix,
    p_expiration_window,
    p_expires_at,
    p_password_hash,
    p_max_downloads
  )
  RETURNING id INTO v_share_id;

  FOREACH v_fid IN ARRAY p_file_ids LOOP
    INSERT INTO public.share_link_files (share_id, file_id, position)
    VALUES (v_share_id, v_fid, v_pos)
    ON CONFLICT DO NOTHING;
    v_pos := v_pos + 1;
  END LOOP;

  RETURN v_share_id;
END;
$$;

-- E. Atomic Download Authorization + Idempotency Lock
CREATE OR REPLACE FUNCTION public.authorize_share_download(
  p_token_hash TEXT,
  p_file_id UUID,
  p_idempotency_key TEXT,
  p_password_verified BOOLEAN,
  p_url_ttl_seconds INTEGER DEFAULT 60
)
RETURNS TABLE (
  outcome TEXT,
  share_id UUID,
  file_id UUID,
  storage_key TEXT,
  original_filename TEXT,
  mime_type TEXT,
  authorization_id UUID,
  encrypted_presigned_url TEXT,
  url_expires_at TIMESTAMPTZ,
  download_count INTEGER,
  max_downloads INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_share public.share_links%ROWTYPE;
  v_file public.files%ROWTYPE;
  v_auth public.download_authorizations%ROWTYPE;
  v_new_auth_id UUID;
  v_expires_at TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_share
  FROM public.share_links sl
  WHERE sl.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::INTEGER, NULL::INTEGER;
    RETURN;
  END IF;

  IF v_share.revoked_at IS NOT NULL THEN
    INSERT INTO public.download_events (share_id, file_id, status) VALUES (v_share.id, p_file_id, 'denied_revoked');
    RETURN QUERY SELECT 'revoked'::TEXT, v_share.id, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ, v_share.download_count, v_share.max_downloads;
    RETURN;
  END IF;

  IF v_share.expires_at <= now() THEN
    INSERT INTO public.download_events (share_id, file_id, status) VALUES (v_share.id, p_file_id, 'denied_expired');
    RETURN QUERY SELECT 'expired'::TEXT, v_share.id, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ, v_share.download_count, v_share.max_downloads;
    RETURN;
  END IF;

  IF v_share.password_hash IS NOT NULL AND NOT p_password_verified THEN
    INSERT INTO public.download_events (share_id, file_id, status) VALUES (v_share.id, p_file_id, 'denied_password');
    RETURN QUERY SELECT 'password_required'::TEXT, v_share.id, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ, v_share.download_count, v_share.max_downloads;
    RETURN;
  END IF;

  SELECT f.* INTO v_file
  FROM public.files f
  JOIN public.share_link_files slf ON slf.file_id = f.id
  WHERE slf.share_id = v_share.id
    AND f.id = p_file_id;

  IF NOT FOUND OR v_file.upload_status <> 'available' OR v_file.expires_at <= now() THEN
    INSERT INTO public.download_events (share_id, file_id, status) VALUES (v_share.id, p_file_id, 'denied_expired');
    RETURN QUERY SELECT 'file_unavailable'::TEXT, v_share.id, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ, v_share.download_count, v_share.max_downloads;
    RETURN;
  END IF;

  -- Check idempotency record first
  SELECT * INTO v_auth
  FROM public.download_authorizations da
  WHERE da.share_id = v_share.id
    AND da.file_id = v_file.id
    AND da.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_auth.url_expires_at > now() THEN
      INSERT INTO public.download_events (share_id, file_id, status) VALUES (v_share.id, v_file.id, 'idempotent_replay');
      RETURN QUERY SELECT 'reused'::TEXT, v_share.id, v_file.id, v_file.storage_key, v_file.original_filename, v_file.mime_type, v_auth.id, v_auth.encrypted_presigned_url, v_auth.url_expires_at, v_share.download_count, v_share.max_downloads;
      RETURN;
    ELSE
      RETURN QUERY SELECT 'authorization_expired'::TEXT, v_share.id, v_file.id, NULL::TEXT, NULL::TEXT, NULL::TEXT, v_auth.id, NULL::TEXT, v_auth.url_expires_at, v_share.download_count, v_share.max_downloads;
      RETURN;
    END IF;
  END IF;

  -- Enforce max_downloads atomically
  IF v_share.max_downloads IS NOT NULL AND v_share.download_count >= v_share.max_downloads THEN
    INSERT INTO public.download_events (share_id, file_id, status) VALUES (v_share.id, v_file.id, 'denied_limit');
    RETURN QUERY SELECT 'limit_reached'::TEXT, v_share.id, v_file.id, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::UUID, NULL::TEXT, NULL::TIMESTAMPTZ, v_share.download_count, v_share.max_downloads;
    RETURN;
  END IF;

  v_expires_at := now() + make_interval(secs => p_url_ttl_seconds);

  UPDATE public.share_links
  SET download_count = download_count + 1
  WHERE id = v_share.id
  RETURNING download_count INTO v_share.download_count;

  INSERT INTO public.download_authorizations (share_id, file_id, idempotency_key, url_expires_at)
  VALUES (v_share.id, v_file.id, p_idempotency_key, v_expires_at)
  RETURNING id INTO v_new_auth_id;

  INSERT INTO public.download_events (share_id, file_id, status)
  VALUES (v_share.id, v_file.id, 'authorized');

  RETURN QUERY SELECT 'authorized'::TEXT, v_share.id, v_file.id, v_file.storage_key, v_file.original_filename, v_file.mime_type, v_new_auth_id, NULL::TEXT, v_expires_at, v_share.download_count, v_share.max_downloads;
END;
$$;

-- F. Queue File Deletion (Transactional Outbox)
CREATE OR REPLACE FUNCTION public.queue_file_deletion(
  p_file_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_file public.files%ROWTYPE;
BEGIN
  SELECT * INTO v_file
  FROM public.files
  WHERE id = p_file_id
  FOR UPDATE;

  IF NOT FOUND OR v_file.upload_status = 'deleted' THEN
    RETURN false;
  END IF;

  IF v_file.upload_status IN ('pending', 'uploading') AND v_file.b2_upload_id IS NOT NULL THEN
    INSERT INTO public.deletion_outbox (target_type, file_id, storage_key, b2_upload_id)
    VALUES ('multipart', v_file.id, v_file.storage_key, v_file.b2_upload_id)
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.deletion_outbox (target_type, file_id, storage_key, b2_upload_id)
  VALUES ('object', v_file.id, v_file.storage_key, NULL)
  ON CONFLICT DO NOTHING;

  UPDATE public.files
  SET upload_status = 'deletion_pending',
      deleted_at = COALESCE(deleted_at, now())
  WHERE id = v_file.id;

  UPDATE public.share_links
  SET revoked_at = COALESCE(revoked_at, now())
  WHERE id IN (
    SELECT share_id FROM public.share_link_files WHERE file_id = v_file.id
  )
    AND revoked_at IS NULL;

  RETURN true;
END;
$$;

-- G. Reap Stale Uploads & Expired Files + Claim Bounded Outbox Batch
CREATE OR REPLACE FUNCTION public.reap_expired_resources(
  p_batch_size INTEGER DEFAULT 50
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER := 0;
  v_rec RECORD;
BEGIN
  FOR v_rec IN
    SELECT id FROM public.files
    WHERE (upload_status IN ('pending', 'uploading') AND reserved_expires_at <= now())
       OR (upload_status = 'available' AND expires_at <= now())
    ORDER BY expires_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  LOOP
    IF public.queue_file_deletion(v_rec.id) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_deletion_outbox_batch(
  p_batch_size INTEGER DEFAULT 50,
  p_lease_seconds INTEGER DEFAULT 120
)
RETURNS SETOF public.deletion_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH claimed AS (
    SELECT id
    FROM public.deletion_outbox
    WHERE (status = 'pending' AND next_retry_at <= now())
       OR (status = 'processing' AND locked_until <= now())
    ORDER BY next_retry_at ASC, created_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.deletion_outbox o
  SET status = 'processing',
      locked_until = now() + make_interval(secs => p_lease_seconds)
  FROM claimed
  WHERE o.id = claimed.id
  RETURNING o.*;
END;
$$;

-- Restrict security-sensitive RPC execution exclusively to service_role
REVOKE ALL ON FUNCTION public.resolve_or_rotate_guest_session(TEXT, TEXT, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_or_rotate_guest_session(TEXT, TEXT, INTEGER, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_upload_quota(UUID, UUID, TEXT, TEXT, BIGINT, TEXT, BIGINT, INTEGER, TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_upload_quota(UUID, UUID, TEXT, TEXT, BIGINT, TEXT, BIGINT, INTEGER, TIMESTAMPTZ, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.transfer_guest_ownership(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_guest_ownership(UUID, UUID) TO service_role;

REVOKE ALL ON FUNCTION public.create_share_bundle(UUID, UUID, UUID[], TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_share_bundle(UUID, UUID, UUID[], TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.authorize_share_download(TEXT, UUID, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_share_download(TEXT, UUID, TEXT, BOOLEAN, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.queue_file_deletion(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_file_deletion(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.reap_expired_resources(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reap_expired_resources(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.claim_deletion_outbox_batch(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_deletion_outbox_batch(INTEGER, INTEGER) TO service_role;
