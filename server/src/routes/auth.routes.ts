import { Router } from 'express';
import { createAuthController, updateProfileSchema } from '../controllers/auth.controller.ts';
import type { AppConfig } from '../config/env.ts';
import { requireUserAuth } from '../middleware/auth.middleware.ts';
import type { InMemoryRateLimiter } from '../middleware/rate-limit.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { AuthService } from '../services/auth.service.ts';

export function createAuthRoutes(
  config: AppConfig,
  authService: AuthService,
  rateLimiter: InMemoryRateLimiter
) {
  const router = Router();
  const controller = createAuthController(config, authService);

  router.post(
    '/guest',
    rateLimiter.middleware({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'guest-init' }),
    controller.initGuest
  );
  router.delete('/guest', controller.revokeGuest);
  router.get('/me', controller.getMe);
  router.patch('/profile', requireUserAuth, validateBody(updateProfileSchema), controller.updateProfile);
  router.post('/claim-guest', requireUserAuth, controller.claimGuest);
  router.delete('/account', requireUserAuth, controller.deleteAccount);

  return router;
}
