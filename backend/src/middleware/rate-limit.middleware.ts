import type { NextFunction, Request, Response } from 'express';
import type { AppConfig } from '../config/env.ts';
import { AppError } from '../utils/errors.ts';

export type RateLimiterBackend = 'redis_rest' | 'in_memory_single_instance';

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

export interface RateLimiterStats {
  backend: RateLimiterBackend;
  activeBuckets: number;
  maxBuckets: number;
  totalPruned: number;
  totalEvicted: number;
}

export interface RateLimiter {
  readonly backend: RateLimiterBackend;
  middleware(options: RateLimiterOptions): (req: Request, res: Response, next: NextFunction) => void;
  recordFailure(keyPrefix: string, keyPart: string): Promise<void> | void;
  clearFailure(keyPrefix: string, keyPart: string): Promise<void> | void;
  clear(): void;
  dispose(): void;
  getStats(): RateLimiterStats;
}

export function ownerOrIpKey(req: Request): string {
  if (req.auth?.type === 'user' && req.auth.userId) {
    return `u:${req.auth.userId}`;
  }
  if (req.auth?.type === 'guest' && req.auth.guestId) {
    return `g:${req.auth.guestId}`;
  }
  return `ip:${req.ip || 'unknown'}`;
}

export class InMemoryRateLimiter implements RateLimiter {
  readonly backend: RateLimiterBackend = 'in_memory_single_instance';
  private readonly buckets = new Map<string, RateBucket>();
  private readonly maxBuckets: number;
  private readonly cleanupTimer: ReturnType<typeof setInterval> | null;
  private totalPruned = 0;
  private totalEvicted = 0;

