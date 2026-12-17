import { Router } from 'express';
import { createUploadController } from '../controllers/upload.controller.ts';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { ownerOrIpKey, type RateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { UploadService } from '../services/upload.service.ts';
import {
  completeUploadSchema,
  createUploadSchema,
  signPartsSchema,
} from '../validators/upload.validator.ts';

export function createUploadRoutes(
  uploadService: UploadService,
  rateLimiter: RateLimiter
) {
  const router = Router();
  const controller = createUploadController(uploadService);

  router.use(requireAuth);

  router.post(
    '/',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 30,
      keyPrefix: 'upload-init',
      keyGenerator: ownerOrIpKey,
    }),
    validateBody(createUploadSchema),
    controller.initiate
  );
  router.post(
    '/:id/parts',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 120,
      keyPrefix: 'upload-parts',
      keyGenerator: ownerOrIpKey,
    }),
    validateBody(signPartsSchema),
    controller.signParts
  );
  router.post(
    '/:id/complete',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 60,
      keyPrefix: 'upload-complete',
      keyGenerator: ownerOrIpKey,
    }),
    validateBody(completeUploadSchema),
    controller.complete
  );
  router.post(
    '/:id/cancel',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 60,
      keyPrefix: 'upload-cancel',
      keyGenerator: ownerOrIpKey,
    }),
    controller.cancel
  );
  router.get(
    '/:id/status',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 120,
      keyPrefix: 'upload-status',
      keyGenerator: ownerOrIpKey,
    }),
    controller.status
  );

  return router;
}
