import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { S3Client } from '@aws-sdk/client-s3';
import { createBackendApp, verifyPreviewBearerJwt } from '../src/app.ts';
import { createB2S3Client } from '../src/config/storage.ts';
import { B2StorageService } from '../src/services/b2-storage.service.ts';
import { PreviewLocalAdapter } from '../src/services/preview-store.ts';
import { createTestHarness } from './helpers/test-harness.ts';

let cleanupFn: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (cleanupFn) {
    await cleanupFn();
    cleanupFn = null;
  }
});

describe('Upload Size Signing, Multipart Part Validation & Concurrent Quota Enforcement (Issue 2)', () => {
  it('signs Content-Length in B2 presigned PutObject and UploadPart URLs when signContentLength is enabled', async () => {
    const s3 = new S3Client({
      region: 'us-west-004',
      endpoint: 'https://s3.us-west-004.backblazeb2.com',
      forcePathStyle: true,
      credentials: { accessKeyId: 'test-key-id', secretAccessKey: 'test-secret-key' },
    });

    const signedStorage = new B2StorageService(s3, 'pugyolink-private', { signContentLength: true });
    const putUrl = await signedStorage.signPutObjectUrl('uploads/user/u1/doc.pdf', 'application/pdf', 4096);
    const putParsed = new URL(putUrl);
    const putSignedHeaders = (putParsed.searchParams.get('X-Amz-SignedHeaders') || '').split(';');
    assert.ok(putSignedHeaders.includes('content-length'), 'PutObject must sign content-length header');

    const partUrl = await signedStorage.signUploadPartUrl('uploads/user/u1/big.bin', 'upload-123', 1, 5 * 1024 * 1024);
    const partParsed = new URL(partUrl);
    const partSignedHeaders = (partParsed.searchParams.get('X-Amz-SignedHeaders') || '').split(';');
    assert.ok(partSignedHeaders.includes('content-length'), 'UploadPart must sign content-length header');

    const unsignedStorage = new B2StorageService(s3, 'pugyolink-private', { signContentLength: false });
    const unsignedPut = new URL(await unsignedStorage.signPutObjectUrl('uploads/user/u1/doc.pdf', 'application/pdf', 4096));
    assert.ok(
      !(unsignedPut.searchParams.get('X-Amz-SignedHeaders') || '').split(';').includes('content-length'),
      'Fallback toggle B2_SIGN_CONTENT_LENGTH=false should omit content-length from signed headers'
    );
  });

  it('generates path-style B2 presigned URLs without default CRC32 checksum headers or extra signed headers', async () => {
    const s3 = createB2S3Client({
      b2: {
        endpoint: 'https://s3.us-east-005.backblazeb2.com',
        region: 'us-east-005',
        bucketName: 'pugyolink-files',
        accessKeyId: 'test-key-id',
        secretAccessKey: 'test-secret-key',
        signContentLength: true,
        isConfigured: true,
      },
    } as any);
    assert.ok(s3, 'createB2S3Client should return an S3Client when B2 is configured');

    const storage = new B2StorageService(s3, 'pugyolink-files', { signContentLength: true });
    const putUrl = new URL(await storage.signPutObjectUrl('uploads/guest/g1/hello.txt', 'text/plain', 12, 900));
    assert.equal(putUrl.origin, 'https://s3.us-east-005.backblazeb2.com');
    assert.equal(putUrl.pathname, '/pugyolink-files/uploads/guest/g1/hello.txt');
    assert.equal(putUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
    assert.equal(putUrl.searchParams.get('X-Amz-Expires'), '900');
    assert.equal(putUrl.searchParams.has('x-amz-sdk-checksum-algorithm'), false);
    assert.equal(putUrl.searchParams.has('x-amz-checksum-crc32'), false);

    const partUrl = new URL(
      await storage.signUploadPartUrl('uploads/guest/g1/big.bin', 'upload-123', 1, 5 * 1024 * 1024, 900)
    );
    assert.equal(partUrl.pathname, '/pugyolink-files/uploads/guest/g1/big.bin');
    assert.equal(partUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
    assert.equal(partUrl.searchParams.get('partNumber'), '1');
    assert.equal(partUrl.searchParams.get('uploadId'), 'upload-123');
    assert.equal(partUrl.searchParams.has('x-amz-sdk-checksum-algorithm'), false);
    assert.equal(partUrl.searchParams.has('x-amz-checksum-crc32'), false);
  });

  it('rejects mismatched Content-Length / payload byte size on preview storage PUT endpoints', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pugyo-preview-test-'));
    const signingSecret = 'preview-test-signing-secret-0123456789';
    const baseCfg = {
      appMode: 'preview' as const,
      port: 0,
      appUrl: 'http://127.0.0.1:3000',
      apiUrl: 'http://127.0.0.1:3000',
      sessionSigningSecret: signingSecret,
      csrfSecret: 'csrf-secret',
      cronSecret: 'cron-secret',
      guestCookieCrossSite: false,
      isProduction: false,
      enableInProcessCleanup: false,
      cleanupIntervalMs: 60_000,
      cleanupBatchSize: 50,
      quotas: {
        maxFileSizeBytes: 50 * 1024 * 1024,
        maxFilesPerShare: 10,
        maxActiveStorageBytesGuest: 50 * 1024 * 1024,
        maxActiveStorageBytesUser: 50 * 1024 * 1024,
        maxConcurrentUploads: 5,
      },
      supabase: { url: '', anonKey: '', serviceRoleKey: '', isConfigured: false },
      b2: {
        endpoint: '',
        region: '',
        bucketName: '',
        accessKeyId: '',
        secretAccessKey: '',
        signContentLength: true,
        isConfigured: false,
      },
      rateLimit: { redisRestUrl: '', redisRestToken: '', isDistributedConfigured: false },
      frontend: { viteSupabaseUrl: '', viteSupabaseAnonKey: '', isConfigured: false },
      missingEnvVars: [],
    };

    const preview = new PreviewLocalAdapter(tmpDir, signingSecret, 'http://127.0.0.1:3000');
    const { app, rateLimiter } = createBackendApp({
      config: baseCfg,
      db: preview,
      storage: preview,
      verifyJwt: async (jwt) => verifyPreviewBearerJwt(signingSecret, jwt),
      previewStorage: preview,
    });

    const server = await new Promise<import('http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as import('net').AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    cleanupFn = async () => {
      rateLimiter.dispose();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    };

    const putSigned = await preview.signPutObjectUrl('uploads/user/u1/exact.bin', 'application/octet-stream', 100);
    const putUrl = `${baseUrl}${new URL(putSigned).pathname}${new URL(putSigned).search}`;

    // Oversized body rejected immediately at PUT time
    const badPut = await fetch(putUrl, { method: 'PUT', body: Buffer.alloc(150, 1) });
    assert.equal(badPut.status, 400);

    // Exact body accepted
    const goodPut = await fetch(putUrl, { method: 'PUT', body: Buffer.alloc(100, 1) });
    assert.equal(goodPut.status, 200);

    // Part endpoint also enforces expected part size
    const partSigned = await preview.signUploadPartUrl('uploads/user/u1/big.bin', 'mpu_test', 1, 64);
    const partUrl = `${baseUrl}${new URL(partSigned).pathname}${new URL(partSigned).search}`;
    const badPart = await fetch(partUrl, { method: 'PUT', body: Buffer.alloc(32, 2) });
    assert.equal(badPart.status, 400);
    const goodPart = await fetch(partUrl, { method: 'PUT', body: Buffer.alloc(64, 2) });
    assert.equal(goodPart.status, 200);
  });

  it('prevents concurrent upload initialization from bypassing storage quota or concurrency limits', async () => {
    const h = await createTestHarness({
      quotas: {
        maxFileSizeBytes: 1000,
        maxFilesPerShare: 10,
        maxActiveStorageBytesGuest: 1000,
        maxActiveStorageBytesUser: 1000, // Fits strictly 2x 400-byte files
        maxConcurrentUploads: 3,
      },
    });
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-quota', 'quota@example.com');

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`${h.baseUrl}/api/uploads`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
          body: JSON.stringify({ filename: `file-${idx}.bin`, sizeBytes: 400 }),
        })
      )
    );

    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 413 || r.status === 409);
    assert.equal(created.length, 2, 'Only 2 uploads (800 bytes) fit inside 1000-byte quota');
    assert.equal(rejected.length, 3);
  });

  it('validates deterministic multipart part boundaries, rejects expired reservations, and releases quota on cancel', async () => {
    const h = await createTestHarness({
      quotas: {
        maxFileSizeBytes: 20 * 1024 * 1024,
        maxFilesPerShare: 10,
        maxActiveStorageBytesGuest: 20 * 1024 * 1024,
        maxActiveStorageBytesUser: 8 * 1024 * 1024,
        maxConcurrentUploads: 2,
      },
    });
    cleanupFn = h.close;
    const jwt = await h.issueUserJwt('u-mp', 'mp@example.com');

    // 6MB upload -> part 1 = 5MB, part 2 = 1MB
    const totalSize = 6 * 1024 * 1024;
    const init = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'movie.mp4', sizeBytes: totalSize }),
    });
    assert.equal(init.status, 201);
    const initBody = (await init.json()) as {
      fileId: string;
      partSizeBytes: number;
      totalParts: number;
      presignedUrls: Array<{ partNumber: number; url: string }>;
    };
    assert.equal(initBody.totalParts, 2);
    assert.equal(initBody.partSizeBytes, 5 * 1024 * 1024);
    assert.equal(initBody.presignedUrls.length, 2);

    // Out-of-range part signing rejected
    const badPartSign = await fetch(`${h.baseUrl}/api/uploads/${initBody.fileId}/parts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ partNumbers: [3] }),
    });
    assert.equal(badPartSign.status, 400);

    // Upload mismatched per-part sizes (4MB + 2MB = 6MB total, but violates 5MB non-final part rule)
    const fileRec = (await h.db.getFileById(initBody.fileId))!;
    h.storage.putFakePart(fileRec.b2UploadId!, 1, Buffer.alloc(4 * 1024 * 1024, 1));
    h.storage.putFakePart(fileRec.b2UploadId!, 2, Buffer.alloc(2 * 1024 * 1024, 2));

    const badComp = await fetch(`${h.baseUrl}/api/uploads/${initBody.fileId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({}),
    });
    assert.equal(badComp.status, 400);
    assert.equal(h.storage.multiparts.size, 0);
    assert.equal((await h.db.getFileById(initBody.fileId))?.uploadStatus, 'failed');

    // Start a fresh 6MB upload and verify cancel releases quota immediately
    const init2 = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'cancelme.mp4', sizeBytes: totalSize }),
    });
    assert.equal(init2.status, 201);
    const { fileId: id2 } = (await init2.json()) as { fileId: string };

    const cancelRes = await fetch(`${h.baseUrl}/api/uploads/${id2}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(h.storage.multiparts.size, 0);

    // Full 6MB upload now succeeds again because quota was released
    const init3 = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'final.mp4', sizeBytes: totalSize }),
    });
    assert.equal(init3.status, 201);
    const { fileId: id3 } = (await init3.json()) as { fileId: string };

    // Expired reservation rejects signParts & complete
    const rec3 = (await h.db.getFileById(id3))!;
    rec3.reservedExpiresAt = new Date(Date.now() - 10_000).toISOString();
    const expSign = await fetch(`${h.baseUrl}/api/uploads/${id3}/parts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ partNumbers: [1] }),
    });
    assert.equal(expSign.status, 410);
    // Start another upload to also verify completeUpload rejects expired reservation
    const init4 = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ filename: 'exp-comp.mp4', sizeBytes: totalSize }),
    });
    assert.equal(init4.status, 201);
    const { fileId: id4 } = (await init4.json()) as { fileId: string };
    const rec4 = (await h.db.getFileById(id4))!;
    rec4.reservedExpiresAt = new Date(Date.now() - 10_000).toISOString();
    const expComp = await fetch(`${h.baseUrl}/api/uploads/${id4}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({}),
    });
    assert.equal(expComp.status, 410);
  });
});
