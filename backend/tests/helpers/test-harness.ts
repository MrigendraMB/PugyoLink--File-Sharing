import crypto from 'crypto';
import type http from 'http';
import type { AddressInfo } from 'net';
import { createBackendApp, signPreviewBearerJwt, verifyPreviewBearerJwt } from '../../src/app.ts';
import type { AppConfig } from '../../src/config/env.ts';
import type { CleanupService } from '../../src/services/cleanup.service.ts';
import type {
  DatabaseAdapter,
  DeletionOutboxRecord,
  DownloadAuthorizationResult,
  ExpirationWindow,
  FileRecord,
  GuestSessionResolution,
  HeadObjectResult,
  OwnerIdentity,
  ProfileRecord,
  ShareLinkRecord,
  ShareWithFiles,
  StorageAdapter,
  StoragePartInfo,
} from '../../src/types/index.ts';
import { buildAttachmentContentDisposition } from '../../src/utils/filename.ts';

export class InMemoryTestDatabase implements DatabaseAdapter {
  public profiles = new Map<string, ProfileRecord>();
  public guestSessions: Array<{
    id: string;
    tokenHash: string;
    prevTokenHash: string | null;
    prevTokenGraceUntil: string | null;
    lastRotatedAt: string;
    revokedAt: string | null;
    expiresAt: string;
    createdAt: string;
    lastSeenAt: string;
  }> = [];
  public files: FileRecord[] = [];
  public shareLinks: ShareLinkRecord[] = [];
  public shareLinkFiles: Array<{ shareId: string; fileId: string; position: number }> = [];
  public downloadAuthorizations: Array<{
    id: string;
    shareId: string;
    fileId: string;
    idempotencyKey: string;
    encryptedPresignedUrl: string | null;
    authorizedAt: string;
    urlExpiresAt: string;
  }> = [];
  public downloadEvents: Array<{
    id: string;
    shareId: string;
    fileId: string | null;
    status: string;
    createdAt: string;
  }> = [];
  public deletionOutbox: DeletionOutboxRecord[] = [];
  public nowOffsetMs = 0;

