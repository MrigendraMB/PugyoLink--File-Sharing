import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DownloadCoordinator } from '../src/services/downloadCoordinator.ts';

describe('DownloadCoordinator (Rapid Click Deduplication & Idempotency Key Lifecycle)', () => {
  it('blocks rapid repeated clicks while a download request is in flight', async () => {
    let seq = 0;
    const coordinator = new DownloadCoordinator(() => `key-${++seq}-12345678`);

    let resolveFirst!: (val: { downloadUrl: string }) => void;
    let callCount = 0;
    const seenKeys: string[] = [];

    const firstPromise = coordinator.authorize('file-1', (key) => {
      callCount += 1;
      seenKeys.push(key);
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    });

    assert.equal(coordinator.isInFlight('file-1'), true);

    // Rapid repeated clicks before the first request completes
    const secondOutcome = await coordinator.authorize('file-1', async (key) => {
      callCount += 1;
      seenKeys.push(key);
      return { downloadUrl: 'https://example.com/should-not-run' };
    });
    const thirdOutcome = await coordinator.authorize('file-1', async (key) => {
      callCount += 1;
      seenKeys.push(key);
      return { downloadUrl: 'https://example.com/should-not-run' };
    });

    assert.equal(secondOutcome.status, 'ignored');
    assert.equal(thirdOutcome.status, 'ignored');
    assert.equal(callCount, 1);

    resolveFirst({ downloadUrl: 'https://example.com/file-1' });
    const firstOutcome = await firstPromise;
    assert.equal(firstOutcome.status, 'authorized');
    assert.equal(coordinator.isInFlight('file-1'), false);
    assert.deepEqual(seenKeys, ['key-1-12345678']);
  });

  it('reuses the same idempotency key on transient auto-retry and manual retry after failure, then issues a new key after success', async () => {
    let seq = 0;
    const coordinator = new DownloadCoordinator(() => `key-${++seq}-12345678`);
    const seenKeys: string[] = [];

    // 1. Both initial attempt and auto-retry fail with a network error -> key-1 is preserved for manual retry
    await assert.rejects(
      () =>
        coordinator.authorize('file-1', async (key) => {
          seenKeys.push(key);
          throw new TypeError('Failed to fetch');
        }),
      /Failed to fetch/
    );
    assert.deepEqual(seenKeys, ['key-1-12345678', 'key-1-12345678']);
    assert.equal(coordinator.getPendingKey('file-1'), 'key-1-12345678');

    // 2. Manual retry reuses key-1 and succeeds -> pending key is cleared
    const retryOutcome = await coordinator.authorize('file-1', async (key) => {
      seenKeys.push(key);
      return { downloadUrl: 'https://example.com/ok' };
    });
    assert.equal(retryOutcome.status, 'authorized');
    assert.deepEqual(seenKeys, ['key-1-12345678', 'key-1-12345678', 'key-1-12345678']);
    assert.equal(coordinator.getPendingKey('file-1'), undefined);

    // 3. Genuinely new download attempt receives a fresh key-2
    const nextOutcome = await coordinator.authorize('file-1', async (key) => {
      seenKeys.push(key);
      return { downloadUrl: 'https://example.com/ok-2' };
    });
    assert.equal(nextOutcome.status, 'authorized');
    assert.equal(seenKeys[3], 'key-2-12345678');
  });

  it('discards an expired idempotency key on 409 AUTHORIZATION_EXPIRED so the next attempt gets a fresh key', async () => {
    let seq = 0;
    const coordinator = new DownloadCoordinator(() => `key-${++seq}-12345678`);
    const seenKeys: string[] = [];

    await assert.rejects(() =>
      coordinator.authorize('file-1', async (key) => {
        seenKeys.push(key);
        throw { status: 409, code: 'AUTHORIZATION_EXPIRED', message: 'Expired' };
      })
    );

    assert.equal(coordinator.getPendingKey('file-1'), undefined);

    const outcome = await coordinator.authorize('file-1', async (key) => {
      seenKeys.push(key);
      return { downloadUrl: 'https://example.com/fresh' };
    });
    assert.equal(outcome.status, 'authorized');
    assert.deepEqual(seenKeys, ['key-1-12345678', 'key-2-12345678']);
  });
});