  constructor(options?: { maxBuckets?: number; cleanupIntervalMs?: number }) {
    this.maxBuckets = Math.max(1, options?.maxBuckets ?? 10_000);
    const cleanupIntervalMs = options?.cleanupIntervalMs ?? 60_000;
    if (cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => {
        this.pruneExpired(Date.now());
      }, cleanupIntervalMs);
      this.cleanupTimer.unref();
    } else {
      this.cleanupTimer = null;
    }
  }

  clear() {
    this.buckets.clear();
  }

  dispose() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
    }
    this.buckets.clear();
  }

  pruneExpired(now = Date.now()): number {
    let pruned = 0;
    for (const [key, bucket] of this.buckets.entries()) {
      if (now >= bucket.resetAt && now >= bucket.lockedUntil) {
        this.buckets.delete(key);
        pruned += 1;
      }
    }
    this.totalPruned += pruned;
    return pruned;
  }

  getStats(): RateLimiterStats {
    return {
      backend: this.backend,
      activeBuckets: this.buckets.size,
      maxBuckets: this.maxBuckets,
      totalPruned: this.totalPruned,
      totalEvicted: this.totalEvicted,
    };
  }

  private setBounded(key: string, bucket: RateBucket, now: number) {
    if (this.buckets.has(key)) {
      // Refresh insertion order for LRU eviction
      this.buckets.delete(key);
    } else if (this.buckets.size >= this.maxBuckets) {
      this.pruneExpired(now);
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
        this.totalEvicted += 1;
      }
    }
    this.buckets.set(key, bucket);
  }

  middleware(options: RateLimiterOptions) {
    return (req: Request, res: Response, next: NextFunction) => {
      const now = Date.now();
      const customKey = options.keyGenerator ? options.keyGenerator(req) : req.ip || 'unknown';
      const key = `${options.keyPrefix}:${customKey}`;

      const existing = this.buckets.get(key);
      let bucket: RateBucket;
      if (!existing || now >= existing.resetAt) {
        bucket = {
          count: 0,
          resetAt: now + options.windowMs,
          consecutiveFailures: existing && now < existing.lockedUntil ? existing.consecutiveFailures : 0,
          lockedUntil: existing && now < existing.lockedUntil ? existing.lockedUntil : 0,
        };
      } else {
        bucket = existing;
      }

      if (options.enableFailureBackoff && now < bucket.lockedUntil) {
        const retryAfter = Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
        res.setHeader('Retry-After', String(retryAfter));
        next(new AppError(429, 'RATE_LIMITED', 'Too many failed attempts. Please try again later.'));
        return;
      }

      bucket.count += 1;
      this.setBounded(key, bucket, now);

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
    const existing = this.buckets.get(key);
    const bucket: RateBucket = existing
      ? {
          ...existing,
          resetAt: Math.max(existing.resetAt, now + 60_000),
        }
      : {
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
    this.setBounded(key, bucket, now);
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

export class UpstashRedisRateLimiter implements RateLimiter {
  readonly backend: RateLimiterBackend = 'redis_rest';
  private readonly restUrl: string;
  private readonly restToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly fallback: InMemoryRateLimiter;
  private readonly timeoutMs: number;
  private lastWarnAt = 0;

  constructor(options: {
    restUrl: string;
    restToken: string;
    fetchImpl?: typeof fetch;
    fallback?: InMemoryRateLimiter;
    timeoutMs?: number;
  }) {
    this.restUrl = options.restUrl.replace(/\/+$/, '');
    this.restToken = options.restToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.fallback = options.fallback ?? new InMemoryRateLimiter();
    this.timeoutMs = options.timeoutMs ?? 1500;
  }

  clear() {
    this.fallback.clear();
  }

  dispose() {
    this.fallback.dispose();
  }

  getStats(): RateLimiterStats {
    return {
      ...this.fallback.getStats(),
      backend: this.backend,
    };
  }

  private warnFallback(err: unknown) {
    const now = Date.now();
    if (now - this.lastWarnAt > 30_000) {
      this.lastWarnAt = now;
      console.warn(
        '[PugyoLink] Redis rate-limiter unavailable, falling back to in-memory limiter:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private async runPipeline(commands: Array<Array<string | number>>): Promise<Array<{ result?: unknown; error?: string }>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchImpl(`${this.restUrl}/pipeline`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.restToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(commands),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Redis REST status ${res.status}`);
      }
      const data = (await res.json()) as Array<{ result?: unknown; error?: string }>;
      if (!Array.isArray(data)) {
        throw new Error('Unexpected Redis REST response shape');
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  middleware(options: RateLimiterOptions) {
    const fallbackMiddleware = this.fallback.middleware(options);

    return async (req: Request, res: Response, next: NextFunction) => {
      const customKey = options.keyGenerator ? options.keyGenerator(req) : req.ip || 'unknown';
      const baseKey = `rl:${options.keyPrefix}:${customKey}`;
      const lockKey = `${baseKey}:lock`;

      try {
        const commands: Array<Array<string | number>> = [
          ['INCR', baseKey],
          ['PEXPIRE', baseKey, options.windowMs, 'NX'],
          ['PTTL', baseKey],
        ];
        if (options.enableFailureBackoff) {
          commands.push(['PTTL', lockKey]);
        }

        const results = await this.runPipeline(commands);
        const count = Number(results[0]?.result ?? 0);
        const pttl = Number(results[2]?.result ?? options.windowMs);
        const lockPttl = options.enableFailureBackoff ? Number(results[3]?.result ?? -2) : -2;

        if (options.enableFailureBackoff && lockPttl > 0) {
          const retryAfter = Math.max(1, Math.ceil(lockPttl / 1000));
          res.setHeader('Retry-After', String(retryAfter));
          next(new AppError(429, 'RATE_LIMITED', 'Too many failed attempts. Please try again later.'));
          return;
        }

        if (count > options.maxRequests) {
          const retryAfter = Math.max(1, Math.ceil((pttl > 0 ? pttl : options.windowMs) / 1000));
          res.setHeader('Retry-After', String(retryAfter));
          next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please slow down.'));
          return;
        }

        next();
      } catch (err) {
        this.warnFallback(err);
        fallbackMiddleware(req, res, next);
      }
    };
  }

  async recordFailure(keyPrefix: string, keyPart: string): Promise<void> {
    this.fallback.recordFailure(keyPrefix, keyPart);
    const baseKey = `rl:${keyPrefix}:${keyPart}`;
    const failKey = `${baseKey}:fail`;
    const lockKey = `${baseKey}:lock`;
    try {
      const results = await this.runPipeline([
        ['INCR', failKey],
        ['PEXPIRE', failKey, 900_000],
      ]);
      const failures = Number(results[0]?.result ?? 1);
      if (failures >= 5) {
        const backoffSec = Math.min(900, 15 * Math.pow(2, failures - 5));
        await this.runPipeline([['SET', lockKey, '1', 'PX', backoffSec * 1000]]);
      }
    } catch (err) {
      this.warnFallback(err);
    }
  }

  async clearFailure(keyPrefix: string, keyPart: string): Promise<void> {
    this.fallback.clearFailure(keyPrefix, keyPart);
    const baseKey = `rl:${keyPrefix}:${keyPart}`;
    try {
      await this.runPipeline([['DEL', `${baseKey}:fail`, `${baseKey}:lock`]]);
    } catch (err) {
      this.warnFallback(err);
    }
  }
}

export function createRateLimiter(config: AppConfig, fetchImpl?: typeof fetch): RateLimiter {
  if (config.rateLimit.isDistributedConfigured) {
    return new UpstashRedisRateLimiter({
      restUrl: config.rateLimit.redisRestUrl,
      restToken: config.rateLimit.redisRestToken,
      fetchImpl,
    });
  }
  return new InMemoryRateLimiter();
}
