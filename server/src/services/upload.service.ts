import crypto from 'crypto';
import type { AppConfig } from '../config/env.ts';
import type { DatabaseAdapter, ExpirationWindow, FileRecord, OwnerIdentity, StorageAdapter } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';
import { generateServerStorageKey, sanitizeFilename, sanitizeMimeType } from '../utils/filename.ts';
import type { CleanupService } from './cleanup.service.ts';

export const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MiB (B2 minimum part size)
export const DEFAULT_PART_SIZE_BYTES = 5 * 1024 * 1024;
const RESERVATION_TTL_SECONDS = 2 * 60 * 60; // 2 hours

export function computeExpirationDate(window: ExpirationWindow, fromMs = Date.now()): string {
  const hours = window === '7d' ? 168 : window === '48h' ? 48 : 24;
  return new Date(fromMs + hours * 3600 * 1000).toISOString();
}

export function assertFileOwnership(file: FileRecord | null, owner: OwnerIdentity): FileRecord {
  if (!file || file.uploadStatus === 'deleted') {
    throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
  }
  const matches =
    owner.type === 'user'
      ? Boolean(owner.userId && file.ownerUserId === owner.userId)
      : Boolean(owner.guestId && file.ownerGuestId === owner.guestId);
  if (!matches) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this file.');
  }
  return file;
}

export class UploadService {
  private readonly config: AppConfig;
  private readonly db: DatabaseAdapter;
  private readonly storage: StorageAdapter;
  private readonly cleanupService?: CleanupService;

  constructor(
    config: AppConfig,
    db: DatabaseAdapter,
    storage: StorageAdapter,
    cleanupService?: CleanupService
  ) {
    this.config = config;
    this.db = db;
    this.storage = storage;
    this.cleanupService = cleanupService;
  }

  async initiateUpload(
    owner: OwnerIdentity,
    input: {
      filename: string;
      sizeBytes: number;
      mimeType?: string;
      expirationWindow: ExpirationWindow;
    }
  ) {
    if (input.sizeBytes <= 0 || input.sizeBytes > this.config.quotas.maxFileSizeBytes) {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        `File exceeds maximum allowed size of ${this.config.quotas.maxFileSizeBytes} bytes.`
      );
    }

    const ownerId = owner.type === 'user' ? owner.userId! : owner.guestId!;
    const sanitizedName = sanitizeFilename(input.filename);
    const sanitizedMime = sanitizeMimeType(input.mimeType);
    const serverKeyUuid = crypto.randomUUID();
    const storageKey = generateServerStorageKey(owner.type, ownerId, serverKeyUuid);

    const maxStorageBytes =
      owner.type === 'user'
        ? this.config.quotas.maxActiveStorageBytesUser
        : this.config.quotas.maxActiveStorageBytesGuest;

    const reservation = await this.db.reserveUploadQuota({
      ownerUserId: owner.type === 'user' ? owner.userId : null,
      ownerGuestId: owner.type === 'guest' ? owner.guestId : null,
      originalFilename: sanitizedName,
      storageKey,
      sizeBytes: input.sizeBytes,
      mimeType: sanitizedMime,
      maxStorageBytes,
      maxConcurrentUploads: this.config.quotas.maxConcurrentUploads,
      fileExpiresAt: computeExpirationDate(input.expirationWindow),
      reservationTtlSeconds: RESERVATION_TTL_SECONDS,
    });

    if (reservation.outcome === 'concurrency_limit') {
      throw new AppError(
        429,
        'CONCURRENCY_LIMIT',
        'Maximum concurrent uploads reached. Finish or cancel an active upload first.'
      );
    }
    if (reservation.outcome === 'storage_quota_exceeded' || !reservation.fileId) {
      throw new AppError(
        413,
        'STORAGE_QUOTA_EXCEEDED',
        'Active storage quota exceeded. Remove older files or sign in for additional quota.'
      );
    }

    const fileId = reservation.fileId;
    const isMultipart = input.sizeBytes > MULTIPART_THRESHOLD_BYTES;

