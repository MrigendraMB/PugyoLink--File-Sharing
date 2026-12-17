-- ============================================================================
-- PugyoLink Schema Hardening: Safe Multipart Abort Recovery & Atomic Upload Completion
-- Non-destructive incremental migration preserving 0001_initial_schema.sql
-- ============================================================================

-- 1. Upgrade queue_file_deletion to accept an optional override b2_upload_id
--    (covers crash/DB-error windows right after B2 CreateMultipartUpload) and
--    enqueue multipart abort whenever b2_upload_id is present regardless of status.
DROP FUNCTION IF EXISTS public.queue_file_deletion(UUID);

CREATE OR REPLACE FUNCTION public.queue_file_deletion(
  p_file_id UUID,
  p_override_b2_upload_id TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_file public.files%ROWTYPE;
  v_upload_id TEXT;
BEGIN
  SELECT * INTO v_file
  FROM public.files
  WHERE id = p_file_id
  FOR UPDATE;

  IF NOT FOUND OR v_file.upload_status = 'deleted' THEN
    RETURN false;
  END IF;

  v_upload_id := COALESCE(v_file.b2_upload_id, NULLIF(p_override_b2_upload_id, ''));

  IF v_upload_id IS NOT NULL THEN
    INSERT INTO public.deletion_outbox (target_type, file_id, storage_key, b2_upload_id)
    VALUES ('multipart', v_file.id, v_file.storage_key, v_upload_id)
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.deletion_outbox (target_type, file_id, storage_key, b2_upload_id)
  VALUES ('object', v_file.id, v_file.storage_key, NULL)
  ON CONFLICT DO NOTHING;

  UPDATE public.files
  SET upload_status = 'deletion_pending',
      b2_upload_id = COALESCE(v_file.b2_upload_id, v_upload_id),
      reserved_expires_at = NULL,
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

-- 2. Atomic outbox completion: only mark file 'deleted' when NO active/dead-letter
--    outbox items remain for that file_id (prevents 'object' completion from hiding
--    an in-flight 'multipart' abort).
CREATE OR REPLACE FUNCTION public.complete_deletion_outbox_item(
  p_outbox_id UUID,
  p_file_id UUID,
  p_target_type TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_remaining INTEGER := 0;
BEGIN
  UPDATE public.deletion_outbox
  SET status = 'completed',
      processed_at = v_now,
      locked_until = NULL,
      last_error = NULL
  WHERE id = p_outbox_id;

  IF p_file_id IS NOT NULL THEN
    SELECT COUNT(*) INTO v_remaining
    FROM public.deletion_outbox
    WHERE file_id = p_file_id
      AND status IN ('pending', 'processing', 'dead_letter');

    IF v_remaining = 0 THEN
      UPDATE public.files
      SET upload_status = 'deleted',
          b2_upload_id = NULL,
          deleted_at = COALESCE(deleted_at, v_now)
      WHERE id = p_file_id;
    END IF;
  END IF;
END;
$$;

-- 3. Atomic transition from pending/uploading -> available (guards against concurrent cancel/reap)
CREATE OR REPLACE FUNCTION public.mark_file_available_if_active(
  p_file_id UUID,
  p_actual_size_bytes BIGINT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated INTEGER := 0;
BEGIN
  UPDATE public.files
  SET upload_status = 'available',
      size_bytes = p_actual_size_bytes,
      b2_upload_id = NULL,
      reserved_expires_at = NULL
  WHERE id = p_file_id
    AND upload_status IN ('pending', 'uploading');

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

-- Restrict new/updated RPCs exclusively to service_role
REVOKE ALL ON FUNCTION public.queue_file_deletion(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_file_deletion(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.complete_deletion_outbox_item(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_deletion_outbox_item(UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.mark_file_available_if_active(UUID, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_file_available_if_active(UUID, BIGINT) TO service_role;
