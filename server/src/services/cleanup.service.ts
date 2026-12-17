import type { AppConfig } from '../config/env.ts';
import type { DatabaseAdapter, DeletionOutboxRecord, StorageAdapter } from '../types/index.ts';
import { logger } from '../utils/logger.ts';

export interface CleanupCycleResult {
  reapedCount: number;
  claimedCount: number;
  completedCount: number;
  failedCount: number;
}

export class CleanupService {
  private readonly config: AppConfig;
  private readonly db: DatabaseAdapter;
  private readonly storage: StorageAdapter;
  private inFlight: Promise<CleanupCycleResult> | null = null;

  constructor(config: AppConfig, db: DatabaseAdapter, storage: StorageAdapter) {
    this.config = config;
    this.db = db;
    this.storage = storage;
  }

  async runCleanupCycle(batchSize = this.config.cleanupBatchSize): Promise<CleanupCycleResult> {
    if (this.inFlight) {
      return this.inFlight;
    }

    this.inFlight = this.executeCycle(batchSize).finally(() => {
      this.inFlight = null;
    });

    return this.inFlight;
  }

  private async executeCycle(batchSize: number): Promise<CleanupCycleResult> {
    const boundedBatch = Math.min(200, Math.max(1, batchSize));
    const reapedCount = await this.db.reapExpiredResources(boundedBatch);
    const items = await this.db.claimDeletionOutboxBatch(boundedBatch, 120);

    let completedCount = 0;
    let failedCount = 0;

    for (const item of items) {
      const ok = await this.processOutboxItem(item);
      if (ok) {
        completedCount += 1;
      } else {
        failedCount += 1;
      }
    }

    return {
      reapedCount,
      claimedCount: items.length,
      completedCount,
      failedCount,
    };
  }

  private async processOutboxItem(item: DeletionOutboxRecord): Promise<boolean> {
    try {
      if (item.targetType === 'multipart') {
        if (item.b2UploadId) {
          await this.storage.abortMultipartUpload(item.storageKey, item.b2UploadId);
        }
      } else {
        await this.storage.deleteObject(item.storageKey);
      }
      await this.db.markOutboxCompleted(item.id, item.fileId, item.targetType);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Storage cleanup error';
      const backoffSeconds = Math.min(3600, 30 * Math.pow(2, item.attempts));
      logger.warn('Deletion outbox item failed; scheduling retry', {
        outboxId: item.id,
        targetType: item.targetType,
        attempts: item.attempts + 1,
        backoffSeconds,
        message,
      });
      await this.db.markOutboxRetryOrDeadLetter(item.id, message, backoffSeconds);
      return false;
    }
  }
}
