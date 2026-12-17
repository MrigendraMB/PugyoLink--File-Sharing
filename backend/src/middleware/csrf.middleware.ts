import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.ts';
import { AppError } from '../utils/errors.ts';
import { buildAllowedOrigins } from './security.middleware.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfAndOriginMiddleware(config: AppConfig) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    // Internal scheduler endpoint authenticates with Bearer CRON_SECRET, not browser cookies
    if (req.path === '/api/internal/cleanup') {
      next();
      return;
    }

    const isPreviewPresignedStorage = req.path.startsWith('/api/preview-storage/');

    const allowedOrigins = buildAllowedOrigins(config, req);
    const originHeader = req.get('origin');
    const refererHeader = req.get('referer');

    let requestOrigin: string | null = null;
    if (originHeader) {
      try {
        requestOrigin = new URL(originHeader).origin.toLowerCase();
      } catch {
        requestOrigin = null;
      }
    } else if (refererHeader) {
      try {
        requestOrigin = new URL(refererHeader).origin.toLowerCase();
      } catch {
        requestOrigin = null;
      }
    }

    // In browser calls, Origin or Referer must match an allowed deployment origin.
    // Non-browser calls without cookies (e.g. Bearer JWT API tests) must supply Origin or explicit Bearer header.
    const hasBearerAuth = Boolean(req.get('authorization')?.startsWith('Bearer '));
    if (requestOrigin) {
      if (!allowedOrigins.has(requestOrigin)) {
        next(new AppError(403, 'ORIGIN_REJECTED', 'Cross-origin state-changing request rejected.'));
        return;
      }
    } else if (!hasBearerAuth && !isPreviewPresignedStorage && req.cookies?.pugyo_guest) {
      next(new AppError(403, 'MISSING_ORIGIN', 'Origin header is required for cookie-authenticated mutations.'));
      return;
    }

    // Require custom request header whenever cookie-based auth is used (blocks simple HTML form CSRF)
    const hasCustomHeader =
      req.get('x-requested-with') === 'XMLHttpRequest' ||
      req.get('x-pugyo-csrf') === '1';

    if (!hasBearerAuth && !isPreviewPresignedStorage && req.cookies?.pugyo_guest && !hasCustomHeader) {
      next(new AppError(403, 'CSRF_REQUIRED', 'CSRF verification header is required.'));
      return;
    }

    next();
  };
}
