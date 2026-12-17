import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { AppConfig } from '../config/env.ts';
import { clearGuestCookie, setGuestCookie } from '../middleware/auth.middleware.ts';
import type { AuthService } from '../services/auth.service.ts';
import { AppError } from '../utils/errors.ts';

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().email().max(150).optional(),
  defaultExpiration: z.enum(['24h', '48h', '7d']).optional(),
  defaultDownloadLimit: z.number().int().positive().max(1_000_000).nullable().optional(),
});

export function createAuthController(config: AppConfig, authService: AuthService) {
  return {
    initGuest: async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (req.auth?.type === 'guest' && req.auth.guestId) {
          res.status(200).json({
            guestId: req.auth.guestId,
            active: true,
          });
          return;
        }
        const session = await authService.ensureGuestSession();
        setGuestCookie(res, req, config, session.rawToken);
        res.status(201).json({
          guestId: session.guestId,
          expiresAt: session.expiresAt,
        });
      } catch (err) {
        next(err);
      }
    },

    revokeGuest: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const guestId = req.pendingGuestId || (req.auth?.type === 'guest' ? req.auth.guestId : null);
        if (guestId) {
          await authService.revokeGuestSession(guestId);
        }
        clearGuestCookie(res, req, config);
        res.json({ revoked: true });
      } catch (err) {
        next(err);
      }
    },

    getMe: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const summary = await authService.getSessionSummary(req.auth);
        res.json(summary);
      } catch (err) {
        next(err);
      }
    },

    updateProfile: async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.auth || req.auth.type !== 'user' || !req.auth.userId) {
          throw new AppError(401, 'USER_AUTH_REQUIRED', 'Signed-in user authentication is required.');
        }
        const profile = await authService.updateProfile(req.auth.userId, req.body);
        res.json({ profile });
      } catch (err) {
        next(err);
      }
    },

    claimGuest: async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.auth || req.auth.type !== 'user' || !req.auth.userId) {
          throw new AppError(401, 'USER_AUTH_REQUIRED', 'Signed-in user authentication is required.');
        }
        const guestId = req.pendingGuestId;
        const result = await authService.claimGuestOwnership(req.auth.userId, guestId);
        clearGuestCookie(res, req, config);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },

    deleteAccount: async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.auth || req.auth.type !== 'user' || !req.auth.userId) {
          throw new AppError(401, 'USER_AUTH_REQUIRED', 'Signed-in user authentication is required.');
        }
        await authService.deleteUserAccount(req.auth.userId);
        clearGuestCookie(res, req, config);
        res.json({ deleted: true });
      } catch (err) {
        next(err);
      }
    },
  };
}