    try {
      if (isMultipart) {
        const uploadId = await this.storage.createMultipartUpload(storageKey, sanitizedMime);
        await this.db.setFileUploading(fileId, uploadId);

        const partSizeBytes = Math.max(
          DEFAULT_PART_SIZE_BYTES,
          Math.ceil(input.sizeBytes / 1000)
        );
        const totalParts = Math.ceil(input.sizeBytes / partSizeBytes);
        const initialCount = Math.min(10, totalParts);
        const initialParts = await Promise.all(
          Array.from({ length: initialCount }, async (_, idx) => {
            const partNumber = idx + 1;
            const url = await this.storage.signUploadPartUrl(storageKey, uploadId, partNumber, 900);
            return { partNumber, url };
          })
        );

        return {
          fileId,
          strategy: 'multipart' as const,
          partSizeBytes,
          totalParts,
          presignedUrls: initialParts,
        };
      } else {
        const putUrl = await this.storage.signPutObjectUrl(storageKey, sanitizedMime, input.sizeBytes, 900);
        await this.db.setFileUploading(fileId, null);

        return {
          fileId,
          strategy: 'single' as const,
          putUrl,
          contentType: sanitizedMime,
        };
      }
    } catch (err) {
      await this.db.markFileFailed(fileId);
      throw err;
    }
  }

  async signUploadParts(owner: OwnerIdentity, fileId: string, partNumbers: number[]) {
    const file = assertFileOwnership(await this.db.getFileById(fileId), owner);
    if (file.uploadStatus !== 'uploading' || !file.b2UploadId) {
      throw new AppError(400, 'INVALID_UPLOAD_STATE', 'File is not an active multipart upload.');
    }

    const uniqueParts = Array.from(new Set(partNumbers)).sort((a, b) => a - b);
    const maxPossibleParts = Math.max(1, Math.ceil(file.sizeBytes / DEFAULT_PART_SIZE_BYTES));

    for (const partNum of uniqueParts) {
      if (partNum < 1 || partNum > maxPossibleParts) {
        throw new AppError(
          400,
          'INVALID_PART_NUMBER',
          `Part number ${partNum} is outside valid range 1..${maxPossibleParts}.`
        );
      }
    }

    const urls = await Promise.all(
      uniqueParts.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.signUploadPartUrl(file.storageKey, file.b2UploadId!, partNumber, 900),
      }))
    );

    return { fileId: file.id, presignedUrls: urls };
  }

  async completeUpload(owner: OwnerIdentity, fileId: string): Promise<FileRecord> {
    const file = assertFileOwnership(await this.db.getFileById(fileId), owner);

    if (file.uploadStatus === 'available') {
      return file;
    }

    if (file.uploadStatus !== 'uploading' && file.uploadStatus !== 'pending') {
      throw new AppError(400, 'INVALID_UPLOAD_STATE', 'Upload is no longer active.');
    }

    if (file.b2UploadId) {
      const actualParts = await this.storage.listParts(file.storageKey, file.b2UploadId);
      if (actualParts.length === 0) {
        throw new AppError(400, 'NO_PARTS_UPLOADED', 'No uploaded parts were found in storage.');
      }

      // Ensure contiguous part sequence 1..N (never trust client-submitted part list or ETags)
      for (let idx = 0; idx < actualParts.length; idx += 1) {
        if (actualParts[idx].partNumber !== idx + 1) {
          throw new AppError(
            400,
            'INCOMPLETE_PARTS',
            `Missing uploaded part ${idx + 1} during storage reconciliation.`
          );
        }
      }

      const sumPartsBytes = actualParts.reduce((acc, p) => acc + p.sizeBytes, 0);
      if (sumPartsBytes !== file.sizeBytes || sumPartsBytes > this.config.quotas.maxFileSizeBytes) {
        await this.cleanupInvalidUpload(file);
        throw new AppError(
          400,
          'SIZE_MISMATCH',
          'Uploaded part sizes do not match the reserved upload size.'
        );
      }

      await this.storage.completeMultipartUpload(
        file.storageKey,
        file.b2UploadId,
        actualParts.map((p) => ({ partNumber: p.partNumber, etag: p.etag }))
      );
    }

    const head = await this.storage.headObject(file.storageKey);
    if (!head.exists) {
      throw new AppError(400, 'OBJECT_NOT_FOUND', 'Uploaded object was not found in storage.');
    }

    if (
      head.sizeBytes <= 0 ||
      head.sizeBytes > this.config.quotas.maxFileSizeBytes ||
      head.sizeBytes !== file.sizeBytes
    ) {
      await this.cleanupInvalidObject(file);
      throw new AppError(
        400,
        'SIZE_MISMATCH',
        'Completed storage object size does not match reserved upload size.'
      );
    }

    await this.db.markFileAvailable(file.id, head.sizeBytes);
    const updated = await this.db.getFileById(file.id);
    if (!updated) {
      throw new AppError(500, 'INTERNAL_ERROR', 'File state could not be reloaded.');
    }
    return updated;
  }

  private async cleanupInvalidUpload(file: FileRecord) {
    if (file.b2UploadId) {
      try {
        await this.storage.abortMultipartUpload(file.storageKey, file.b2UploadId);
      } catch {
        await this.db.queueFileDeletion(file.id);
        return;
      }
    }
    await this.db.markFileFailed(file.id);
  }

  private async cleanupInvalidObject(file: FileRecord) {
    try {
      await this.storage.deleteObject(file.storageKey);
      await this.db.markFileFailed(file.id);
    } catch {
      await this.db.queueFileDeletion(file.id);
    }
  }

  async cancelUpload(owner: OwnerIdentity, fileId: string): Promise<{ cancelled: true }> {
    const file = assertFileOwnership(await this.db.getFileById(fileId), owner);

    if (file.uploadStatus === 'failed' || file.uploadStatus === 'deletion_pending') {
      return { cancelled: true };
    }

    if (file.uploadStatus === 'available') {
      throw new AppError(400, 'ALREADY_COMPLETED', 'Completed files must be deleted via DELETE /api/files/:id.');
    }

    await this.db.queueFileDeletion(file.id);
    if (this.cleanupService) {
      try {
        await this.cleanupService.runCleanupCycle(10);
      } catch {
        // Outbox retains pending abort/delete for retry
      }
    }

    return { cancelled: true };
  }

  async getUploadStatus(owner: OwnerIdentity, fileId: string) {
    const file = assertFileOwnership(await this.db.getFileById(fileId), owner);
    return {
      fileId: file.id,
      originalFilename: file.originalFilename,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      uploadStatus: file.uploadStatus,
      expiresAt: file.expiresAt,
      createdAt: file.createdAt,
    };
  }
}
