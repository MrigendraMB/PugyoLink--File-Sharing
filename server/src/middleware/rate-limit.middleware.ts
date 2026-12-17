import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/errors.ts';

interface RateBucket {
  count: number;
  resetAt: number;
  consecutiveFailures: number;
  lockedUntil: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  keyGenerator?: (req: Request) => string;
  enableFailureBackoff?: boolean;
}

export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  clear() {
    this.buckets.clear();
  }

  middleware(options: RateLimiterOptions) {
    return (req: Request, res: Response, next: NextFunction) => {
      const now = Date.now();
      const customKey = options.keyGenerator ? options.keyGenerator(req) : req.ip || 'unknown';
      const key = `${options.keyPrefix}:${customKey}`;

      let bucket = this.buckets.get(key);
      if (!bucket || now >= bucket.resetAt) {
        bucket = {
          count: 0,
          resetAt: now + options.windowMs,
          consecutiveFailures: bucket && now < bucket.lockedUntil ? bucket.consecutiveFailures : 0,
          lockedUntil: bucket && now < bucket.lockedUntil ? bucket.lockedUntil : 0,
        };
      }

      if (options.enableFailureBackoff && now < bucket.lockedUntil) {
        const retryAfter = Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        next(new AppError(429, 'RATE_LIMITED', 'Too many failed attempts. Please try again later.'));
        return;
      }

      bucket.count += 1;
      this.buckets.set(key, bucket);

      if (bucket.count > options.maxRequests) {
        const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please slow down.'));
        return;
      }

      next();
    };
  }

  recordFailure(keyPrefix: string, keyPart: string) {
    const key = `${keyPrefix}:${keyPart}`;
    const now = Date.now();
    const bucket = this.buckets.get(key) || {
      count: 0,
      resetAt: now + 60_000,
      consecutiveFailures: 0,
      lockedUntil: 0,
    };
    bucket.consecutiveFailures += 1;
    if (bucket.consecutiveFailures >= 5) {
      const backoffSec = Math.min(900, 15 * Math.pow(2, bucket.consecutiveFailures - 5));
      bucket.lockedUntil = now + backoffSec * 1000;
    }
    this.buckets.set(key, bucket);
  }

  clearFailure(keyPrefix: string, keyPart: string) {
    const key = `${keyPrefix}:${keyPart}`;
    const bucket = this.buckets.get(key);
    if (bucket) {
      bucket.consecutiveFailures = 0;
      bucket.lockedUntil = 0;
    }
  }
}
