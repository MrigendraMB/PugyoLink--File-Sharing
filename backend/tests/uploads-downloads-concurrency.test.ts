import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createTestHarness } from './helpers/test-harness.ts';

let cleanupFn: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (cleanupFn) {
    await cleanupFn();
    cleanupFn = null;
  }
});

describe('Uploads & Downloads: Verification, Concurrency, Idempotency & Brute Force', () => {
  it('rejects unauthorized multipart completion, forged part lists, and HeadObject size mismatches', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;

    const ownerJwt = await h.issueUserJwt('owner-1', 'owner@example.com');
    const attackerJwt = await h.issueUserJwt('attacker-1', 'attacker@example.com');

    // Initiate >5MB multipart upload
    const sizeBytes = 6 * 1024 * 1024;
    const initRes = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        filename: '../../evil.html',
        sizeBytes,
        mimeType: 'text/html',
        expirationWindow: '24h',
      }),
    });
    assert.equal(initRes.status, 201);
    const initData = (await initRes.json()) as { fileId: string; strategy: string };
    assert.equal(initData.strategy, 'multipart');

    const fileRec = await h.db.getFileById(initData.fileId);
    assert.ok(fileRec && fileRec.b2UploadId);
    assert.equal(fileRec.originalFilename, 'evil.html'); // Path traversal stripped
    assert.ok(fileRec.storageKey.startsWith('uploads/user/owner-1/'));

    // Attacker cannot sign parts or complete owner's multipart upload
    const atkSign = await fetch(`${h.baseUrl}/api/uploads/${fileRec.id}/parts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attackerJwt}` },
      body: JSON.stringify({ partNumbers: [1] }),
    });
    assert.equal(atkSign.status, 403);

    const atkComp = await fetch(`${h.baseUrl}/api/uploads/${fileRec.id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${attackerJwt}` },
      body: JSON.stringify({}),
    });
    assert.equal(atkComp.status, 403);

    // Owner uploads only part 1 (5MB) and attempts completion with forged part list -> rejected by ListParts
    h.storage.putFakePart(fileRec.b2UploadId, 1, Buffer.alloc(5 * 1024 * 1024, 1));
    const forgedRes = await fetch(`${h.baseUrl}/api/uploads/${fileRec.id}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({
        parts: [
          { partNumber: 1, etag: '"fake1"' },
          { partNumber: 2, etag: '"fake2"' },
        ],
      }),
    });
    assert.equal(forgedRes.status, 400);

    // Single PUT size mismatch rejected by HeadObject and object deleted from storage
    const singleInit = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({ filename: 'mismatch.bin', sizeBytes: 100, expirationWindow: '24h' }),
    });
    const { fileId: singleId } = (await singleInit.json()) as { fileId: string };
    const singleRec = (await h.db.getFileById(singleId))!;
    h.storage.putFakeObject(singleRec.storageKey, Buffer.alloc(200, 9)); // Client uploaded wrong size!

    const mismatchComp = await fetch(`${h.baseUrl}/api/uploads/${singleId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerJwt}` },
      body: JSON.stringify({}),
    });
    assert.equal(mismatchComp.status, 400);
    assert.equal((await h.storage.headObject(singleRec.storageKey)).exists, false);
    assert.equal((await h.db.getFileById(singleId))?.uploadStatus, 'failed');
  });

  it('enforces atomic concurrent download limits, idempotency reuse vs 409 expiration, brute-force backoff, revocation, and safe attachment headers', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const userJwt = await h.issueUserJwt('u-dl', 'dl@example.com');

    // Upload an active HTML file to verify unsafe-MIME neutralization
    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ filename: 'payload.svg', sizeBytes: 64, mimeType: 'image/svg+xml' }),
    });
    const { fileId } = (await init.json()) as { fileId: string };
    const rec = (await h.db.getFileById(fileId))!;
    h.storage.putFakeObject(rec.storageKey, Buffer.alloc(64, 3), 'image/svg+xml');
    await fetch(`${h.baseUrl}/api/uploads/${fileId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({}),
    });

    // Create password-protected share with maxDownloads=2
    const shareRes = await fetch(`${h.baseUrl}/api/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({
        fileIds: [fileId],
        expirationWindow: '24h',
        password: 'correct-horse-battery',
        maxDownloads: 2,
      }),
    });
    assert.equal(shareRes.status, 201);
    const { share, shareToken } = (await shareRes.json()) as {
      share: { id: string };
      shareToken: string;
    };

    // Brute-force wrong password 5+ times -> exponential 429 lockout
    for (let i = 0; i < 5; i += 1) {
      const badPw = await fetch(`${h.baseUrl}/api/shares/${shareToken}/verify-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: `wrong-${i}` }),
      });
      assert.equal(badPw.status, 401);
    }
    const lockedPw = await fetch(`${h.baseUrl}/api/shares/${shareToken}/verify-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'correct-horse-battery' }),
    });
    assert.equal(lockedPw.status, 429);
    assert.ok(lockedPw.headers.get('retry-after'));

    // Clear rate limiter for testing download concurrency & idempotency
    h.rateLimiter.clear();

    const unlockRes = await fetch(`${h.baseUrl}/api/shares/${shareToken}/verify-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'correct-horse-battery' }),
    });
    assert.equal(unlockRes.status, 200);
    const { unlockToken } = (await unlockRes.json()) as { unlockToken: string };

    // 5 concurrent download authorizations against maxDownloads=2 -> strictly 2 succeed
    const attempts = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `concurrent-key-${idx}-12345`,
            'X-Share-Unlock-Token': unlockToken,
          },
          body: JSON.stringify({ fileId }),
        })
      )
    );
    const okResponses = attempts.filter((r) => r.status === 200);
    const limitResponses = attempts.filter((r) => r.status === 410);
    assert.equal(okResponses.length, 2);
    assert.equal(limitResponses.length, 3);

    // Check safe attachment MIME override on SVG -> application/octet-stream + no-store + no-referrer
    assert.equal(h.storage.lastSignedGetParams[0]?.safeContentType, 'application/octet-stream');
    assert.equal(okResponses[0].headers.get('referrer-policy'), 'no-referrer');
    assert.match(okResponses[0].headers.get('cache-control') || '', /no-store/);

    // Verify Idempotency-Key replay within 60s returns exact original URL without incrementing count
    const firstBody = (await okResponses[0].json()) as { downloadUrl: string; downloadCount: number };
    const replayRes = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'concurrent-key-0-12345',
        'X-Share-Unlock-Token': unlockToken,
      },
      body: JSON.stringify({ fileId }),
    });
    // Wait: find whichever index succeeded first!
    const successIdx = attempts.findIndex((r) => r.status === 200);
    const idemReplay = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `concurrent-key-${successIdx}-12345`,
        'X-Share-Unlock-Token': unlockToken,
      },
      body: JSON.stringify({ fileId }),
    });
    assert.equal(idemReplay.status, 200);
    const replayJson = (await idemReplay.json()) as { downloadUrl: string; reused: boolean; downloadCount: number };
    assert.equal(replayJson.reused, true);
    assert.equal(replayJson.downloadUrl, firstBody.downloadUrl);
    assert.equal(replayJson.downloadCount, 2);
    void replayRes;

    // Advance past 60s URL expiration -> retrying the expired Idempotency-Key returns 409 Conflict
    h.db.nowOffsetMs += 65 * 1000;
    const expiredKeyRes = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `concurrent-key-${successIdx}-12345`,
        'X-Share-Unlock-Token': unlockToken,
      },
      body: JSON.stringify({ fileId }),
    });
    assert.equal(expiredKeyRes.status, 409);

    // Revoke active share -> access denied immediately
    const revRes = await fetch(`${h.baseUrl}/api/shares/${share.id}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({}),
    });
    assert.equal(revRes.status, 200);

    const revokedPub = await fetch(`${h.baseUrl}/api/shares/${shareToken}`);
    const revokedJson = (await revokedPub.json()) as { share: { status: string; files: unknown[] } };
    assert.equal(revokedJson.share.status, 'Revoked');
    assert.equal(revokedJson.share.files.length, 0);

    const revokedDl = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'after-revoke-key-12345',
        'X-Share-Unlock-Token': unlockToken,
      },
      body: JSON.stringify({ fileId }),
    });
    assert.equal(revokedDl.status, 410);
  });

  it('denies expired share links immediately before cleanup worker runs', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const userJwt = await h.issueUserJwt('u-exp', 'exp@example.com');

    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ filename: 'doc.pdf', sizeBytes: 32 }),
    });
    const { fileId } = (await init.json()) as { fileId: string };
    const rec = (await h.db.getFileById(fileId))!;
    h.storage.putFakeObject(rec.storageKey, Buffer.alloc(32, 1));
    await fetch(`${h.baseUrl}/api/uploads/${fileId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({}),
    });

    const shareRes = await fetch(`${h.baseUrl}/api/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ fileIds: [fileId], expirationWindow: '24h' }),
    });
    const { shareToken } = (await shareRes.json()) as { shareToken: string };

    // Move time forward 25 hours without running cleanup
    h.db.nowOffsetMs += 25 * 3600 * 1000;

    const dlRes = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'expired-attempt-12345',
      },
      body: JSON.stringify({ fileId }),
    });
    assert.equal(dlRes.status, 410);
  });

  it('qualifies share_links.download_count in authorize_share_download migration 0004 and restricts execution to service_role', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase/migrations/0004_fix_authorize_share_download_ambiguity.sql'
    );
    const sql = fs.readFileSync(migrationPath, 'utf8');

    assert.match(sql, /UPDATE public\.share_links sl/);
    assert.match(sql, /SET download_count = sl\.download_count \+ 1/);
    assert.match(sql, /WHERE sl\.id = v_share\.id/);
    assert.match(sql, /RETURNING sl\.download_count INTO v_share\.download_count;/);
    assert.match(
      sql,
      /REVOKE ALL ON FUNCTION public\.authorize_share_download\(TEXT, UUID, TEXT, BOOLEAN, INTEGER\) FROM PUBLIC, anon, authenticated;/
    );
    assert.match(
      sql,
      /GRANT EXECUTE ON FUNCTION public\.authorize_share_download\(TEXT, UUID, TEXT, BOOLEAN, INTEGER\) TO service_role;/
    );
  });

  it('does not increment download_count more than once for concurrent duplicate requests with the same Idempotency-Key, while separate keys increment once each', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const userJwt = await h.issueUserJwt('u-dup', 'dup@example.com');

    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ filename: 'report.pdf', sizeBytes: 64 }),
    });
    const { fileId } = (await init.json()) as { fileId: string };
    const rec = (await h.db.getFileById(fileId))!;
    h.storage.putFakeObject(rec.storageKey, Buffer.alloc(64, 1));
    await fetch(`${h.baseUrl}/api/uploads/${fileId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({}),
    });

    const shareRes = await fetch(`${h.baseUrl}/api/shares`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ fileIds: [fileId], expirationWindow: '24h', maxDownloads: 5 }),
    });
    const { share, shareToken } = (await shareRes.json()) as {
      share: { id: string };
      shareToken: string;
    };

    // Concurrent duplicate requests sharing the exact same Idempotency-Key
    const sameKey = 'same-attempt-key-12345';
    const concurrentSameKey = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': sameKey,
          },
          body: JSON.stringify({ fileId }),
        })
      )
    );

    // None of them may fail with 500; 200 (or 409 AUTHORIZATION_INCOMPLETE if racing before encrypted URL save)
    for (const res of concurrentSameKey) {
      assert.ok(
        res.status === 200 || res.status === 409,
        `Expected 200 or 409 for concurrent same-key replay, got ${res.status}`
      );
    }

    // Replaying the same key after completion returns reused=true and downloadCount=1
    const replayAfter = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': sameKey,
      },
      body: JSON.stringify({ fileId }),
    });
    assert.equal(replayAfter.status, 200);
    const replayJson = (await replayAfter.json()) as { reused: boolean; downloadCount: number };
    assert.equal(replayJson.reused, true);
    assert.equal(replayJson.downloadCount, 1);

    // A genuinely new download attempt with a different Idempotency-Key increments downloadCount to 2
    const secondAttempt = await fetch(`${h.baseUrl}/api/downloads/${shareToken}/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'second-attempt-key-12345',
      },
      body: JSON.stringify({ fileId }),
    });
    assert.equal(secondAttempt.status, 200);
    const secondJson = (await secondAttempt.json()) as { reused: boolean; downloadCount: number };
    assert.equal(secondJson.reused, false);
    assert.equal(secondJson.downloadCount, 2);

    const statsRes = await fetch(`${h.baseUrl}/api/shares/${share.id}/stats`, {
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.equal(statsRes.status, 200);
    const statsJson = (await statsRes.json()) as { downloadCount: number };
    assert.equal(statsJson.downloadCount, 2);
  });
});
