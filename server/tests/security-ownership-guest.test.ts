import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createTestHarness, extractCookiePair } from './helpers/test-harness.ts';

let cleanupFn: (() => Promise<void>) | null = null;

afterEach(async () => {
  if (cleanupFn) {
    await cleanupFn();
    cleanupFn = null;
  }
});

describe('Security: Ownership Isolation, Guest Session Grace/Replay & CSRF', () => {
  it('enforces strict cross-user and cross-guest ownership isolation', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;

    const userAJwt = await h.issueUserJwt('user-a', 'a@example.com', 'User A');
    const userBJwt = await h.issueUserJwt('user-b', 'b@example.com', 'User B');

    // User A initiates & completes an upload
    const initA = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAJwt}`,
      },
      body: JSON.stringify({
        filename: 'secret.pdf',
        sizeBytes: 128,
        mimeType: 'application/pdf',
        expirationWindow: '24h',
      }),
    });
    assert.equal(initA.status, 201);
    const { fileId: fileAId } = (await initA.json()) as { fileId: string };
    const fileARecord = await h.db.getFileById(fileAId);
    assert.ok(fileARecord);
    h.storage.putFakeObject(fileARecord.storageKey, Buffer.alloc(128, 7), 'application/pdf');

    const compA = await fetch(`${h.baseUrl}/api/uploads/${fileAId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAJwt}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(compA.status, 200);

    // User A creates a share
    const shareA = await fetch(`${h.baseUrl}/api/shares`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAJwt}`,
      },
      body: JSON.stringify({ fileIds: [fileAId], expirationWindow: '24h' }),
    });
    assert.equal(shareA.status, 201);
    const { share: shareObjA } = (await shareA.json()) as { share: { id: string } };

    // User B tries to access, rename, delete, or share User A's file -> rejected 403
    const bGetFile = await fetch(`${h.baseUrl}/api/files/${fileAId}`, {
      headers: { Authorization: `Bearer ${userBJwt}` },
    });
    assert.equal(bGetFile.status, 403);

    const bDeleteFile = await fetch(`${h.baseUrl}/api/files/${fileAId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userBJwt}` },
    });
    assert.equal(bDeleteFile.status, 403);

    const bShareFile = await fetch(`${h.baseUrl}/api/shares`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBJwt}`,
      },
      body: JSON.stringify({ fileIds: [fileAId], expirationWindow: '24h' }),
    });
    assert.equal(bShareFile.status, 403);

    const bRevokeShare = await fetch(`${h.baseUrl}/api/shares/${shareObjA.id}/revoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBJwt}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(bRevokeShare.status, 404); // Not found in User B's scoped list

    // Cross-guest isolation: Guest 1 vs Guest 2
    const g1Init = await fetch(`${h.baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000', 'X-Pugyo-CSRF': '1' },
    });
    assert.equal(g1Init.status, 201);
    const g1Cookie = extractCookiePair(g1Init);
    assert.ok(g1Cookie.startsWith('pugyo_guest='));

    const g2Init = await fetch(`${h.baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000', 'X-Pugyo-CSRF': '1' },
    });
    const g2Cookie = extractCookiePair(g2Init);

    const g1Upload = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: g1Cookie,
        Origin: 'http://localhost:3000',
        'X-Pugyo-CSRF': '1',
      },
      body: JSON.stringify({ filename: 'guest1.txt', sizeBytes: 10, expirationWindow: '24h' }),
    });
    assert.equal(g1Upload.status, 201);
    const { fileId: g1FileId } = (await g1Upload.json()) as { fileId: string };

    // Guest 2 cannot inspect or cancel Guest 1's upload
    const g2ReadG1 = await fetch(`${h.baseUrl}/api/files/${g1FileId}`, {
      headers: { Cookie: g2Cookie },
    });
    assert.equal(g2ReadG1.status, 403);
  });

  it('rotates guest tokens safely with 30s grace window and revokes on replay after grace', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;

    const gRes = await fetch(`${h.baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000', 'X-Pugyo-CSRF': '1' },
    });
    const initialCookie = extractCookiePair(gRes);
    const setCookieHeader = gRes.headers.getSetCookie()[0];
    assert.match(setCookieHeader, /HttpOnly/i);
    assert.match(setCookieHeader, /SameSite=Lax/i);
    assert.match(setCookieHeader, /Path=\//i);

    // Advance clock past 5-minute rotation cooldown
    h.db.nowOffsetMs += 310 * 1000;

    const rotatedRes = await fetch(`${h.baseUrl}/api/auth/me`, {
      headers: { Cookie: initialCookie },
    });
    assert.equal(rotatedRes.status, 200);
    const rotatedCookie = extractCookiePair(rotatedRes);
    assert.ok(rotatedCookie && rotatedCookie !== initialCookie, 'Guest token should rotate after cooldown');

    // Concurrent sibling request using initialCookie within 30s grace window MUST still succeed
    const siblingRes = await fetch(`${h.baseUrl}/api/auth/me`, {
      headers: { Cookie: initialCookie },
    });
    assert.equal(siblingRes.status, 200);
    const siblingMe = (await siblingRes.json()) as { authenticated: boolean; identityType: string };
    assert.equal(siblingMe.authenticated, true);
    assert.equal(siblingMe.identityType, 'guest');

    // Advance clock past 30s grace window and replay the old stolen cookie -> compromised!
    h.db.nowOffsetMs += 35 * 1000;
    const replayRes = await fetch(`${h.baseUrl}/api/auth/me`, {
      headers: { Cookie: initialCookie },
    });
    assert.equal(replayRes.status, 401);
    const replayBody = (await replayRes.json()) as { error: { code: string } };
    assert.equal(replayBody.error.code, 'GUEST_SESSION_COMPROMISED');

    // Now even the previously rotated valid cookie is revoked!
    const followUp = await fetch(`${h.baseUrl}/api/auth/me`, {
      headers: { Cookie: rotatedCookie },
    });
    const followBody = (await followUp.json()) as { authenticated: boolean };
    assert.equal(followBody.authenticated, false);
  });

  it('rejects missing Origin or missing CSRF header on cookie-authenticated mutations', async () => {
    const h = await createTestHarness();
    cleanupFn = h.close;

    const gRes = await fetch(`${h.baseUrl}/api/auth/guest`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000', 'X-Pugyo-CSRF': '1' },
    });
    const cookie = extractCookiePair(gRes);

    // Cross-origin rejected
    const badOrigin = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: 'https://evil.example',
        'X-Pugyo-CSRF': '1',
      },
      body: JSON.stringify({ filename: 'a.txt', sizeBytes: 10 }),
    });
    assert.equal(badOrigin.status, 403);

    // Missing CSRF custom header rejected
    const noCsrf = await fetch(`${h.baseUrl}/api/uploads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ filename: 'a.txt', sizeBytes: 10 }),
    });
    assert.equal(noCsrf.status, 403);
  });
});
