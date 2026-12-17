import type { NextFunction, Request, Response } from 'express';
import type { DownloadService } from '../services/download.service.ts';
import { AppError } from '../utils/errors.ts';

export function createDownloadController(downloadService: DownloadService) {
  return {
    authorize: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const rawToken = req.params.token;
        if (!rawToken || rawToken.length < 4 || rawToken.length > 128) {
          throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
        }
        const idempotencyKey = req.get('idempotency-key');
        const unlockToken = req.get('x-share-unlock-token');
        const result = await downloadService.authorizeDownload({
          rawToken,
          fileId: req.body.fileId,
          idempotencyKey,
          unlockToken,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  };
}
