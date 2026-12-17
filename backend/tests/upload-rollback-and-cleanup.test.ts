import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createTestHarness } from './helpers/test-harness.ts';

let cleanupFn: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (cleanupFn) {
    await cleanupFn();
    cleanupFn = null;
  }
});

describe('Upload Rollback & Outbox Cleanup Consistency (Issue 1)', () => {
  it('marks upload failed and releases quota cleanly when B2 CreateMultipartUpload fails', async () => {
    const h = await createTestHarness({
      quotas: {
        maxFileSizeBytes: 50 * 1024 * 1024,
        maxFilesPerShare: 10,
        maxActiveStorageBytesGuest: 25 * 1024 * 1024,
        maxActiveStorageBytesUser: 10 * 1024 * 1024,
        maxConcurrentUploads: 1,
      },
    });
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-pre-fail', 'prefail@example.com');

    h.storage.failCreateMultipart = true;
    const initFail = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'big.bin', sizeBytes: 6 * 1024 * 1024 }),
    });
    assert.equal(initFail.status, 500);
    assert.equal(h.storage.abortCallCount, 0);
    assert.equal(h.db.deletionOutbox.length, 0);
    assert.equal(h.db.files[0]?.uploadStatus, 'failed');

    // Quota & concurrency slot must be released immediately for retry
    h.storage.failCreateMultipart = false;
    const retry = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'big.bin', sizeBytes: 6 * 1024 * 1024 }),
    });
    assert.equal(retry.status, 201);
  });

  it('aborts multipart upload immediately when presigning part 1 fails after CreateMultipartUpload', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-sign-fail', 'signfail@example.com');

    h.storage.failSignPartOnce = true;
    const res = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'part-fail.bin', sizeBytes: 6 * 1024 * 1024 }),
    });
    assert.equal(res.status, 500);
    assert.equal(h.storage.abortCallCount, 1);
    assert.equal(h.storage.multiparts.size, 0);
    assert.equal(h.db.files[0]?.uploadStatus, 'failed');
    assert.equal(h.db.deletionOutbox.length, 0);
  });

  it('queues outbox multipart+object cleanup and keeps deletion_pending until both complete when immediate abort fails', async () => {
    const h = await createTestHarness({
      quotas: {
        maxFileSizeBytes: 50 * 1024 * 1024,
        maxFilesPerShare: 10,
        maxActiveStorageBytesGuest: 25 * 1024 * 1024,
        maxActiveStorageBytesUser: 10 * 1024 * 1024,
        maxConcurrentUploads: 1,
      },
    });
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-abort-fail', 'abortfail@example.com');

    h.storage.failSignPartOnce = true;
    h.storage.failAbortOnce = true;
    const res = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'stuck-abort.bin', sizeBytes: 6 * 1024 * 1024 }),
    });
    assert.equal(res.status, 500);
    assert.equal(h.storage.abortCallCount, 1);
    // Multipart upload still orphaned in storage until outbox runs
    assert.equal(h.storage.multiparts.size, 1);

    const file = h.db.files[0]!;
    assert.equal(file.uploadStatus, 'deletion_pending');
    assert.ok(file.b2UploadId);
    assert.equal(h.db.deletionOutbox.length, 2);
    assert.deepEqual(
      h.db.deletionOutbox.map((o) => o.targetType).sort(),
      ['multipart', 'object']
    );

    // Quota is already released despite deletion_pending so user is not blocked
    const nextUpload = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'next.bin', sizeBytes: 100 }),
    });
    assert.equal(nextUpload.status, 201);

    // Make object deletion fail once while multipart abort succeeds -> file MUST remain deletion_pending
    h.storage.failDeleteOnce = true;
    const firstCleanup = await h.cleanupService.runCleanupCycle(50);
    assert.equal(firstCleanup.completedCount, 1);
    assert.equal(firstCleanup.failedCount, 1);
    assert.equal(h.storage.multiparts.size, 0);
    assert.equal((await h.db.getFileById(file.id))?.uploadStatus, 'deletion_pending');

    // Advance clock past retry backoff and run cleanup again -> object job finishes -> file becomes deleted
    h.db.nowOffsetMs += 35 * 1000;
    const secondCleanup = await h.cleanupService.runCleanupCycle(50);
    assert.equal(secondCleanup.completedCount, 1);
    assert.equal(secondCleanup.failedCount, 0);
    assert.equal((await h.db.getFileById(file.id))?.uploadStatus, 'deleted');
  });

  it('recovers abandoned multipart uploads after reservation expiry via cleanup and stays idempotent on repeat runs', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-crash', 'crash@example.com');

    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'abandoned.bin', sizeBytes: 6 * 1024 * 1024 }),
    });
    assert.equal(init.status, 201);
    const { fileId } = (await init.json()) as { fileId: string };
    assert.equal(h.storage.multiparts.size, 1);

    // Simulate client crashing and reservation TTL (2h) expiring
    h.db.nowOffsetMs += 2 * 3600 * 1000 + 60 * 1000;

    const cronRes1 = await fetch(`${h.baseUrl}/api/internal/cleanup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h.config.cronSecret}` },
    });
    assert.equal(cronRes1.status, 200);
    const body1 = (await cronRes1.json()) as { reapedCount: number; completedCount: number };
    assert.equal(body1.reapedCount, 1);
    assert.equal(body1.completedCount, 2);
    assert.equal(h.storage.multiparts.size, 0);
    assert.equal((await h.db.getFileById(fileId))?.uploadStatus, 'deleted');

    // Repeated cleanup run is idempotent and does nothing
    const cronRes2 = await fetch(`${h.baseUrl}/api/internal/cleanup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h.config.cronSecret}` },
    });
    assert.equal(cronRes2.status, 200);
    const body2 = (await cronRes2.json()) as { reapedCount: number; completedCount: number };
    assert.equal(body2.reapedCount, 0);
    assert.equal(body2.completedCount, 0);
  });
});
