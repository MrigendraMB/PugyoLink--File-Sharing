import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuthCoordinator, type AuthSessionLike, type SupabaseAuthLike } from '../src/services/authCoordinator.ts';
import { validateFrontendSupabaseConfig } from '../src/services/supabaseConfigValidation.ts';

function createMockSupabaseAuth(initialSession: AuthSessionLike | null = null) {
  let currentSession = initialSession;
  let listener: ((event: string, session: AuthSessionLike | null) => void) | null = null;
  let getSessionCalls = 0;

  const auth: SupabaseAuthLike = {
    async getSession() {
      getSessionCalls += 1;
      return { data: { session: currentSession } };
    },
    onAuthStateChange(cb) {
      listener = cb;
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              listener = null;
            },
          },
        },
      };
    },
  };

  return {
    auth,
    getGetSessionCalls: () => getSessionCalls,
    emit(event: string, session: AuthSessionLike | null) {
      currentSession = session;
      listener?.(event, session);
    },
  };
}

function makeFakeJwt(payloadObj: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${header}.${payload}.sig`;
}

describe('Frontend AuthCoordinator & Supabase Env Validation (Issues 3 & 5)', () => {
  it('never calls getSession inside onAuthStateChange and claims guest ownership once across callback + SIGNED_IN', async () => {
    const mock = createMockSupabaseAuth({
      access_token: 'tok-user-1',
      user: { id: 'user-1', email: 'u1@example.com' },
    });

    let accessToken: string | null = null;
    let claimCount = 0;
    let refreshCount = 0;
    const navigated: string[] = [];

    const coordinator = new AuthCoordinator({
      auth: mock.auth,
      setAccessToken: (t) => {
        accessToken = t;
      },
      claimGuestOwnership: async () => {
        claimCount += 1;
        return { transferredFiles: 1, transferredShares: 0 };
      },
      onSessionRefresh: async () => {
        refreshCount += 1;
      },
      onCallbackNavigate: (p) => navigated.push(p),
      scheduleTask: (fn) => fn(),
    });

    const stop = coordinator.start();
    const callsBeforeEmit = mock.getGetSessionCalls();

    // Simulate Supabase emitting SIGNED_IN synchronously before/during bootstrap
    mock.emit('SIGNED_IN', { access_token: 'tok-user-1', user: { id: 'user-1' } });
    assert.equal(accessToken, 'tok-user-1');
    assert.equal(mock.getGetSessionCalls(), callsBeforeEmit, 'onAuthStateChange must NOT call getSession()');

    // Bootstrap on /auth/callback and also emit TOKEN_REFRESHED for same user
    await coordinator.bootstrap({ pathname: '/auth/callback', search: '?code=abc' });
    mock.emit('TOKEN_REFRESHED', { access_token: 'tok-user-1-refreshed', user: { id: 'user-1' } });

    // Wait for microtask/promise queue to settle
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(accessToken, 'tok-user-1-refreshed');
    assert.equal(claimCount, 1, 'Guest ownership transfer must execute strictly once for the same user');
    assert.deepEqual(navigated, ['/dashboard']);
    assert.ok(refreshCount >= 1);
    stop();
  });

  it('retries failed guest ownership transfer and handles interrupted/error OAuth callbacks', async () => {
    const mock = createMockSupabaseAuth({
      access_token: 'tok-user-2',
      user: { id: 'user-2' },
    });

    let shouldFailClaim = true;
    let claimAttempts = 0;
    const errors: string[] = [];
    const navigated: string[] = [];

    const coordinator = new AuthCoordinator({
      auth: mock.auth,
      setAccessToken: () => {},
      claimGuestOwnership: async () => {
        claimAttempts += 1;
        if (shouldFailClaim) {
          throw new Error('Network error during transfer');
        }
        return { transferredFiles: 2, transferredShares: 1 };
      },
      onSessionRefresh: async () => {},
      onCallbackNavigate: (p) => navigated.push(p),
      onAuthError: (msg) => errors.push(msg),
      scheduleTask: (fn) => fn(),
    });

    await coordinator.bootstrap({ pathname: '/auth/callback', search: '?code=xyz' });
    assert.equal(claimAttempts, 1);
    assert.match(errors[0] || '', /Network error/);

    // Subsequent retry succeeds because failed claim did NOT mark claimedUserId
    shouldFailClaim = false;
    await coordinator.retryGuestClaim('user-2');
    assert.equal(claimAttempts, 2);

    // Error callback query param routes cleanly back to / with error message
    await coordinator.bootstrap({ pathname: '/auth/callback', search: '?error=access_denied' });
    assert.ok(errors.includes('access_denied'));
    assert.ok(navigated.includes('/'));
  });

  it('resets auth state cleanly on sign-out and account switching', async () => {
    const mock = createMockSupabaseAuth(null);
    let accessToken: string | null = null;
    const claimedCalls: number[] = [];

    const coordinator = new AuthCoordinator({
      auth: mock.auth,
      setAccessToken: (t) => {
        accessToken = t;
      },
      claimGuestOwnership: async () => {
        claimedCalls.push(1);
        return { transferredFiles: 0, transferredShares: 0 };
      },
      onSessionRefresh: async () => {},
      scheduleTask: (fn) => fn(),
    });

    const stop = coordinator.start();
    mock.emit('SIGNED_IN', { access_token: 'tok-a', user: { id: 'user-a' } });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(accessToken, 'tok-a');
    assert.equal(claimedCalls.length, 1);

    mock.emit('SIGNED_OUT', null);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(accessToken, null);

    // Switching to User B runs fresh claim & sets User B token
    mock.emit('SIGNED_IN', { access_token: 'tok-b', user: { id: 'user-b' } });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(accessToken, 'tok-b');
    assert.equal(claimedCalls.length, 2);
    stop();
  });

  it('validates frontend Supabase configuration and rejects missing/partial/invalid/service_role values', () => {
    assert.match(validateFrontendSupabaseConfig('', '') || '', /not set/);
    assert.match(
      validateFrontendSupabaseConfig('', '', { requireConfigured: true }) || '',
      /APP_MODE=production/
    );
    assert.match(validateFrontendSupabaseConfig('https://proj.supabase.co', '') || '', /Incomplete/);
    assert.match(validateFrontendSupabaseConfig('not-a-url', 'anon-key') || '', /not a valid URL/);
    assert.match(validateFrontendSupabaseConfig('http://remote.example.com', 'anon-key') || '', /HTTPS/);
    assert.equal(validateFrontendSupabaseConfig('http://localhost:54321', 'sb_publishable_demo'), null);

    const serviceRoleJwt = makeFakeJwt({ role: 'service_role', iss: 'supabase' });
    assert.match(
      validateFrontendSupabaseConfig('https://proj.supabase.co', serviceRoleJwt) || '',
      /SUPABASE_SERVICE_ROLE_KEY/
    );

    const anonJwt = makeFakeJwt({ role: 'anon', iss: 'supabase' });
    assert.equal(validateFrontendSupabaseConfig('https://proj.supabase.co', anonJwt), null);
  });
});
