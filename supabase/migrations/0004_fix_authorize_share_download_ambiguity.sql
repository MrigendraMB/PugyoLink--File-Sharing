-- ============================================================================
-- PugyoLink Schema Fix: Resolve Ambiguous "download_count" Reference (42702)
-- in public.authorize_share_download
-- Non-destructive incremental migration preserving existing tables and data.
-- ============================================================================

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

  UPDATE public.share_links sl
  SET download_count = sl.download_count + 1
  WHERE sl.id = v_share.id
  RETURNING sl.download_count INTO v_share.download_count;

  INSERT INTO public.download_authorizations (share_id, file_id, idempotency_key, url_expires_at)
  VALUES (v_share.id, v_file.id, p_idempotency_key, v_expires_at)
  RETURNING id INTO v_new_auth_id;

  INSERT INTO public.download_events (share_id, file_id, status)
  VALUES (v_share.id, v_file.id, 'authorized');

  RETURN QUERY SELECT 'authorized'::TEXT, v_share.id, v_file.id, v_file.storage_key, v_file.original_filename, v_file.mime_type, v_new_auth_id, NULL::TEXT, v_expires_at, v_share.download_count, v_share.max_downloads;
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_share_download(TEXT, UUID, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_share_download(TEXT, UUID, TEXT, BOOLEAN, INTEGER) TO service_role;
