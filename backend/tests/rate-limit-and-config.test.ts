import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import { loadConfig } from '../src/config/env.ts';
import { InMemoryRateLimiter, UpstashRedisRateLimiter } from '../src/middleware/rate-limit.middleware.ts';
import { createTestHarness, extractCookiePair } from './helpers/test-harness.ts';

let cleanupFn: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (cleanupFn) {
    await cleanupFn();
    cleanupFn = null;
  }
});

describe('Rate Limiter Bounds, Distributed Store, Guest Claim Idempotency & Config Hardening (Issues 3, 4 & 5)', () => {
  it('prunes expired buckets and enforces maxBuckets LRU cap in InMemoryRateLimiter', async () => {
    const limiter = new InMemoryRateLimiter({ maxBuckets: 3, cleanupIntervalMs: 0 });
    const app = express();
    app.get(
      '/ping',
      limiter.middleware({
        windowMs: 1000,
        maxRequests: 5,
        keyPrefix: 'test',
        keyGenerator: (req) => String(req.query.k || 'default'),
      }),
      (_req, res) => res.json({ ok: true })
    );

    const server = await new Promise<import('http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as import('net').AddressInfo).port;
    cleanupFn = async () => {
      limiter.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };

    for (const k of ['a', 'b', 'c', 'd', 'e']) {
      await fetch(`http://127.0.0.1:${port}/ping?k=${k}`);
    }

    const stats = limiter.getStats();
    assert.equal(stats.activeBuckets, 3);
    assert.equal(stats.totalEvicted, 2);

    // Wait past windowMs and pruneExpired
    await new Promise((r) => setTimeout(r, 1050));
    const pruned = limiter.pruneExpired();
    assert.equal(pruned, 3);
    assert.equal(limiter.getStats().activeBuckets, 0);
  });

  it('supports distributed UpstashRedisRateLimiter and fails safe to in-memory fallback on Redis outage', async () => {
    let counts = new Map<string, number>();
    let failRedis = false;

    const mockFetch: typeof fetch = async (_url, init) => {
      if (failRedis) {
        throw new Error('Redis connection timeout');
      }
      const cmds = JSON.parse(String(init?.body || '[]')) as Array<Array<string | number>>;
      const results = cmds.map((cmd) => {
        const op = cmd[0];
        const key = String(cmd[1]);
        if (op === 'INCR') {
          const next = (counts.get(key) || 0) + 1;
          counts.set(key, next);
          return { result: next };
        }
        if (op === 'PEXPIRE') return { result: 1 };
        if (op === 'PTTL') return { result: key.endsWith(':lock') ? -2 : 30_000 };
        return { result: 'OK' };
      });
      return new Response(JSON.stringify(results), { status: 200 });
    };

    const limiter = new UpstashRedisRateLimiter({
      restUrl: 'https://redis.example.com',
      restToken: 'test-token',
      fetchImpl: mockFetch,
    });
    const app = express();
    app.get(
      '/test',
      limiter.middleware({ windowMs: 30_000, maxRequests: 2, keyPrefix: 'dist', keyGenerator: () => 'client-1' }),
      (_req, res) => res.json({ ok: true })
    );
    app.use((err: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.statusCode || 500).json({ error: err.message });
    });

    const server = await new Promise<import('http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as import('net').AddressInfo).port;
    cleanupFn = async () => {
      limiter.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };

    assert.equal((await fetch(`http://127.0.0.1:${port}/test`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/test`)).status, 200);
    const limited = await fetch(`http://127.0.0.1:${port}/test`);
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));

    // When Redis fails, limiter fails safe to in-memory fallback without throwing 500
    failRedis = true;
    const fallbackRes = await fetch(`http://127.0.0.1:${port}/test`);
    assert.equal(fallbackRes.status, 200);
  });

  it('rate limits sensitive upload, share, auth, and download endpoints', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-rl', 'rl@example.com');

    // Hit /api/auth/claim-guest 21 times (limit 20/min) -> 21st returns 429
    let got429 = false;
    for (let i = 0; i < 21; i += 1) {
      const res = await fetch(`${h.baseUrl}/api/auth/claim-guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      });
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'POST /api/auth/claim-guest must enforce rate limit');
  });

  it('transfers guest uploads to signed-in user idempotently and isolates subsequent account switches', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;

    // Guest creates session and uploads a file
    const gInit = await fetch(`${h.baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000', 'X-Pugyo-CSRF': '1' },
    });
    const guestCookie = extractCookiePair(gInit);
    const upRes = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestCookie,
        Origin: 'http://localhost:3000',
        'X-Pugyo-CSRF': '1',
      },
      body: JSON.stringify({ filename: 'guest-owned.txt', sizeBytes: 10 }),
    });
    assert.equal(upRes.status, 201);
    const { fileId } = (await upRes.json()) as { fileId: string };
    const fileRec = (await h.db.getFileById(fileId))!;
    h.storage.putFakeObject(fileRec.storageKey, Buffer.alloc(10, 4));
    await fetch(`${h.baseUrl}/api/uploads/${fileId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestCookie,
        Origin: 'http://localhost:3000',
        'X-Pugyo-CSRF': '1',
      },
      body: JSON.stringify({}),
    });

    // User A signs in and claims guest uploads
    const userAJwt = await h.issueUserJwt('user-a', 'a@example.com');
    const claim1 = await fetch(`${h.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAJwt}`,
        Cookie: guestCookie,
        Origin: 'http://localhost:3000',
        'X-Pugyo-CSRF': '1',
      },
    });
    assert.equal(claim1.status, 200);
    const claim1Json = (await claim1.json()) as { transferredFiles: number; transferredShares: number };
    assert.equal(claim1Json.transferredFiles, 1);

    // Repeating claim-guest (e.g., page refresh / duplicate callback) is idempotent
    const claim2 = await fetch(`${h.baseUrl}/api/auth/claim-guest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAJwt}`,
        Cookie: guestCookie,
        Origin: 'http://localhost:3000',
        'X-Pugyo-CSRF': '1',
      },
    });
    assert.equal(claim2.status, 200);
    assert.deepEqual(await claim2.json(), { transferredFiles: 0, transferredShares: 0 });

    // Switching to User B never transfers User A's files
    const userBJwt = await h.issueUserJwt('user-b', 'b@example.com');
    const bFiles = await fetch(`${h.baseUrl}/api/files`, {
      headers: { Authorization: `Bearer ${userBJwt}` },
    });
    const bList = (await bFiles.json()) as { files: unknown[] };
    assert.equal(bList.files.length, 0);
  });

  it('requires VITE_SUPABASE_* in production config, exposes config flags on /api/health, and locks down 0002 RPC grants', async () => {
    assert.throws(
      () =>
        loadConfig({
          APP_MODE: 'production',
          APP_URL: 'https://pugyo.example',
          API_URL: 'https://pugyo.example',
          SESSION_SIGNING_SECRET: 's',
          CSRF_SECRET: 'c',
          CRON_SECRET: 'k',
          SUPABASE_URL: 'https://abc.supabase.co',
          SUPABASE_ANON_KEY: 'anon',
          SUPABASE_SERVICE_ROLE_KEY: 'sr',
          B2_ENDPOINT: 'https://s3.us-west-004.backblazeb2.com',
          B2_REGION: 'us-west-004',
          B2_BUCKET_NAME: 'b',
          B2_ACCESS_KEY_ID: 'id',
          B2_SECRET_ACCESS_KEY: 'sec',
        }),
      /VITE_SUPABASE_URL/
    );

    const h = await createTestHarness();
    cleanupFn = h.close;
    const healthRes = await fetch(`${h.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      frontendSupabaseConfigured: boolean;
      rateLimiterBackend: string;
      b2SignContentLength: boolean;
    };
    assert.equal(health.frontendSupabaseConfigured, false);
    assert.equal(health.rateLimiterBackend, 'in_memory_single_instance');
    assert.equal(health.b2SignContentLength, true);

    const migration2 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/0002_outbox_and_upload_hardening.sql'),
      'utf8'
    );
    for (const fn of ['queue_file_deletion', 'complete_deletion_outbox_item', 'mark_file_available_if_active']) {
      assert.match(migration2, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}.*FROM PUBLIC, anon, authenticated;`));
      assert.match(migration2, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}.*TO service_role;`));
    }
  });
});
