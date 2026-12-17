import crypto from 'crypto';
import type { AppConfig } from '../config/env.ts';
import type { DatabaseAdapter, ExpirationWindow, FileRecord, OwnerIdentity, StorageAdapter } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';
import { generateServerStorageKey, sanitizeFilename, sanitizeMimeType } from '../utils/filename.ts';
import { logger } from '../utils/logger.ts';
import type { CleanupService } from './cleanup.service.ts';

export const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MiB (B2 minimum part size)
export const DEFAULT_PART_SIZE_BYTES = 5 * 1024 * 1024;
const RESERVATION_TTL_SECONDS = 2 * 60 * 60; // 2 hours

export function computeExpirationDate(window: ExpirationWindow, fromMs = Date.now()): string {
  const hours = window === '7d' ? 168 : window === '48h' ? 48 : 24;
  return new Date(fromMs + hours * 3600 * 1000).toISOString();
}

export function computeMultipartLayout(sizeBytes: number): {
  partSizeBytes: number;
  totalParts: number;
  expectedPartSize: (partNumber: number) => number;
} {
  const partSizeBytes = Math.max(DEFAULT_PART_SIZE_BYTES, Math.ceil(sizeBytes / 1000));
  const totalParts = Math.max(1, Math.ceil(sizeBytes / partSizeBytes));
  return {
    partSizeBytes,
    totalParts,
    expectedPartSize: (partNumber: number) => {
      if (partNumber < 1 || partNumber > totalParts) {
        return 0;
      }
      if (partNumber < totalParts) {
        return partSizeBytes;
      }
      return sizeBytes - (totalParts - 1) * partSizeBytes;
    },
  };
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

  private isReservationExpired(file: FileRecord): boolean {
    if (!file.reservedExpiresAt) return false;
    return new Date(file.reservedExpiresAt).getTime() <= Date.now();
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
    let createdUploadId: string | null = null;

    try {
      if (isMultipart) {
        createdUploadId = await this.storage.createMultipartUpload(storageKey, sanitizedMime);
        await this.db.setFileUploading(fileId, createdUploadId);

        const layout = computeMultipartLayout(input.sizeBytes);
        const initialCount = Math.min(10, layout.totalParts);
        const initialParts = await Promise.all(
          Array.from({ length: initialCount }, async (_, idx) => {
            const partNumber = idx + 1;
            const url = await this.storage.signUploadPartUrl(
              storageKey,
              createdUploadId!,
              partNumber,
              layout.expectedPartSize(partNumber),
              900
            );
            return { partNumber, url };
          })
        );

        return {
          fileId,
          strategy: 'multipart' as const,
          partSizeBytes: layout.partSizeBytes,
          totalParts: layout.totalParts,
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
      if (createdUploadId) {
        await this.abortFailedMultipartInit(fileId, storageKey, createdUploadId);
      } else {
        await this.db.markFileFailed(fileId);
      }
      throw err;
    }
  }

  private async abortFailedMultipartInit(fileId: string, storageKey: string, uploadId: string): Promise<void> {
    try {
      await this.storage.abortMultipartUpload(storageKey, uploadId);
      await this.db.markFileFailed(fileId);
    } catch (abortErr) {
      logger.warn('Immediate multipart abort failed during init rollback; queueing retryable outbox cleanup', {
        fileId,
        uploadId,
        message: abortErr instanceof Error ? abortErr.message : String(abortErr),
      });
      await this.db.queueFileDeletion(fileId, uploadId);
    }
  }

  async signUploadParts(owner: OwnerIdentity, fileId: string, partNumbers: number[]) {
    const file = assertFileOwnership(await this.db.getFileById(fileId), owner);
    if (file.uploadStatus !== 'uploading' || !file.b2UploadId) {
      throw new AppError(400, 'INVALID_UPLOAD_STATE', 'File is not an active multipart upload.');
    }
    if (this.isReservationExpired(file)) {
      await this.cleanupInvalidUpload(file);
      throw new AppError(410, 'RESERVATION_EXPIRED', 'Upload reservation has expired. Please start a new upload.');
    }

    const layout = computeMultipartLayout(file.sizeBytes);
    const uniqueParts = Array.from(new Set(partNumbers)).sort((a, b) => a - b);

    for (const partNum of uniqueParts) {
      if (partNum < 1 || partNum > layout.totalParts) {
        throw new AppError(
          400,
          'INVALID_PART_NUMBER',
          `Part number ${partNum} is outside valid range 1..${layout.totalParts}.`
        );
      }
    }

    const urls = await Promise.all(
      uniqueParts.map(async (partNumber) => ({
        partNumber,
        url: await this.storage.signUploadPartUrl(
          file.storageKey,
          file.b2UploadId!,
          partNumber,
          layout.expectedPartSize(partNumber),
          900
        ),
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

    if (this.isReservationExpired(file)) {
      await this.cleanupInvalidUpload(file);
      throw new AppError(410, 'RESERVATION_EXPIRED', 'Upload reservation has expired. Please start a new upload.');
    }

    if (file.b2UploadId) {
      const layout = computeMultipartLayout(file.sizeBytes);
      const actualParts = await this.storage.listParts(file.storageKey, file.b2UploadId);
      if (actualParts.length === 0) {
        throw new AppError(400, 'NO_PARTS_UPLOADED', 'No uploaded parts were found in storage.');
      }

      if (actualParts.length !== layout.totalParts) {
        throw new AppError(
          400,
          'INCOMPLETE_PARTS',
          `Expected ${layout.totalParts} uploaded parts, found ${actualParts.length}.`
        );
      }

      // Ensure contiguous part sequence 1..N and expected size per part (never trust client-submitted part list or ETags)
      for (let idx = 0; idx < actualParts.length; idx += 1) {
        const expectedPartNumber = idx + 1;
        const part = actualParts[idx];
        if (part.partNumber !== expectedPartNumber) {
          throw new AppError(
            400,
            'INCOMPLETE_PARTS',
            `Missing uploaded part ${expectedPartNumber} during storage reconciliation.`
          );
        }
        const expectedBytes = layout.expectedPartSize(expectedPartNumber);
        if (part.sizeBytes !== expectedBytes) {
          await this.cleanupInvalidUpload(file);
          throw new AppError(
            400,
            'SIZE_MISMATCH',
            `Uploaded part ${expectedPartNumber} size (${part.sizeBytes}) does not match expected size (${expectedBytes}).`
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

    const transitioned = await this.db.markFileAvailable(file.id, head.sizeBytes);
    if (!transitioned) {
      // Upload was concurrently cancelled or reaped while completion was in flight
      await this.cleanupInvalidObject(file);
      throw new AppError(409, 'UPLOAD_CONFLICT', 'Upload was cancelled or expired before completion.');
    }

    const updated = await this.db.getFileById(file.id);
    if (!updated) {
      throw new AppError(500, 'INTERNAL_ERROR', 'File state could not be reloaded.');
    }
    return updated;
  }

  private async cleanupInvalidUpload(file: FileRecord) {
    if (file.b2UploadId) {
      await this.abortFailedMultipartInit(file.id, file.storageKey, file.b2UploadId);
      return;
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
