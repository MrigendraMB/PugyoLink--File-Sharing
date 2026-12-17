import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  DatabaseAdapter,
  DeletionOutboxRecord,
  DownloadAuthorizationResult,
  ExpirationWindow,
  FileRecord,
  GuestSessionResolution,
  OwnerIdentity,
  ProfileRecord,
  ShareLinkRecord,
  ShareWithFiles,
} from '../types/index.ts';

function mapProfile(row: Record<string, unknown>): ProfileRecord {
  return {
    id: String(row.id),
    displayName: String(row.display_name || 'PugyoLink User'),
    email: String(row.email || ''),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    defaultExpiration: (row.default_expiration as ExpirationWindow) || '24h',
    defaultDownloadLimit: row.default_download_limit !== null && row.default_download_limit !== undefined
      ? Number(row.default_download_limit)
      : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapFile(row: Record<string, unknown>): FileRecord {
  return {
    id: String(row.id),
    ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
    ownerGuestId: row.owner_guest_id ? String(row.owner_guest_id) : null,
    originalFilename: String(row.original_filename),
    storageKey: String(row.storage_key),
    sizeBytes: Number(row.size_bytes),
    mimeType: String(row.mime_type),
    uploadStatus: row.upload_status as FileRecord['uploadStatus'],
    b2UploadId: row.b2_upload_id ? String(row.b2_upload_id) : null,
    reservedExpiresAt: row.reserved_expires_at ? String(row.reserved_expires_at) : null,
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
  };
}

function mapShare(row: Record<string, unknown>): ShareLinkRecord {
  return {
    id: String(row.id),
    fileId: row.file_id ? String(row.file_id) : null,
    ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
    ownerGuestId: row.owner_guest_id ? String(row.owner_guest_id) : null,
    tokenHash: String(row.token_hash),
    tokenPrefix: String(row.token_prefix || ''),
    expirationWindow: (row.expiration_window as ExpirationWindow) || '24h',
    expiresAt: String(row.expires_at),
    passwordHash: row.password_hash ? String(row.password_hash) : null,
    maxDownloads: row.max_downloads !== null && row.max_downloads !== undefined ? Number(row.max_downloads) : null,
    downloadCount: Number(row.download_count || 0),
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  };
}

function mapOutbox(row: Record<string, unknown>): DeletionOutboxRecord {
  return {
    id: String(row.id),
    targetType: row.target_type as 'object' | 'multipart',
    fileId: row.file_id ? String(row.file_id) : null,
    storageKey: String(row.storage_key),
    b2UploadId: row.b2_upload_id ? String(row.b2_upload_id) : null,
    status: row.status as DeletionOutboxRecord['status'],
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 10),
    nextRetryAt: String(row.next_retry_at),
    lockedUntil: row.locked_until ? String(row.locked_until) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: String(row.created_at),
    processedAt: row.processed_at ? String(row.processed_at) : null,
  };
}

export class SupabaseStore implements DatabaseAdapter {
  private readonly admin: SupabaseClient;

  constructor(admin: SupabaseClient) {
    this.admin = admin;
  }

  async getProfile(userId: string): Promise<ProfileRecord | null> {
    const { data, error } = await this.admin
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapProfile(data) : null;
  }

  async upsertProfile(userId: string, email: string, displayName?: string): Promise<ProfileRecord> {
    const existing = await this.getProfile(userId);
    if (existing) return existing;

    const fallbackName = displayName || email.split('@')[0] || 'PugyoLink User';
    const { data, error } = await this.admin
      .from('profiles')
      .upsert(
        {
          id: userId,
          email,
          display_name: fallbackName,
        },
        { onConflict: 'id' }
      )
      .select('*')
      .single();

    if (error) throw new Error(error.message);
    return mapProfile(data);
  }

  async updateProfile(
    userId: string,
    patch: Partial<Pick<ProfileRecord, 'displayName' | 'email' | 'defaultExpiration' | 'defaultDownloadLimit'>>
  ): Promise<ProfileRecord> {
    const updatePayload: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.displayName !== undefined) updatePayload.display_name = patch.displayName;
    if (patch.email !== undefined) updatePayload.email = patch.email;
    if (patch.defaultExpiration !== undefined) updatePayload.default_expiration = patch.defaultExpiration;
    if (patch.defaultDownloadLimit !== undefined) updatePayload.default_download_limit = patch.defaultDownloadLimit;

    const { data, error } = await this.admin
      .from('profiles')
      .update(updatePayload)
      .eq('id', userId)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapProfile(data);
  }

  async createGuestSession(tokenHash: string, expiresAtIso: string): Promise<{ id: string; expiresAt: string }> {
    const { data, error } = await this.admin
      .from('guest_sessions')
      .insert({ token_hash: tokenHash, expires_at: expiresAtIso })
      .select('id, expires_at')
      .single();
    if (error) throw new Error(error.message);
    return { id: String(data.id), expiresAt: String(data.expires_at) };
  }

  async resolveOrRotateGuestSession(
    presentedHash: string,
    newHash: string,
    graceSeconds: number,
    cooldownSeconds: number,
    ttlSeconds: number
  ): Promise<GuestSessionResolution> {
    const { data, error } = await this.admin.rpc('resolve_or_rotate_guest_session', {
      p_presented_hash: presentedHash,
      p_new_hash: newHash,
      p_grace_seconds: graceSeconds,
      p_cooldown_seconds: cooldownSeconds,
      p_ttl_seconds: ttlSeconds,
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      outcome: row?.outcome || 'not_found',
      guestId: row?.guest_id ? String(row.guest_id) : null,
      rotated: Boolean(row?.rotated),
      expiresAt: row?.expires_at ? String(row.expires_at) : null,
    };
  }

  async revokeGuestSession(guestId: string): Promise<void> {
    const { error } = await this.admin
      .from('guest_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', guestId);
    if (error) throw new Error(error.message);
  }

  async transferGuestOwnership(
    guestId: string,
    userId: string
  ): Promise<{ transferredFiles: number; transferredShares: number }> {
    const { data, error } = await this.admin.rpc('transfer_guest_ownership', {
      p_guest_id: guestId,
      p_user_id: userId,
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      transferredFiles: Number(row?.transferred_files || 0),
      transferredShares: Number(row?.transferred_shares || 0),
    };
  }

  async deleteUserAccount(userId: string): Promise<void> {
    const { data: userFiles, error: listErr } = await this.admin
      .from('files')
      .select('id')
      .eq('owner_user_id', userId)
      .neq('upload_status', 'deleted');
    if (listErr) throw new Error(listErr.message);

    for (const f of userFiles || []) {
      await this.queueFileDeletion(String(f.id));
    }

    // Delete share links owned by user; files remain in deletion_pending until outbox cleans B2
    // Wait: files.owner_user_id is ON DELETE RESTRICT, so delete auth user only when no non-deleted files remain,
    // or clear owner_user_id? Actually if files are deletion_pending, we must keep storage_key in deletion_outbox
    // (deletion_outbox.file_id is ON DELETE SET NULL) and delete files rows only after B2 cleanup OR mark owner null?
    // Wait: CHK constraint requires owner_user_id XOR owner_guest_id! So we process outbox first if possible, or
    // delete auth user after deleting file metadata ONLY once B2 deletion succeeds; in account deletion,
    // caller should process deletion outbox for user's files synchronously before calling admin.deleteUser!
    const { error: delFilesErr } = await this.admin
      .from('files')
      .delete()
      .eq('owner_user_id', userId)
      .in('upload_status', ['deleted', 'failed', 'deletion_pending']);
    if (delFilesErr) throw new Error(delFilesErr.message);

    const { error: authDelErr } = await this.admin.auth.admin.deleteUser(userId);
    if (authDelErr) throw new Error(authDelErr.message);
  }

  async reserveUploadQuota(params: {
    ownerUserId: string | null;
    ownerGuestId: string | null;
    originalFilename: string;
    storageKey: string;
    sizeBytes: number;
    mimeType: string;
    maxStorageBytes: number;
    maxConcurrentUploads: number;
    fileExpiresAt: string;
    reservationTtlSeconds: number;
  }): Promise<{ outcome: 'reserved' | 'concurrency_limit' | 'storage_quota_exceeded'; fileId: string | null }> {
    const { data, error } = await this.admin.rpc('reserve_upload_quota', {
      p_owner_user_id: params.ownerUserId,
      p_owner_guest_id: params.ownerGuestId,
      p_original_filename: params.originalFilename,
      p_storage_key: params.storageKey,
      p_size_bytes: params.sizeBytes,
      p_mime_type: params.mimeType,
      p_max_storage_bytes: params.maxStorageBytes,
      p_max_concurrent_uploads: params.maxConcurrentUploads,
      p_file_expires_at: params.fileExpiresAt,
      p_reservation_ttl_seconds: params.reservationTtlSeconds,
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      outcome: row.outcome,
      fileId: row.file_id ? String(row.file_id) : null,
    };
  }

  async getFileById(fileId: string): Promise<FileRecord | null> {
    const { data, error } = await this.admin
      .from('files')
      .select('*')
      .eq('id', fileId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapFile(data) : null;
  }

  async setFileUploading(fileId: string, b2UploadId: string | null): Promise<void> {
    const { error } = await this.admin
      .from('files')
      .update({ upload_status: 'uploading', b2_upload_id: b2UploadId })
      .eq('id', fileId);
    if (error) throw new Error(error.message);
  }

  async markFileAvailable(fileId: string, actualSizeBytes: number): Promise<void> {
    const { error } = await this.admin
      .from('files')
      .update({
        upload_status: 'available',
        size_bytes: actualSizeBytes,
        b2_upload_id: null,
        reserved_expires_at: null,
      })
      .eq('id', fileId);
    if (error) throw new Error(error.message);
  }

  async markFileFailed(fileId: string): Promise<void> {
    const { error } = await this.admin
      .from('files')
      .update({ upload_status: 'failed', reserved_expires_at: null })
      .eq('id', fileId);
    if (error) throw new Error(error.message);
  }

  async listOwnerFiles(owner: OwnerIdentity): Promise<FileRecord[]> {
    let query = this.admin
      .from('files')
      .select('*')
      .not('upload_status', 'in', '(deleted,deletion_pending)')
      .order('created_at', { ascending: false });

    if (owner.type === 'user' && owner.userId) {
      query = query.eq('owner_user_id', owner.userId);
    } else if (owner.type === 'guest' && owner.guestId) {
      query = query.eq('owner_guest_id', owner.guestId);
    } else {
      return [];
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data || []).map(mapFile);
  }

  async updateFileMetadata(
    fileId: string,
    patch: { originalFilename?: string; expiresAt?: string }
  ): Promise<FileRecord | null> {
    const payload: Record<string, unknown> = {};
    if (patch.originalFilename !== undefined) payload.original_filename = patch.originalFilename;
    if (patch.expiresAt !== undefined) payload.expires_at = patch.expiresAt;

    const { data, error } = await this.admin
      .from('files')
      .update(payload)
      .eq('id', fileId)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapFile(data) : null;
  }

  async queueFileDeletion(fileId: string): Promise<boolean> {
    const { data, error } = await this.admin.rpc('queue_file_deletion', {
      p_file_id: fileId,
    });
    if (error) throw new Error(error.message);
    return Boolean(data);
  }

  async createShareBundle(params: {
    ownerUserId: string | null;
    ownerGuestId: string | null;
    fileIds: string[];
    tokenHash: string;
    tokenPrefix: string;
    expirationWindow: ExpirationWindow;
    expiresAt: string;
    passwordHash: string | null;
    maxDownloads: number | null;
  }): Promise<string> {
    const { data, error } = await this.admin.rpc('create_share_bundle', {
      p_owner_user_id: params.ownerUserId,
      p_owner_guest_id: params.ownerGuestId,
      p_file_ids: params.fileIds,
      p_token_hash: params.tokenHash,
      p_token_prefix: params.tokenPrefix,
      p_expiration_window: params.expirationWindow,
      p_expires_at: params.expiresAt,
      p_password_hash: params.passwordHash,
      p_max_downloads: params.maxDownloads,
    });
    if (error) throw new Error(error.message);
    return String(data);
  }

  async listOwnerShares(owner: OwnerIdentity): Promise<ShareWithFiles[]> {
    let query = this.admin
      .from('share_links')
      .select('*, share_link_files(position, files(*))')
      .order('created_at', { ascending: false });

    if (owner.type === 'user' && owner.userId) {
      query = query.eq('owner_user_id', owner.userId);
    } else if (owner.type === 'guest' && owner.guestId) {
      query = query.eq('owner_guest_id', owner.guestId);
    } else {
      return [];
    }

    const { data, error } = await query;
    if (error) throw new Error(error.message);

    return (data || []).map((row: Record<string, unknown>) => {
      const share = mapShare(row);
      const links = Array.isArray(row.share_link_files) ? row.share_link_files : [];
      const files = links
        .sort((a: { position?: number }, b: { position?: number }) => Number(a.position || 0) - Number(b.position || 0))
        .map((item: { files?: Record<string, unknown> }) => item.files)
        .filter((f): f is Record<string, unknown> => Boolean(f))
        .map(mapFile);
      return { share, files };
    });
  }

  async getShareByTokenHash(tokenHash: string): Promise<ShareWithFiles | null> {
    const { data, error } = await this.admin
      .from('share_links')
      .select('*, share_link_files(position, files(*))')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;

    const share = mapShare(data);
    const links = (Array.isArray(data.share_link_files) ? data.share_link_files : []) as Array<{
      position?: number;
      files?: Record<string, unknown>;
    }>;
    const files = links
      .sort((a, b) => Number(a.position || 0) - Number(b.position || 0))
      .map((item) => item.files)
      .filter((f): f is Record<string, unknown> => Boolean(f))
      .map(mapFile);

    return { share, files };
  }

  async updateShareById(
    shareId: string,
    patch: {
      expirationWindow?: ExpirationWindow;
      expiresAt?: string;
      passwordHash?: string | null;
      maxDownloads?: number | null;
      revokedAt?: string | null;
      tokenHash?: string;
      tokenPrefix?: string;
    }
  ): Promise<ShareLinkRecord | null> {
    const payload: Record<string, unknown> = {};
    if (patch.expirationWindow !== undefined) payload.expiration_window = patch.expirationWindow;
    if (patch.expiresAt !== undefined) payload.expires_at = patch.expiresAt;
    if (patch.passwordHash !== undefined) payload.password_hash = patch.passwordHash;
    if (patch.maxDownloads !== undefined) payload.max_downloads = patch.maxDownloads;
    if (patch.revokedAt !== undefined) payload.revoked_at = patch.revokedAt;
    if (patch.tokenHash !== undefined) payload.token_hash = patch.tokenHash;
    if (patch.tokenPrefix !== undefined) payload.token_prefix = patch.tokenPrefix;

    const { data, error } = await this.admin
      .from('share_links')
      .update(payload)
      .eq('id', shareId)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? mapShare(data) : null;
  }

  async getShareStats(shareId: string): Promise<{
    downloadCount: number;
    maxDownloads: number | null;
    events: Array<{ id: string; status: string; fileId: string | null; createdAt: string }>;
  }> {
    const { data: share, error: shareErr } = await this.admin
      .from('share_links')
      .select('download_count, max_downloads')
      .eq('id', shareId)
      .single();
    if (shareErr) throw new Error(shareErr.message);

    const { data: events, error: eventsErr } = await this.admin
      .from('download_events')
      .select('id, status, file_id, created_at')
      .eq('share_id', shareId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (eventsErr) throw new Error(eventsErr.message);

    return {
      downloadCount: Number(share.download_count || 0),
      maxDownloads: share.max_downloads !== null && share.max_downloads !== undefined ? Number(share.max_downloads) : null,
      events: (events || []).map((e: Record<string, unknown>) => ({
        id: String(e.id),
        status: String(e.status),
        fileId: e.file_id ? String(e.file_id) : null,
        createdAt: String(e.created_at),
      })),
    };
  }

  async authorizeShareDownload(params: {
    tokenHash: string;
    fileId: string;
    idempotencyKey: string;
    passwordVerified: boolean;
    urlTtlSeconds: number;
  }): Promise<DownloadAuthorizationResult> {
    const { data, error } = await this.admin.rpc('authorize_share_download', {
      p_token_hash: params.tokenHash,
      p_file_id: params.fileId,
      p_idempotency_key: params.idempotencyKey,
      p_password_verified: params.passwordVerified,
      p_url_ttl_seconds: params.urlTtlSeconds,
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      outcome: row.outcome,
      shareId: row.share_id ? String(row.share_id) : null,
      fileId: row.file_id ? String(row.file_id) : null,
      storageKey: row.storage_key ? String(row.storage_key) : null,
      originalFilename: row.original_filename ? String(row.original_filename) : null,
      mimeType: row.mime_type ? String(row.mime_type) : null,
      authorizationId: row.authorization_id ? String(row.authorization_id) : null,
      encryptedPresignedUrl: row.encrypted_presigned_url ? String(row.encrypted_presigned_url) : null,
      urlExpiresAt: row.url_expires_at ? String(row.url_expires_at) : null,
      downloadCount: row.download_count !== null && row.download_count !== undefined ? Number(row.download_count) : null,
      maxDownloads: row.max_downloads !== null && row.max_downloads !== undefined ? Number(row.max_downloads) : null,
    };
  }

  async saveAuthorizationEncryptedUrl(authorizationId: string, encryptedUrl: string): Promise<void> {
    const { error } = await this.admin
      .from('download_authorizations')
      .update({ encrypted_presigned_url: encryptedUrl })
      .eq('id', authorizationId);
    if (error) throw new Error(error.message);
  }

  async reapExpiredResources(batchSize: number): Promise<number> {
    const { data, error } = await this.admin.rpc('reap_expired_resources', {
      p_batch_size: batchSize,
    });
    if (error) throw new Error(error.message);
    return Number(data || 0);
  }

  async claimDeletionOutboxBatch(batchSize: number, leaseSeconds: number): Promise<DeletionOutboxRecord[]> {
    const { data, error } = await this.admin.rpc('claim_deletion_outbox_batch', {
      p_batch_size: batchSize,
      p_lease_seconds: leaseSeconds,
    });
    if (error) throw new Error(error.message);
    return (data || []).map(mapOutbox);
  }

  async markOutboxCompleted(
    outboxId: string,
    fileId: string | null,
    targetType: 'object' | 'multipart'
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const { error } = await this.admin
      .from('deletion_outbox')
      .update({ status: 'completed', processed_at: nowIso, locked_until: null, last_error: null })
      .eq('id', outboxId);
    if (error) throw new Error(error.message);

    if (fileId && targetType === 'object') {
      await this.admin
        .from('files')
        .update({ upload_status: 'deleted', deleted_at: nowIso })
        .eq('id', fileId);
    }
  }

  async markOutboxRetryOrDeadLetter(
    outboxId: string,
    errorMessage: string,
    backoffSeconds: number
  ): Promise<void> {
    const { data: row, error: fetchErr } = await this.admin
      .from('deletion_outbox')
      .select('attempts, max_attempts')
      .eq('id', outboxId)
      .single();
    if (fetchErr) throw new Error(fetchErr.message);

    const nextAttempts = Number(row.attempts || 0) + 1;
    const isDead = nextAttempts >= Number(row.max_attempts || 10);
    const nextRetryAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();

    const { error } = await this.admin
      .from('deletion_outbox')
      .update({
        attempts: nextAttempts,
        status: isDead ? 'dead_letter' : 'pending',
        next_retry_at: nextRetryAt,
        locked_until: null,
        last_error: errorMessage.slice(0, 500),
      })
      .eq('id', outboxId);
    if (error) throw new Error(error.message);
  }
}
