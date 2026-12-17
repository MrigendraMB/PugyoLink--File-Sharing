import type { DatabaseAdapter, ExpirationWindow, FileRecord, OwnerIdentity } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';
import { sanitizeFilename } from '../utils/filename.ts';
import type { CleanupService } from './cleanup.service.ts';
import { assertFileOwnership, computeExpirationDate } from './upload.service.ts';

export class FileService {
  private readonly db: DatabaseAdapter;
  private readonly cleanupService?: CleanupService;

  constructor(db: DatabaseAdapter, cleanupService?: CleanupService) {
    this.db = db;
    this.cleanupService = cleanupService;
  }

  async listOwnerFiles(owner: OwnerIdentity): Promise<FileRecord[]> {
    return this.db.listOwnerFiles(owner);
  }

  async getFile(owner: OwnerIdentity, fileId: string): Promise<FileRecord> {
    return assertFileOwnership(await this.db.getFileById(fileId), owner);
  }

  async updateFile(
    owner: OwnerIdentity,
    fileId: string,
    patch: { originalFilename?: string; expirationWindow?: ExpirationWindow }
  ): Promise<FileRecord> {
    const existing = assertFileOwnership(await this.db.getFileById(fileId), owner);
    if (existing.uploadStatus === 'deletion_pending') {
      throw new AppError(409, 'FILE_DELETING', 'File is queued for deletion.');
    }

    const dbPatch: { originalFilename?: string; expiresAt?: string } = {};
    if (patch.originalFilename !== undefined) {
      dbPatch.originalFilename = sanitizeFilename(patch.originalFilename);
    }
    if (patch.expirationWindow !== undefined) {
      dbPatch.expiresAt = computeExpirationDate(patch.expirationWindow);
    }

    const updated = await this.db.updateFileMetadata(existing.id, dbPatch);
    if (!updated) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
    }
    return updated;
  }

  async deleteFile(owner: OwnerIdentity, fileId: string): Promise<{ deleted: true }> {
    const existing = assertFileOwnership(await this.db.getFileById(fileId), owner);
    await this.db.queueFileDeletion(existing.id);

    if (this.cleanupService) {
      try {
        await this.cleanupService.runCleanupCycle(10);
      } catch {
        // Deletion outbox ensures eventual B2 deletion via retry
      }
    }

    return { deleted: true };
  }
}
