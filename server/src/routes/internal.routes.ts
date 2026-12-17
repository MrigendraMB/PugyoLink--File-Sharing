import { Router } from 'express';
import { createCleanupController } from '../controllers/cleanup.controller.ts';
import type { AppConfig } from '../config/env.ts';
import type { CleanupService } from '../services/cleanup.service.ts';

export function createInternalRoutes(config: AppConfig, cleanupService: CleanupService) {
  const router = Router();
  const controller = createCleanupController(config, cleanupService);

  router.post('/cleanup', controller.runCleanup);

  return router;
}
