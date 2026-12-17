import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.ts';

function normalizeOrigin(urlStr: string): string | null {
  try {
    return new URL(urlStr).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function buildAllowedOrigins(config: AppConfig, req?: Request): Set<string> {
  const allowed = new Set<string>();
  const appOrigin = normalizeOrigin(config.appUrl);
  const apiOrigin = normalizeOrigin(config.apiUrl);
  if (appOrigin) allowed.add(appOrigin);
  if (apiOrigin) allowed.add(apiOrigin);

  if (!config.isProduction) {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }

  if (req) {
    const host = req.get('x-forwarded-host') || req.get('host');
    const proto = (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
    if (host) {
      allowed.add(`${proto}://${host}`.toLowerCase());
    }
  }

  return allowed;
}

export function securityHeadersMiddleware(config: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    if (
      req.path.startsWith('/s/') ||
      req.path.startsWith('/d/') ||
      req.path.startsWith('/api/shares') ||
      req.path.startsWith('/api/downloads')
    ) {
      res.setHeader('Referrer-Policy', 'no-referrer');
    } else {
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');

      const origin = req.get('origin');
      if (origin) {
        const allowed = buildAllowedOrigins(config, req);
        if (allowed.has(origin.toLowerCase())) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Credentials', 'true');
          res.setHeader(
            'Access-Control-Allow-Headers',
            'Content-Type, Authorization, X-Requested-With, X-Pugyo-CSRF, X-Share-Unlock-Token, Idempotency-Key'
          );
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        }
      }

      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }

    next();
  };
}