  private nowMs(): number {
    return Date.now() + this.nowOffsetMs;
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  async getProfile(userId: string): Promise<ProfileRecord | null> {
    return this.profiles.get(userId) || null;
  }

  async upsertProfile(userId: string, email: string, displayName?: string): Promise<ProfileRecord> {
    const existing = this.profiles.get(userId);
    if (existing) return existing;
    const created: ProfileRecord = {
      id: userId,
      displayName: displayName || email.split('@')[0] || 'User',
      email,
      avatarUrl: null,
      defaultExpiration: '24h',
      defaultDownloadLimit: null,
      createdAt: this.nowIso(),
      updatedAt: this.nowIso(),
    };
    this.profiles.set(userId, created);
    return created;
  }

  async updateProfile(
    userId: string,
    patch: Partial<Pick<ProfileRecord, 'displayName' | 'email' | 'defaultExpiration' | 'defaultDownloadLimit'>>
  ): Promise<ProfileRecord> {
    const existing = this.profiles.get(userId);
    if (!existing) throw new Error('Profile not found');
    const updated = { ...existing, ...patch, updatedAt: this.nowIso() };
    this.profiles.set(userId, updated);
    return updated;
  }

  async createGuestSession(tokenHash: string, expiresAtIso: string): Promise<{ id: string; expiresAt: string }> {
    const now = this.nowIso();
    const id = crypto.randomUUID();
    this.guestSessions.push({
      id,
      tokenHash,
      prevTokenHash: null,
      prevTokenGraceUntil: null,
      lastRotatedAt: now,
      revokedAt: null,
      expiresAt: expiresAtIso,
      createdAt: now,
      lastSeenAt: now,
    });
    return { id, expiresAt: expiresAtIso };
  }

  async resolveOrRotateGuestSession(
    presentedHash: string,
    newHash: string,
    graceSeconds: number,
    cooldownSeconds: number,
    ttlSeconds: number
  ): Promise<GuestSessionResolution> {
    const row = this.guestSessions.find(
      (g) => g.tokenHash === presentedHash || g.prevTokenHash === presentedHash
    );
    if (!row) return { outcome: 'not_found', guestId: null, rotated: false, expiresAt: null };
    if (row.revokedAt) return { outcome: 'revoked', guestId: null, rotated: false, expiresAt: null };
    if (new Date(row.expiresAt).getTime() <= this.nowMs()) {
      return { outcome: 'expired', guestId: null, rotated: false, expiresAt: null };
    }

    if (row.prevTokenHash === presentedHash && row.tokenHash !== presentedHash) {
      if (row.prevTokenGraceUntil && new Date(row.prevTokenGraceUntil).getTime() > this.nowMs()) {
        row.lastSeenAt = this.nowIso();
        return { outcome: 'grace_valid', guestId: row.id, rotated: false, expiresAt: row.expiresAt };
      }
      row.revokedAt = this.nowIso();
      return { outcome: 'compromised', guestId: null, rotated: false, expiresAt: null };
    }

    if (new Date(row.lastRotatedAt).getTime() + cooldownSeconds * 1000 <= this.nowMs()) {
      row.prevTokenHash = row.tokenHash;
      row.prevTokenGraceUntil = new Date(this.nowMs() + graceSeconds * 1000).toISOString();
      row.tokenHash = newHash;
      row.lastRotatedAt = this.nowIso();
      row.lastSeenAt = this.nowIso();
      const candidateExp = new Date(this.nowMs() + ttlSeconds * 1000).toISOString();
      if (candidateExp > row.expiresAt) row.expiresAt = candidateExp;
      return { outcome: 'rotated', guestId: row.id, rotated: true, expiresAt: row.expiresAt };
    }

    row.lastSeenAt = this.nowIso();
    return { outcome: 'valid', guestId: row.id, rotated: false, expiresAt: row.expiresAt };
  }

  async revokeGuestSession(guestId: string): Promise<void> {
    const row = this.guestSessions.find((g) => g.id === guestId);
    if (row) row.revokedAt = this.nowIso();
  }

  async transferGuestOwnership(
    guestId: string,
    userId: string
  ): Promise<{ transferredFiles: number; transferredShares: number }> {
    const g = this.guestSessions.find((s) => s.id === guestId);
    if (!g || g.revokedAt || new Date(g.expiresAt).getTime() <= this.nowMs()) {
      return { transferredFiles: 0, transferredShares: 0 };
    }
    let transferredFiles = 0;
    for (const f of this.files) {
      if (f.ownerGuestId === guestId && f.uploadStatus !== 'deleted') {
        f.ownerUserId = userId;
        f.ownerGuestId = null;
        transferredFiles += 1;
      }
    }
    let transferredShares = 0;
    for (const s of this.shareLinks) {
      if (s.ownerGuestId === guestId) {
        s.ownerUserId = userId;
        s.ownerGuestId = null;
        transferredShares += 1;
      }
    }
    g.revokedAt = this.nowIso();
    return { transferredFiles, transferredShares };
  }

  async deleteUserAccount(userId: string): Promise<void> {
    for (const f of this.files) {
      if (f.ownerUserId === userId && f.uploadStatus !== 'deleted') {
        await this.queueFileDeletion(f.id);
      }
    }
    this.files = this.files.filter((f) => f.ownerUserId !== userId);
    this.shareLinks = this.shareLinks.filter((s) => s.ownerUserId !== userId);
    this.profiles.delete(userId);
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
    const owned = this.files.filter(
      (f) =>
        (params.ownerUserId ? f.ownerUserId === params.ownerUserId : f.ownerGuestId === params.ownerGuestId) &&
        ['pending', 'uploading', 'available'].includes(f.uploadStatus)
    );
    const active = owned.filter((f) => f.uploadStatus === 'pending' || f.uploadStatus === 'uploading').length;
    if (active >= params.maxConcurrentUploads) {
      return { outcome: 'concurrency_limit', fileId: null };
    }
    const used = owned.reduce((acc, f) => acc + f.sizeBytes, 0);
    if (used + params.sizeBytes > params.maxStorageBytes) {
      return { outcome: 'storage_quota_exceeded', fileId: null };
    }

    const fileId = crypto.randomUUID();
    this.files.unshift({
      id: fileId,
      ownerUserId: params.ownerUserId,
      ownerGuestId: params.ownerGuestId,
      originalFilename: params.originalFilename,
      storageKey: params.storageKey,
      sizeBytes: params.sizeBytes,
      mimeType: params.mimeType,
      uploadStatus: 'pending',
      b2UploadId: null,
      reservedExpiresAt: new Date(this.nowMs() + params.reservationTtlSeconds * 1000).toISOString(),
      createdAt: this.nowIso(),
      expiresAt: params.fileExpiresAt,
      deletedAt: null,
    });
    return { outcome: 'reserved', fileId };
  }

  async getFileById(fileId: string): Promise<FileRecord | null> {
    return this.files.find((f) => f.id === fileId) || null;
  }

  async setFileUploading(fileId: string, b2UploadId: string | null): Promise<void> {
    const f = this.files.find((item) => item.id === fileId);
    if (f) {
      f.uploadStatus = 'uploading';
      f.b2UploadId = b2UploadId;
    }
  }

  async markFileAvailable(fileId: string, actualSizeBytes: number): Promise<boolean> {
    const f = this.files.find((item) => item.id === fileId);
    if (!f || (f.uploadStatus !== 'pending' && f.uploadStatus !== 'uploading')) {
      return false;
    }
    f.uploadStatus = 'available';
    f.sizeBytes = actualSizeBytes;
    f.b2UploadId = null;
    f.reservedExpiresAt = null;
    return true;
  }

  async markFileFailed(fileId: string): Promise<void> {
    const f = this.files.find((item) => item.id === fileId);
    if (f) {
      f.uploadStatus = 'failed';
      f.b2UploadId = null;
      f.reservedExpiresAt = null;
    }
  }

  async listOwnerFiles(owner: OwnerIdentity): Promise<FileRecord[]> {
    return this.files.filter((f) => {
      if (f.uploadStatus === 'deleted' || f.uploadStatus === 'deletion_pending') return false;
      return owner.type === 'user' ? f.ownerUserId === owner.userId : f.ownerGuestId === owner.guestId;
    });
  }

  async updateFileMetadata(
    fileId: string,
    patch: { originalFilename?: string; expiresAt?: string }
  ): Promise<FileRecord | null> {
    const f = this.files.find((item) => item.id === fileId);
    if (!f) return null;
    if (patch.originalFilename !== undefined) f.originalFilename = patch.originalFilename;
    if (patch.expiresAt !== undefined) f.expiresAt = patch.expiresAt;
    return f;
  }

  async queueFileDeletion(fileId: string, overrideB2UploadId?: string | null): Promise<boolean> {
    const f = this.files.find((item) => item.id === fileId);
    if (!f || f.uploadStatus === 'deleted') return false;

    const effectiveUploadId = f.b2UploadId || (overrideB2UploadId ? overrideB2UploadId : null);
    if (effectiveUploadId && !f.b2UploadId) {
      f.b2UploadId = effectiveUploadId;
    }

    const enqueue = (targetType: 'object' | 'multipart', b2UploadId: string | null) => {
      const dup = this.deletionOutbox.find(
        (o) =>
          o.targetType === targetType &&
          o.storageKey === f.storageKey &&
          (o.b2UploadId || '') === (b2UploadId || '') &&
          (o.status === 'pending' || o.status === 'processing')
      );
      if (!dup) {
        this.deletionOutbox.push({
          id: crypto.randomUUID(),
          targetType,
          fileId: f.id,
          storageKey: f.storageKey,
          b2UploadId,
          status: 'pending',
          attempts: 0,
          maxAttempts: 10,
          nextRetryAt: this.nowIso(),
          lockedUntil: null,
          lastError: null,
          createdAt: this.nowIso(),
          processedAt: null,
        });
      }
    };

    if (effectiveUploadId) {
      enqueue('multipart', effectiveUploadId);
    }
    enqueue('object', null);

    f.uploadStatus = 'deletion_pending';
    f.reservedExpiresAt = null;
    f.deletedAt = f.deletedAt || this.nowIso();

    const linkedShareIds = new Set(this.shareLinkFiles.filter((l) => l.fileId === f.id).map((l) => l.shareId));
    for (const s of this.shareLinks) {
      if (linkedShareIds.has(s.id) && !s.revokedAt) s.revokedAt = this.nowIso();
    }
    return true;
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
    const uniqueIds = Array.from(new Set(params.fileIds));
    const files = uniqueIds.map((id) => this.files.find((f) => f.id === id)).filter(Boolean) as FileRecord[];
    if (files.length !== uniqueIds.length) throw new Error('OWNERSHIP_OR_AVAILABILITY_ERROR');
    for (const f of files) {
      const owned = params.ownerUserId ? f.ownerUserId === params.ownerUserId : f.ownerGuestId === params.ownerGuestId;
      if (!owned || f.uploadStatus !== 'available' || new Date(f.expiresAt).getTime() <= this.nowMs()) {
        throw new Error('OWNERSHIP_OR_AVAILABILITY_ERROR');
      }
    }
    const shareId = crypto.randomUUID();
    this.shareLinks.unshift({
      id: shareId,
      fileId: uniqueIds[0],
      ownerUserId: params.ownerUserId,
      ownerGuestId: params.ownerGuestId,
      tokenHash: params.tokenHash,
      tokenPrefix: params.tokenPrefix,
      expirationWindow: params.expirationWindow,
      expiresAt: params.expiresAt,
      passwordHash: params.passwordHash,
      maxDownloads: params.maxDownloads,
      downloadCount: 0,
      revokedAt: null,
      createdAt: this.nowIso(),
    });
    uniqueIds.forEach((fid, idx) => {
      this.shareLinkFiles.push({ shareId, fileId: fid, position: idx });
    });
    return shareId;
  }

  async listOwnerShares(owner: OwnerIdentity): Promise<ShareWithFiles[]> {
    return this.shareLinks
      .filter((s) => (owner.type === 'user' ? s.ownerUserId === owner.userId : s.ownerGuestId === owner.guestId))
      .map((share) => ({
        share,
        files: this.shareLinkFiles
          .filter((l) => l.shareId === share.id)
          .sort((a, b) => a.position - b.position)
          .map((l) => this.files.find((f) => f.id === l.fileId))
          .filter((f): f is FileRecord => Boolean(f)),
      }));
  }

  async getShareByTokenHash(tokenHash: string): Promise<ShareWithFiles | null> {
    const share = this.shareLinks.find((s) => s.tokenHash === tokenHash);
    if (!share) return null;
    const files = this.shareLinkFiles
      .filter((l) => l.shareId === share.id)
      .sort((a, b) => a.position - b.position)
      .map((l) => this.files.find((f) => f.id === l.fileId))
      .filter((f): f is FileRecord => Boolean(f));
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
    const s = this.shareLinks.find((item) => item.id === shareId);
    if (!s) return null;
    if (patch.expirationWindow !== undefined) s.expirationWindow = patch.expirationWindow;
    if (patch.expiresAt !== undefined) s.expiresAt = patch.expiresAt;
    if (patch.passwordHash !== undefined) s.passwordHash = patch.passwordHash;
    if (patch.maxDownloads !== undefined) s.maxDownloads = patch.maxDownloads;
    if (patch.revokedAt !== undefined) s.revokedAt = patch.revokedAt;
    if (patch.tokenHash !== undefined) s.tokenHash = patch.tokenHash;
    if (patch.tokenPrefix !== undefined) s.tokenPrefix = patch.tokenPrefix;
    return s;
  }

  async getShareStats(shareId: string) {
    const s = this.shareLinks.find((item) => item.id === shareId);
    if (!s) throw new Error('Share not found');
    return {
      downloadCount: s.downloadCount,
      maxDownloads: s.maxDownloads,
      events: this.downloadEvents.filter((e) => e.shareId === shareId).slice(-50).reverse(),
    };
  }

  async authorizeShareDownload(params: {
    tokenHash: string;
    fileId: string;
    idempotencyKey: string;
    passwordVerified: boolean;
    urlTtlSeconds: number;
  }): Promise<DownloadAuthorizationResult> {
    const share = this.shareLinks.find((s) => s.tokenHash === params.tokenHash);
    if (!share) {
      return {
        outcome: 'not_found',
        shareId: null,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: null,
        maxDownloads: null,
      };
    }

    const log = (status: string) =>
      this.downloadEvents.push({
        id: crypto.randomUUID(),
        shareId: share.id,
        fileId: params.fileId,
        status,
        createdAt: this.nowIso(),
      });

    if (share.revokedAt) {
      log('denied_revoked');
      return {
        outcome: 'revoked',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    if (new Date(share.expiresAt).getTime() <= this.nowMs()) {
      log('denied_expired');
      return {
        outcome: 'expired',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    if (share.passwordHash && !params.passwordVerified) {
      log('denied_password');
      return {
        outcome: 'password_required',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    const linked = this.shareLinkFiles.some((l) => l.shareId === share.id && l.fileId === params.fileId);
    const file = linked ? this.files.find((f) => f.id === params.fileId) : undefined;
    if (!file || file.uploadStatus !== 'available' || new Date(file.expiresAt).getTime() <= this.nowMs()) {
      log('denied_expired');
      return {
        outcome: 'file_unavailable',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    const existing = this.downloadAuthorizations.find(
      (a) => a.shareId === share.id && a.fileId === file.id && a.idempotencyKey === params.idempotencyKey
    );
    if (existing) {
      if (new Date(existing.urlExpiresAt).getTime() > this.nowMs()) {
        log('idempotent_replay');
        return {
          outcome: 'reused',
          shareId: share.id,
          fileId: file.id,
          storageKey: file.storageKey,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          authorizationId: existing.id,
          encryptedPresignedUrl: existing.encryptedPresignedUrl,
          urlExpiresAt: existing.urlExpiresAt,
          downloadCount: share.downloadCount,
          maxDownloads: share.maxDownloads,
        };
      }
      return {
        outcome: 'authorization_expired',
        shareId: share.id,
        fileId: file.id,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: existing.id,
        encryptedPresignedUrl: null,
        urlExpiresAt: existing.urlExpiresAt,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) {
      log('denied_limit');
      return {
        outcome: 'limit_reached',
        shareId: share.id,
        fileId: file.id,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    share.downloadCount += 1;
    const urlExpiresAt = new Date(this.nowMs() + params.urlTtlSeconds * 1000).toISOString();
    const authId = crypto.randomUUID();
    this.downloadAuthorizations.push({
      id: authId,
      shareId: share.id,
      fileId: file.id,
      idempotencyKey: params.idempotencyKey,
      encryptedPresignedUrl: null,
      authorizedAt: this.nowIso(),
      urlExpiresAt,
    });
    log('authorized');
    return {
      outcome: 'authorized',
      shareId: share.id,
      fileId: file.id,
      storageKey: file.storageKey,
      originalFilename: file.originalFilename,
      mimeType: file.mimeType,
      authorizationId: authId,
      encryptedPresignedUrl: null,
      urlExpiresAt,
      downloadCount: share.downloadCount,
      maxDownloads: share.maxDownloads,
    };
  }

  async saveAuthorizationEncryptedUrl(authorizationId: string, encryptedUrl: string): Promise<void> {
    const row = this.downloadAuthorizations.find((a) => a.id === authorizationId);
    if (row) row.encryptedPresignedUrl = encryptedUrl;
  }

  async reapExpiredResources(batchSize: number): Promise<number> {
    const now = this.nowMs();
    const candidates = this.files
      .filter(
        (f) =>
          ((f.uploadStatus === 'pending' || f.uploadStatus === 'uploading') &&
            f.reservedExpiresAt &&
            new Date(f.reservedExpiresAt).getTime() <= now) ||
          (f.uploadStatus === 'available' && new Date(f.expiresAt).getTime() <= now)
      )
      .slice(0, batchSize);
    let count = 0;
    for (const f of candidates) {
      if (await this.queueFileDeletion(f.id)) count += 1;
    }
    return count;
  }

  async claimDeletionOutboxBatch(batchSize: number, leaseSeconds: number): Promise<DeletionOutboxRecord[]> {
    const now = this.nowMs();
    const claimed = this.deletionOutbox
      .filter(
        (o) =>
          (o.status === 'pending' && new Date(o.nextRetryAt).getTime() <= now) ||
          (o.status === 'processing' && o.lockedUntil && new Date(o.lockedUntil).getTime() <= now)
      )
      .slice(0, batchSize);
    const leaseIso = new Date(now + leaseSeconds * 1000).toISOString();
    for (const item of claimed) {
      item.status = 'processing';
      item.lockedUntil = leaseIso;
    }
    return claimed.map((c) => ({ ...c }));
  }

  async markOutboxCompleted(
    outboxId: string,
    fileId: string | null,
    _targetType: 'object' | 'multipart'
  ): Promise<void> {
    const item = this.deletionOutbox.find((o) => o.id === outboxId);
    if (item) {
      item.status = 'completed';
      item.processedAt = this.nowIso();
      item.lockedUntil = null;
      item.lastError = null;
    }
    if (fileId) {
      const hasRemaining = this.deletionOutbox.some(
        (o) =>
          o.fileId === fileId &&
          (o.status === 'pending' || o.status === 'processing' || o.status === 'dead_letter')
      );
      if (!hasRemaining) {
        const f = this.files.find((file) => file.id === fileId);
        if (f) {
          f.uploadStatus = 'deleted';
          f.b2UploadId = null;
          f.deletedAt = f.deletedAt || this.nowIso();
        }
      }
    }
  }

  async markOutboxRetryOrDeadLetter(
    outboxId: string,
    errorMessage: string,
    backoffSeconds: number
  ): Promise<void> {
    const item = this.deletionOutbox.find((o) => o.id === outboxId);
    if (!item) return;
    item.attempts += 1;
    item.status = item.attempts >= item.maxAttempts ? 'dead_letter' : 'pending';
    item.nextRetryAt = new Date(this.nowMs() + backoffSeconds * 1000).toISOString();
    item.lockedUntil = null;
    item.lastError = errorMessage;
  }
}

export class InMemoryTestStorage implements StorageAdapter {
  public objects = new Map<string, { data: Buffer; contentType: string }>();
  public multiparts = new Map<string, { storageKey: string; parts: Map<number, { data: Buffer; etag: string }> }>();
  public failDeleteOnce = false;
  public failDeleteAlways = false;
  public failCreateMultipart = false;
  public failSignPartOnce = false;
  public failAbortOnce = false;
  public failAbortAlways = false;
  public abortCallCount = 0;
  public deleteDelayMs = 0;
  public deleteCallCount = 0;
  public lastSignedGetParams: Array<{ storageKey: string; filename: string; safeContentType: string }> = [];

  async createMultipartUpload(storageKey: string): Promise<string> {
    if (this.failCreateMultipart) {
      throw new Error('Simulated B2 CreateMultipartUpload failure');
    }
    const id = `mpu_${crypto.randomUUID()}`;
    this.multiparts.set(id, { storageKey, parts: new Map() });
    return id;
  }

  async signPutObjectUrl(storageKey: string, mimeType: string, sizeBytes: number): Promise<string> {
    return `https://b2.mock.local/put/${encodeURIComponent(storageKey)}?ct=${encodeURIComponent(mimeType)}&len=${sizeBytes}`;
  }

  async signUploadPartUrl(
    storageKey: string,
    uploadId: string,
    partNumber: number,
    expectedPartSizeBytes?: number
  ): Promise<string> {
    if (this.failSignPartOnce) {
      this.failSignPartOnce = false;
      throw new Error('Simulated UploadPart presign failure');
    }
    return `https://b2.mock.local/part/${encodeURIComponent(storageKey)}?uploadId=${uploadId}&part=${partNumber}&len=${expectedPartSizeBytes ?? ''}`;
  }

  putFakeObject(storageKey: string, data: Buffer, contentType = 'application/octet-stream') {
    this.objects.set(storageKey, { data, contentType });
  }

  putFakePart(uploadId: string, partNumber: number, data: Buffer) {
    const mp = this.multiparts.get(uploadId);
    if (!mp) throw new Error('NoSuchUpload');
    const etag = `"${crypto.createHash('md5').update(data).digest('hex')}"`;
    mp.parts.set(partNumber, { data, etag });
  }

  async listParts(_storageKey: string, uploadId: string): Promise<StoragePartInfo[]> {
    const mp = this.multiparts.get(uploadId);
    if (!mp) return [];
    return Array.from(mp.parts.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([partNumber, p]) => ({
        partNumber,
        etag: p.etag,
        sizeBytes: p.data.length,
      }));
  }

  async completeMultipartUpload(
    storageKey: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>
  ): Promise<void> {
    const mp = this.multiparts.get(uploadId);
    if (!mp) throw new Error('NoSuchUpload');
    const bufs: Buffer[] = [];
    for (const part of parts.sort((a, b) => a.partNumber - b.partNumber)) {
      const stored = mp.parts.get(part.partNumber);
      if (!stored || stored.etag !== part.etag) {
        throw new Error(`Invalid part ${part.partNumber}`);
      }
      bufs.push(stored.data);
    }
    this.objects.set(storageKey, { data: Buffer.concat(bufs), contentType: 'application/octet-stream' });
    this.multiparts.delete(uploadId);
  }

  async abortMultipartUpload(_storageKey: string, uploadId: string): Promise<void> {
    this.abortCallCount += 1;
    if (this.failAbortAlways) {
      throw new Error('Simulated persistent B2 AbortMultipartUpload 503');
    }
    if (this.failAbortOnce) {
      this.failAbortOnce = false;
      throw new Error('Simulated transient B2 AbortMultipartUpload 503');
    }
    this.multiparts.delete(uploadId);
  }

  async headObject(storageKey: string): Promise<HeadObjectResult> {
    const obj = this.objects.get(storageKey);
    if (!obj) return { exists: false, sizeBytes: 0, contentType: 'application/octet-stream', etag: null };
    return {
      exists: true,
      sizeBytes: obj.data.length,
      contentType: obj.contentType,
      etag: `"${crypto.createHash('md5').update(obj.data).digest('hex')}"`,
    };
  }

  async signGetObjectUrl(
    storageKey: string,
    filename: string,
    safeContentType: string,
    expiresInSec = 60
  ): Promise<string> {
    this.lastSignedGetParams.push({ storageKey, filename, safeContentType });
    const disp = encodeURIComponent(buildAttachmentContentDisposition(filename));
    return `https://b2.mock.local/get/${encodeURIComponent(storageKey)}?nonce=${crypto.randomUUID()}&response-content-disposition=${disp}&response-content-type=${encodeURIComponent(safeContentType)}&expires=${expiresInSec}`;
  }

  async deleteObject(storageKey: string): Promise<void> {
    this.deleteCallCount += 1;
    if (this.deleteDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.deleteDelayMs));
    }
    if (this.failDeleteAlways) {
      throw new Error('Simulated persistent B2 503 outage');
    }
    if (this.failDeleteOnce) {
      this.failDeleteOnce = false;
      throw new Error('Simulated transient B2 503 error');
    }
    this.objects.delete(storageKey);
  }
}

export async function createTestHarness(configOverrides: Partial<AppConfig> = {}) {
  const db = new InMemoryTestDatabase();
  const storage = new InMemoryTestStorage();
  const signingSecret = 'test-signing-secret-0123456789abcdef';

  const config: AppConfig = {
    appMode: 'preview',
    port: 0,
    appUrl: 'http://localhost:3000',
    apiUrl: 'http://localhost:3000',
    sessionSigningSecret: signingSecret,
    csrfSecret: 'test-csrf-secret-0123456789abcdef',
    cronSecret: 'test-cron-secret-0123456789abcdef',
    guestCookieCrossSite: false,
    isProduction: false,
    enableInProcessCleanup: false,
    cleanupIntervalMs: 60_000,
    cleanupBatchSize: 50,
    quotas: {
      maxFileSizeBytes: 50 * 1024 * 1024,
      maxFilesPerShare: 10,
      maxActiveStorageBytesGuest: 25 * 1024 * 1024,
      maxActiveStorageBytesUser: 100 * 1024 * 1024,
      maxConcurrentUploads: 3,
      ...(configOverrides.quotas || {}),
    },
    supabase: {
      url: '',
      anonKey: '',
      serviceRoleKey: '',
      isConfigured: false,
    },
    b2: {
      endpoint: '',
      region: '',
      bucketName: '',
      accessKeyId: '',
      secretAccessKey: '',
      signContentLength: true,
      isConfigured: false,
    },
    rateLimit: {
      redisRestUrl: '',
      redisRestToken: '',
      isDistributedConfigured: false,
    },
    frontend: {
      viteSupabaseUrl: '',
      viteSupabaseAnonKey: '',
      isConfigured: false,
    },
    missingEnvVars: [],
    ...configOverrides,
  };

  const verifyJwt = async (jwt: string) => verifyPreviewBearerJwt(signingSecret, jwt);

  const { app, cleanupService, rateLimiter } = createBackendApp({
    config,
    db,
    storage,
    verifyJwt,
  });

  const server: http.Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const issueUserJwt = async (userId: string, email: string, displayName = 'Tester') => {
    await db.upsertProfile(userId, email, displayName);
    return signPreviewBearerJwt(signingSecret, { userId, email, displayName });
  };

  const close = () =>
    new Promise<void>((resolve, reject) => {
      rateLimiter.dispose();
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return {
    baseUrl,
    config,
    db,
    storage,
    cleanupService: cleanupService as CleanupService,
    rateLimiter,
    issueUserJwt,
    close,
  };
}

export function extractCookiePair(res: Response): string {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookies) {
    if (c.startsWith('pugyo_guest=')) {
      return c.split(';')[0];
    }
  }
  return '';
}
