export interface AuthSessionLike {
  access_token: string;
  user?: {
    id: string;
    email?: string;
  };
}

export interface SupabaseAuthLike {
  getSession: () => Promise<{ data: { session: AuthSessionLike | null }; error?: unknown }>;
  onAuthStateChange: (
    callback: (event: string, session: AuthSessionLike | null) => void
  ) => { data: { subscription: { unsubscribe: () => void } } };
}

export interface AuthCoordinatorDeps {
  auth: SupabaseAuthLike | null;
  setAccessToken: (token: string | null) => void;
  claimGuestOwnership: () => Promise<{ transferredFiles: number; transferredShares: number }>;
  onSessionRefresh: () => Promise<void>;
  onCallbackNavigate?: (path: string) => void;
  onAuthError?: (message: string) => void;
  scheduleTask?: (fn: () => void) => void;
}

/**
 * Coordinates Supabase OAuth callback bootstrap, lightweight synchronous onAuthStateChange
 * subscriptions (never awaiting Supabase Auth methods inside the callback lock), and
 * single-flight, idempotent guest-to-user ownership transfer.
 */
export class AuthCoordinator {
  private readonly deps: AuthCoordinatorDeps;
  private readonly scheduleTask: (fn: () => void) => void;
  private claimedUserId: string | null = null;
  private activeClaimUserId: string | null = null;
  private activeClaimPromise: Promise<void> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(deps: AuthCoordinatorDeps) {
    this.deps = deps;
    this.scheduleTask =
      deps.scheduleTask ??
      ((fn) => {
        setTimeout(fn, 0);
      });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue
      .then(async () => {
        if (!this.disposed) {
          await task();
        }
      })
      .catch(() => {
        // Individual task errors are handled inside the task so queue stays alive for retries
      });
    return this.queue;
  }

  private async ensureClaimedForUser(userId: string | undefined): Promise<void> {
    const key = userId || '__authenticated__';
    if (this.claimedUserId === key) {
      return;
    }
    if (this.activeClaimPromise && this.activeClaimUserId === key) {
      await this.activeClaimPromise;
      return;
    }

    const claimPromise = (async () => {
      await this.deps.claimGuestOwnership();
      this.claimedUserId = key;
    })();

    this.activeClaimUserId = key;
    this.activeClaimPromise = claimPromise;

    try {
      await claimPromise;
    } catch (err) {
      // Do NOT mark claimedUserId on failure so subsequent retry / refresh can re-attempt transfer
      this.deps.onAuthError?.(
        err instanceof Error ? err.message : 'Unable to transfer guest uploads to your account.'
      );
    } finally {
      if (this.activeClaimPromise === claimPromise) {
        this.activeClaimPromise = null;
        this.activeClaimUserId = null;
      }
    }
  }

  async bootstrap(currentLocation: { pathname: string; search: string }): Promise<void> {
    const isCallback = currentLocation.pathname === '/auth/callback';
    const params = new URLSearchParams(currentLocation.search || '');
    const oauthError = params.get('error_description') || params.get('error');

    if (isCallback && oauthError) {
      this.deps.onAuthError?.(oauthError);
      this.deps.onCallbackNavigate?.('/');
      await this.enqueue(() => this.deps.onSessionRefresh());
      return;
    }

    if (this.deps.auth) {
      try {
        const { data } = await this.deps.auth.getSession();
        const session = data.session;
        if (session?.access_token) {
          this.deps.setAccessToken(session.access_token);
          await this.enqueue(async () => {
            await this.ensureClaimedForUser(session.user?.id);
            await this.deps.onSessionRefresh();
          });
          if (isCallback) {
            this.deps.onCallbackNavigate?.('/dashboard');
          }
          return;
        }
      } catch (err) {
        this.deps.onAuthError?.(err instanceof Error ? err.message : 'Authentication initialization failed.');
      }

      if (isCallback) {
        // Interrupted OAuth redirect or user cancelled before completing PKCE exchange
        this.deps.onCallbackNavigate?.('/');
      }
    }

    await this.enqueue(() => this.deps.onSessionRefresh());
  }

  start(): () => void {
    if (!this.deps.auth) {
      return () => {
        this.disposed = true;
      };
    }

    const { data: sub } = this.deps.auth.onAuthStateChange((event, session) => {
      // CRITICAL: Keep Supabase onAuthStateChange callback completely synchronous.
      // Never await Supabase auth calls inside this callback to prevent GoTrue lock deadlocks.
      if (this.disposed) return;

      if (session?.access_token) {
        this.deps.setAccessToken(session.access_token);
      } else if (event === 'SIGNED_OUT') {
        this.deps.setAccessToken(null);
        this.claimedUserId = null;
      }

      if (event === 'SIGNED_IN' && session) {
        const userId = session.user?.id;
        this.scheduleTask(() => {
          void this.enqueue(async () => {
            await this.ensureClaimedForUser(userId);
            await this.deps.onSessionRefresh();
          });
        });
      } else if (event === 'TOKEN_REFRESHED' && session) {
        // Token updated synchronously above; no need to re-claim if already claimed
        const userId = session.user?.id;
        if (this.claimedUserId !== (userId || '__authenticated__')) {
          this.scheduleTask(() => {
            void this.enqueue(async () => {
              await this.ensureClaimedForUser(userId);
              await this.deps.onSessionRefresh();
            });
          });
        }
      } else if (event === 'SIGNED_OUT') {
        this.scheduleTask(() => {
          void this.enqueue(() => this.deps.onSessionRefresh());
        });
      }
    });

    return () => {
      this.disposed = true;
      sub.subscription.unsubscribe();
    };
  }

  resetForSignOut() {
    this.deps.setAccessToken(null);
    this.claimedUserId = null;
  }

  async retryGuestClaim(userId?: string): Promise<void> {
    await this.enqueue(async () => {
      await this.ensureClaimedForUser(userId);
      await this.deps.onSessionRefresh();
    });
  }
}
