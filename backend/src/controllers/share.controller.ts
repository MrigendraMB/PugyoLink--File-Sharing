import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { ShareService } from '../services/share.service.ts';
import { AppError } from '../utils/errors.ts';

const uuidSchema = z.string().uuid();

function parseShareId(rawId: string): string {
  const res = uuidSchema.safeParse(rawId);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid share identifier.');
  }
  return res.data;
}

export function createShareController(shareService: ShareService) {
  return {
    create: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await shareService.createShare(req.auth!, req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },

    list: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const shares = await shareService.listOwnerShares(req.auth!);
        res.json({ shares });
      } catch (err) {
        next(err);
      }
    },

    getPublic: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const token = req.params.token;
        if (!token || token.length < 4 || token.length > 128) {
          throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
        }
        const share = await shareService.getPublicShare(token);
        res.json({ share });
      } catch (err) {
        next(err);
      }
    },

    verifyPassword: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const token = req.params.token;
        if (!token || token.length < 4 || token.length > 128) {
          throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
        }
        const result = await shareService.verifySharePassword(
          token,
          req.body.password,
          req.ip || 'unknown'
        );
        res.json(result);
      } catch (err) {
        next(err);
      }
    },

    update: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const shareId = parseShareId(req.params.id);
        const result = await shareService.updateShare(req.auth!, shareId, req.body);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },

    revoke: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const shareId = parseShareId(req.params.id);
        const restore = Boolean(req.body?.restore);
        const share = await shareService.revokeShare(req.auth!, shareId, restore);
        res.json({ share });
      } catch (err) {
        next(err);
      }
    },

    stats: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const shareId = parseShareId(req.params.id);
        const stats = await shareService.getShareStats(req.auth!, shareId);
        res.json(stats);
      } catch (err) {
        next(err);
      }
    },
  };
}
