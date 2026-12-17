import { Router } from 'express';
import { createShareController } from '../controllers/share.controller.ts';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { ownerOrIpKey, type RateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { ShareService } from '../services/share.service.ts';
import { sha256Hex } from '../utils/crypto.ts';
import {
  createShareSchema,
  updateShareSchema,
  verifySharePasswordSchema,
} from '../validators/share.validator.ts';

export function createShareRoutes(
  shareService: ShareService,
  rateLimiter: RateLimiter
) {
  const router = Router();
  const controller = createShareController(shareService);

  router.post(
    '/',
    requireAuth,
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 30,
      keyPrefix: 'share-create',
      keyGenerator: ownerOrIpKey,
    }),
    validateBody(createShareSchema),
    controller.create
  );
  router.get('/', requireAuth, controller.list);

  // Public share resolution & password verification
  router.get(
    '/:token',
    rateLimiter.middleware({ windowMs: 60_000, maxRequests: 120, keyPrefix: 'share-public' }),
    controller.getPublic
  );
  router.post(
    '/:token/verify-password',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 20,
      keyPrefix: 'share-pw',
      keyGenerator: (req) => `${sha256Hex(req.params.token || '').slice(0, 16)}:${req.ip || 'unknown'}`,
      enableFailureBackoff: true,
    }),
    validateBody(verifySharePasswordSchema),
    controller.verifyPassword
  );

  // Owner share mutations & stats
  router.patch(
    '/:id',
    requireAuth,
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 60,
      keyPrefix: 'share-update',
      keyGenerator: ownerOrIpKey,
    }),
    validateBody(updateShareSchema),
    controller.update
  );
  router.post(
    '/:id/revoke',
    requireAuth,
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 60,
      keyPrefix: 'share-revoke',
      keyGenerator: ownerOrIpKey,
    }),
    controller.revoke
  );
  router.get('/:id/stats', requireAuth, controller.stats);

  return router;
}
