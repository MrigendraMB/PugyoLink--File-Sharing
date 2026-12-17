import { Router } from 'express';
import { createUploadController } from '../controllers/upload.controller.ts';
import { requireAuth } from '../middleware/auth.middleware.ts';
import type { InMemoryRateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { UploadService } from '../services/upload.service.ts';
import {
  completeUploadSchema,
  createUploadSchema,
  signPartsSchema,
} from '../validators/upload.validator.ts';

export function createUploadRoutes(
  uploadService: UploadService,
  rateLimiter: InMemoryRateLimiter
) {
  const router = Router();
  const controller = createUploadController(uploadService);

  router.use(requireAuth);

  router.post(
    '/',
    rateLimiter.middleware({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'upload-init' }),
    validateBody(createUploadSchema),
    controller.initiate
  );
  router.post('/:id/parts', validateBody(signPartsSchema), controller.signParts);
  router.post('/:id/complete', validateBody(completeUploadSchema), controller.complete);
  router.post('/:id/cancel', controller.cancel);
  router.get('/:id/status', controller.status);

  return router;
}
