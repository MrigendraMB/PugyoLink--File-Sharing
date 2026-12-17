import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.ts';
import type { CleanupService } from '../services/cleanup.service.ts';
import { timingSafeEqualStr } from '../utils/crypto.ts';
import { AppError } from '../utils/errors.ts';

export function createCleanupController(config: AppConfig, cleanupService: CleanupService) {
  return {
    runCleanup: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const authHeader = req.get('authorization') || '';
        const providedSecret = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!providedSecret || !timingSafeEqualStr(providedSecret, config.cronSecret)) {
          throw new AppError(401, 'UNAUTHORIZED_CRON', 'Invalid or missing scheduler authorization token.');
        }

        const requestedBatch = Number(req.body?.batchSize || config.cleanupBatchSize);
        const batchSize =
          Number.isFinite(requestedBatch) && requestedBatch > 0
            ? Math.min(200, Math.floor(requestedBatch))
            : config.cleanupBatchSize;

        const result = await cleanupService.runCleanupCycle(batchSize);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  };
}
