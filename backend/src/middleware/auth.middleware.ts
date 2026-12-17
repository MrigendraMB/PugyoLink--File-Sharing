import type { CookieOptions, NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.ts';
import type { DatabaseAdapter, OwnerIdentity } from '../types/index.ts';
import { generateOpaqueToken, sha256Hex, signHmacEnvelope, verifyHmacEnvelope } from '../utils/crypto.ts';
import { AppError } from '../utils/errors.ts';

export const GUEST_COOKIE_NAME = 'pugyo_guest';
export const GUEST_TTL_SECONDS = 7 * 24 * 60 * 60;
export const GUEST_ROTATION_COOLDOWN_SECONDS = 300;
export const GUEST_GRACE_SECONDS = 30;

declare global {
  namespace Express {
    interface Request {
      auth?: OwnerIdentity | null;
      pendingGuestId?: string | null;
      rawGuestToken?: string | null;
    }
  }
}

export type JwtVerifier = (jwt: string) => Promise<{ userId: string; email: string; displayName?: string } | null>;

export function buildGuestCookieOptions(config: AppConfig, req: Request, maxAgeMs = GUEST_TTL_SECONDS * 1000): CookieOptions {
  const isHttps =
    req.secure ||
    (req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase() === 'https' ||
    config.appUrl.startsWith('https://');

  const secure = config.isProduction || isHttps;

  // Normal first-party deployment MUST use SameSite=Lax; Path=/; HttpOnly.
  // Only opt into SameSite=None; Partitioned when explicitly configured for documented cross-site embedding.
  if (config.guestCookieCrossSite && secure) {
    return {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      path: '/',
      maxAge: maxAgeMs,
    };
  }

  return {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function setGuestCookie(res: Response, req: Request, config: AppConfig, rawToken: string) {
  const signed = signHmacEnvelope(rawToken, config.sessionSigningSecret);
  res.cookie(GUEST_COOKIE_NAME, signed, buildGuestCookieOptions(config, req));
}

export function clearGuestCookie(res: Response, req: Request, config: AppConfig) {
  const opts = buildGuestCookieOptions(config, req, 0);
  res.clearCookie(GUEST_COOKIE_NAME, opts);
}

export function authMiddleware(
  config: AppConfig,
  db: DatabaseAdapter,
  verifyJwt: JwtVerifier
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.path.startsWith('/internal/')) {
        next();
        return;
      }

      req.auth = null;
      req.pendingGuestId = null;
      req.rawGuestToken = null;

      const authHeader = req.get('authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const jwt = authHeader.slice(7).trim();
        if (!jwt) {
          next(new AppError(401, 'INVALID_TOKEN', 'Authentication token is missing.'));
          return;
        }
        const user = await verifyJwt(jwt);
        if (!user) {
          next(new AppError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token.'));
          return;
        }
        await db.upsertProfile(user.userId, user.email, user.displayName);
        req.auth = {
          type: 'user',
          userId: user.userId,
          guestId: null,
          email: user.email,
        };
      }

      // Check guest cookie even if user is signed in (needed for post-login claim-guest)
      const rawCookie = req.cookies?.[GUEST_COOKIE_NAME] as string | undefined;
      if (rawCookie) {
        const rawGuestToken = verifyHmacEnvelope(rawCookie, config.sessionSigningSecret);
        if (!rawGuestToken) {
          clearGuestCookie(res, req, config);
          if (!req.auth) {
            next();
            return;
          }
        } else {
          const presentedHash = sha256Hex(rawGuestToken);
          const candidateNextToken = generateOpaqueToken(32);
          const newHash = sha256Hex(candidateNextToken);

          const resolution = await db.resolveOrRotateGuestSession(
            presentedHash,
            newHash,
            GUEST_GRACE_SECONDS,
            GUEST_ROTATION_COOLDOWN_SECONDS,
            GUEST_TTL_SECONDS
          );

          if (resolution.outcome === 'compromised') {
            clearGuestCookie(res, req, config);
            if (!req.auth) {
              next(new AppError(401, 'GUEST_SESSION_COMPROMISED', 'Guest session was revoked due to token replay.'));
              return;
            }
          } else if (
            resolution.outcome === 'not_found' ||
            resolution.outcome === 'revoked' ||
            resolution.outcome === 'expired'
          ) {
            clearGuestCookie(res, req, config);
          } else if (resolution.guestId) {
            req.pendingGuestId = resolution.guestId;
            if (resolution.rotated) {
              setGuestCookie(res, req, config, candidateNextToken);
              req.rawGuestToken = candidateNextToken;
            } else {
              req.rawGuestToken = rawGuestToken;
            }
            if (!req.auth) {
              req.auth = {
                type: 'guest',
                userId: null,
                guestId: resolution.guestId,
              };
            }
          }
        }
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) {
    next(new AppError(401, 'AUTH_REQUIRED', 'A valid user or guest session is required.'));
    return;
  }
  next();
}

export function requireUserAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth || req.auth.type !== 'user' || !req.auth.userId) {
    next(new AppError(401, 'USER_AUTH_REQUIRED', 'Signed-in account authentication is required.'));
    return;
  }
  next();
}
