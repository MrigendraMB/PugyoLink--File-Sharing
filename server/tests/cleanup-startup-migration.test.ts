import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { loadConfig } from '../../server/src/config/env.ts';
import { createTestHarness } from './helpers/test-harness.ts';

let cleanupFn: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (cleanupFn) {
    await cleanupFn();
    cleanupFn = null;
  }
});

describe('Cleanup Outbox, Production Fail-Closed Startup & SQL RLS/RPC Verification', () => {
  it('handles failed B2 deletions via deletion_pending + outbox exponential retry until recovery', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const userJwt = await h.issueUserJwt('u-clean', 'clean@example.com');

    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ filename: 'retry.zip', sizeBytes: 50 }),
    });
    const { fileId } = (await init.json()) as { fileId: string };
    const rec = (await h.db.getFileById(fileId))!;
    h.storage.putFakeObject(rec.storageKey, Buffer.alloc(50, 2));
    await fetch(`${h.baseUrl}/api/uploads/${fileId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({}),
    });

    // Inject transient B2 failure before deleting file
    h.storage.failDeleteOnce = true;

    const delRes = await fetch(`${h.baseUrl}/api/files/${fileId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.equal(delRes.status, 200);

    // File must remain deletion_pending and outbox item must be pending retry with attempts=1
    const pendingFile = await h.db.getFileById(fileId);
    assert.equal(pendingFile?.uploadStatus, 'deletion_pending');
    assert.equal(h.db.deletionOutbox.length, 1);
    assert.equal(h.db.deletionOutbox[0].status, 'pending');
    assert.equal(h.db.deletionOutbox[0].attempts, 1);

    // Advance past 30s backoff and invoke CRON_SECRET-protected cleanup endpoint
    h.db.nowOffsetMs += 35 * 1000;

    // Missing or wrong CRON_SECRET rejected
    const badCron = await fetch(`${h.baseUrl}/api/internal/cleanup`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    assert.equal(badCron.status, 401);

    const goodCron = await fetch(`${h.baseUrl}/api/internal/cleanup`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${h.config.cronSecret}` },
    });
    assert.equal(goodCron.status, 200);
    const cronResult = (await goodCron.json()) as { completedCount: number; failedCount: number };
    assert.equal(cronResult.completedCount, 1);
    assert.equal(cronResult.failedCount, 0);
    assert.equal((await h.db.getFileById(fileId))?.uploadStatus, 'deleted');
    assert.equal((await h.storage.headObject(rec.storageKey)).exists, false);
  });

  it('prevents concurrent cleanup workers from double-processing claimed outbox items', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;
    const userJwt = await h.issueUserJwt('u-workers', 'workers@example.com');

    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({ filename: 'concurrent.bin', sizeBytes: 40 }),
    });
    const { fileId } = (await init.json()) as { fileId: string };
    const rec = (await h.db.getFileById(fileId))!;
    h.storage.putFakeObject(rec.storageKey, Buffer.alloc(40, 5));
    await fetch(`${h.baseUrl}/api/uploads/${fileId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
      body: JSON.stringify({}),
    });

    await h.db.queueFileDeletion(fileId);
    h.storage.deleteDelayMs = 40;

    // Simulate two independent workers racing on claimDeletionOutboxBatch
    const [batchA, batchB] = await Promise.all([
      h.db.claimDeletionOutboxBatch(50, 120),
      h.db.claimDeletionOutboxBatch(50, 120),
    ]);
    assert.equal(batchA.length + batchB.length, 1);

    // Also test in-process CleanupService lock coalesces overlapping triggers
    const [c1, c2] = await Promise.all([
      h.cleanupService.runCleanupCycle(50),
      h.cleanupService.runCleanupCycle(50),
    ]);
    assert.equal(c1.claimedCount, c2.claimedCount);
  });

  it('fails closed on APP_MODE=production startup when required secrets are missing', () => {
    assert.throws(
      () =>
        loadConfig({
          APP_MODE: 'production',
          NODE_ENV: 'production',
        }),
      /APP_MODE=production startup aborted/
    );
  });

  it('verifies SQL migration enables RLS on every table and restricts SECURITY DEFINER RPCs to service_role', () => {
    const migrationPath = path.resolve(process.cwd(), 'supabase/migrations/0001_initial_schema.sql');
    const sql = fs.readFileSync(migrationPath, 'utf8');

    const tables = [
      'profiles',
      'guest_sessions',
      'files',
      'share_links',
      'share_link_files',
      'download_authorizations',
      'download_events',
      'deletion_outbox',
    ];
    for (const t of tables) {
      assert.match(
        sql,
        new RegExp(`ALTER TABLE public\\.${t} ENABLE ROW LEVEL SECURITY;`),
        `Missing RLS enablement for table ${t}`
      );
    }

    const rpcs = [
      'resolve_or_rotate_guest_session',
      'reserve_upload_quota',
      'transfer_guest_ownership',
      'create_share_bundle',
      'authorize_share_download',
      'queue_file_deletion',
      'reap_expired_resources',
      'claim_deletion_outbox_batch',
    ];
    for (const fn of rpcs) {
      assert.match(
        sql,
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}.*FROM PUBLIC, anon, authenticated;`),
        `Missing REVOKE ALL on RPC ${fn}`
      );
      assert.match(
        sql,
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}.*TO service_role;`),
        `Missing GRANT EXECUTE TO service_role on RPC ${fn}`
      );
    }
  });
});
