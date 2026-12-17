import { Router } from 'express';
import { createCleanupController } from '../controllers/cleanup.controller.ts';
import type { AppConfig } from '../config/env.ts';
import type { RateLimiter } from '../middleware/rate-limit.middleware.ts';
import type { CleanupService } from '../services/cleanup.service.ts';

export function createInternalRoutes(
  config: AppConfig,
  cleanupService: CleanupService,
  rateLimiter?: RateLimiter
) {
  const router = Router();
  const controller = createCleanupController(config, cleanupService);

  if (rateLimiter) {
    router.post(
      '/cleanup',
      rateLimiter.middleware({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'internal-cleanup' }),
      controller.runCleanup
    );
  } else {
    router.post('/cleanup', controller.runCleanup);
  }

  return router;
}
