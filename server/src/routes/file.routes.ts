import { Router } from 'express';
import { createFileController } from '../controllers/file.controller.ts';
import { requireAuth } from '../middleware/auth.middleware.ts';
import { validateBody } from '../middleware/validation.middleware.ts';
import type { FileService } from '../services/file.service.ts';
import { updateFileSchema } from '../validators/file.validator.ts';

export function createFileRoutes(fileService: FileService) {
  const router = Router();
  const controller = createFileController(fileService);

  router.use(requireAuth);

  router.get('/', controller.list);
  router.get('/:id', controller.get);
  router.patch('/:id', validateBody(updateFileSchema), controller.update);
  router.delete('/:id', controller.remove);

  return router;
}
