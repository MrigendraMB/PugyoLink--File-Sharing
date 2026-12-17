import { Router } from 'express';
import { createAuthController, updateProfileSchema } from '../controllers/auth.controller.ts';
import type { AppConfig } from '../config/env.ts';
import { requireUserAuth } from '../middleware/auth.middleware.ts';
import { ownerOrIpKey, type RateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { AuthService } from '../services/auth.service.ts';

export function createAuthRoutes(
  config: AppConfig,
  authService: AuthService,
  rateLimiter: RateLimiter
) {
  const router = Router();
  const controller = createAuthController(config, authService);

  router.post(
    '/guest',
    rateLimiter.middleware({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'guest-init' }),
    controller.initGuest
  );
  router.delete(
    '/guest',
    rateLimiter.middleware({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'guest-revoke' }),
    controller.revokeGuest
  );
  router.get(
    '/me',
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 120,
      keyPrefix: 'auth-me',
      keyGenerator: ownerOrIpKey,
    }),
    controller.getMe
  );
  router.patch(
    '/profile',
    requireUserAuth,
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 30,
      keyPrefix: 'auth-profile',
      keyGenerator: ownerOrIpKey,
    }),
    validateBody(updateProfileSchema),
    controller.updateProfile
  );
  router.post(
    '/claim-guest',
    requireUserAuth,
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 20,
      keyPrefix: 'auth-claim',
      keyGenerator: ownerOrIpKey,
    }),
    controller.claimGuest
  );
  router.delete(
    '/account',
    requireUserAuth,
    rateLimiter.middleware({
      windowMs: 60_000,
      maxRequests: 10,
      keyPrefix: 'auth-delete',
      keyGenerator: ownerOrIpKey,
    }),
    controller.deleteAccount
  );

  return router;
}
