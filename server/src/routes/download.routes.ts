import { Router } from 'express';
import { createDownloadController } from '../controllers/download.controller.ts';
import type { InMemoryRateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { DownloadService } from '../services/download.service.ts';
import { authorizeDownloadSchema } from '../validators/share.validator.ts';

export function createDownloadRoutes(
  downloadService: DownloadService,
  rateLimiter: InMemoryRateLimiter
) {
  const router = Router();
  const controller = createDownloadController(downloadService);

  router.post(
    '/:token/authorize',
    rateLimiter.middleware({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'download-auth' }),
    validateBody(authorizeDownloadSchema),
    controller.authorize
  );

  return router;
}
