export type AppMode = 'preview' | 'production';
export type ExpirationWindow = '24h' | '48h' | '7d';
export type UploadStatus =
  | 'pending'
  | 'uploading'
  | 'available'
  | 'failed'
  | 'deletion_pending'
  | 'deleted';

export type ShareStatus = 'Active' | 'Protected' | 'Expiring' | 'Expired' | 'Revoked';

export interface ProfileRecord {
  id: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
  defaultExpiration: ExpirationWindow;
  defaultDownloadLimit: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuestSessionResolution {
  outcome: 'not_found' | 'revoked' | 'expired' | 'grace_valid' | 'compromised' | 'rotated' | 'valid';
  guestId: string | null;
  rotated: boolean;
  expiresAt: string | null;
}

export interface FileRecord {
  id: string;
  ownerUserId: string | null;
  ownerGuestId: string | null;
  originalFilename: string;
  storageKey: string;
  sizeBytes: number;
  mimeType: string;
  uploadStatus: UploadStatus;
  b2UploadId: string | null;
  reservedExpiresAt: string | null;
  createdAt: string;
  expiresAt: string;
  deletedAt: string | null;
}

export interface ShareLinkRecord {
  id: string;
  fileId: string | null;
  ownerUserId: string | null;
  ownerGuestId: string | null;
  tokenHash: string;
  tokenPrefix: string;
  expirationWindow: ExpirationWindow;
  expiresAt: string;
  passwordHash: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  revokedAt: string | null;
  createdAt: string;
}

export interface ShareWithFiles {
  share: ShareLinkRecord;
  files: FileRecord[];
}

export interface DeletionOutboxRecord {
  id: string;
  targetType: 'object' | 'multipart';
  fileId: string | null;
  storageKey: string;
  b2UploadId: string | null;
  status: 'pending' | 'processing' | 'completed' | 'dead_letter';
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string;
  lockedUntil: string | null;
  lastError: string | null;
  createdAt: string;
  processedAt: string | null;
}

export interface DownloadAuthorizationResult {
  outcome:
    | 'not_found'
    | 'revoked'
    | 'expired'
    | 'password_required'
    | 'file_unavailable'
    | 'reused'
    | 'authorization_expired'
    | 'limit_reached'
    | 'authorized';
  shareId: string | null;
  fileId: string | null;
  storageKey: string | null;
  originalFilename: string | null;
  mimeType: string | null;
  authorizationId: string | null;
  encryptedPresignedUrl: string | null;
  urlExpiresAt: string | null;
  downloadCount: number | null;
  maxDownloads: number | null;
}

export interface OwnerIdentity {
  type: 'user' | 'guest';
  userId: string | null;
  guestId: string | null;
  email?: string;
}

export interface StoragePartInfo {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface HeadObjectResult {
  exists: boolean;
  sizeBytes: number;
  contentType: string;
  etag: string | null;
}

export interface StorageAdapter {
  createMultipartUpload(storageKey: string, mimeType: string): Promise<string>;
  signPutObjectUrl(storageKey: string, mimeType: string, sizeBytes: number, expiresInSec?: number): Promise<string>;
  signUploadPartUrl(
    storageKey: string,
    uploadId: string,
    partNumber: number,
    expectedPartSizeBytes?: number,
    expiresInSec?: number
  ): Promise<string>;
  listParts(storageKey: string, uploadId: string): Promise<StoragePartInfo[]>;
  completeMultipartUpload(
    storageKey: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>
  ): Promise<void>;
  abortMultipartUpload(storageKey: string, uploadId: string): Promise<void>;
  headObject(storageKey: string): Promise<HeadObjectResult>;
  signGetObjectUrl(
    storageKey: string,
    filename: string,
    safeContentType: string,
    expiresInSec?: number
  ): Promise<string>;
  deleteObject(storageKey: string): Promise<void>;
}

export interface DatabaseAdapter {
  // Auth & Guest
  getProfile(userId: string): Promise<ProfileRecord | null>;
  upsertProfile(userId: string, email: string, displayName?: string): Promise<ProfileRecord>;
  updateProfile(
    userId: string,
    patch: Partial<Pick<ProfileRecord, 'displayName' | 'email' | 'defaultExpiration' | 'defaultDownloadLimit'>>
  ): Promise<ProfileRecord>;
  createGuestSession(tokenHash: string, expiresAtIso: string): Promise<{ id: string; expiresAt: string }>;
  resolveOrRotateGuestSession(
    presentedHash: string,
    newHash: string,
    graceSeconds: number,
    cooldownSeconds: number,
    ttlSeconds: number
  ): Promise<GuestSessionResolution>;
  revokeGuestSession(guestId: string): Promise<void>;
  transferGuestOwnership(
    guestId: string,
    userId: string
  ): Promise<{ transferredFiles: number; transferredShares: number }>;
  deleteUserAccount(userId: string): Promise<void>;

  // Uploads & Files
  reserveUploadQuota(params: {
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
  }): Promise<{ outcome: 'reserved' | 'concurrency_limit' | 'storage_quota_exceeded'; fileId: string | null }>;
  getFileById(fileId: string): Promise<FileRecord | null>;
  setFileUploading(fileId: string, b2UploadId: string | null): Promise<void>;
  markFileAvailable(fileId: string, actualSizeBytes: number): Promise<boolean>;
  markFileFailed(fileId: string): Promise<void>;
  listOwnerFiles(owner: OwnerIdentity): Promise<FileRecord[]>;
  updateFileMetadata(
    fileId: string,
    patch: { originalFilename?: string; expiresAt?: string }
  ): Promise<FileRecord | null>;
  queueFileDeletion(fileId: string, overrideB2UploadId?: string | null): Promise<boolean>;

  // Shares & Downloads
  createShareBundle(params: {
    ownerUserId: string | null;
    ownerGuestId: string | null;
    fileIds: string[];
    tokenHash: string;
    tokenPrefix: string;
    expirationWindow: ExpirationWindow;
    expiresAt: string;
    passwordHash: string | null;
    maxDownloads: number | null;
  }): Promise<string>;
  listOwnerShares(owner: OwnerIdentity): Promise<ShareWithFiles[]>;
  getShareByTokenHash(tokenHash: string): Promise<ShareWithFiles | null>;
  updateShareById(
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
  ): Promise<ShareLinkRecord | null>;
  getShareStats(shareId: string): Promise<{
    downloadCount: number;
    maxDownloads: number | null;
    events: Array<{ id: string; status: string; fileId: string | null; createdAt: string }>;
  }>;
  authorizeShareDownload(params: {
    tokenHash: string;
    fileId: string;
    idempotencyKey: string;
    passwordVerified: boolean;
    urlTtlSeconds: number;
  }): Promise<DownloadAuthorizationResult>;
  saveAuthorizationEncryptedUrl(authorizationId: string, encryptedUrl: string): Promise<void>;

  // Cleanup & Outbox
  reapExpiredResources(batchSize: number): Promise<number>;
  claimDeletionOutboxBatch(batchSize: number, leaseSeconds: number): Promise<DeletionOutboxRecord[]>;
  markOutboxCompleted(outboxId: string, fileId: string | null, targetType: 'object' | 'multipart'): Promise<void>;
  markOutboxRetryOrDeadLetter(outboxId: string, errorMessage: string, backoffSeconds: number): Promise<void>;
}
