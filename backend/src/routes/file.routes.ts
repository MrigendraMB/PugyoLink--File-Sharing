import { Router } from 'express';
import { createFileController } from '../controllers/file.controller.ts';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { ownerOrIpKey, type RateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { FileService } from '../services/file.service.ts';
import { updateFileSchema } from '../validators/file.validator.ts';

export function createFileRoutes(fileService: FileService, rateLimiter?: RateLimiter) {
  const router = Router();
  const controller = createFileController(fileService);

  router.use(requireAuth);

  if (rateLimiter) {
    router.get(
      '/',
      rateLimiter.middleware({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'file-list', keyGenerator: ownerOrIpKey }),
      controller.list
    );
    router.get(
      '/:id',
      rateLimiter.middleware({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'file-get', keyGenerator: ownerOrIpKey }),
      controller.get
    );
    router.patch(
      '/:id',
      rateLimiter.middleware({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'file-update', keyGenerator: ownerOrIpKey }),
      validateBody(updateFileSchema),
      controller.update
    );
    router.delete(
      '/:id',
      rateLimiter.middleware({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'file-delete', keyGenerator: ownerOrIpKey }),
      controller.remove
    );
  } else {
    router.get('/', controller.list);
    router.get('/:id', controller.get);
    router.patch('/:id', validateBody(updateFileSchema), controller.update);
    router.delete('/:id', controller.remove);
  }

  return router;
}
