export interface DownloadErrorLike {
  status?: number;
  code?: string;
}

export type DownloadAttemptOutcome<T> =
  | { status: 'ignored' }
  | { status: 'authorized'; result: T };

function isTransientDownloadError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return true;
  }
  const maybe = err as DownloadErrorLike;
  if (typeof maybe.status !== 'number') {
    return true;
  }
  return maybe.status >= 500 || maybe.code === 'AUTHORIZATION_INCOMPLETE';
}

function isKeyConsumableTerminalError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const maybe = err as DownloadErrorLike;
  if (typeof maybe.status !== 'number') {
    return false;
  }
  // 409 AUTHORIZATION_EXPIRED means this idempotency key is expired on the server;
  // 403/404/410 terminal errors should not reuse the failed key on a later attempt.
  return (
    maybe.code === 'AUTHORIZATION_EXPIRED' ||
    maybe.status === 400 ||
    maybe.status === 403 ||
    maybe.status === 404 ||
    maybe.status === 410
  );
}

export class DownloadCoordinator {
  private readonly inFlightFiles = new Set<string>();
  private readonly retryKeys = new Map<string, string>();
  private readonly generateKey: () => string;

  constructor(generateKey: () => string = () => crypto.randomUUID()) {
    this.generateKey = generateKey;
  }

  isInFlight(fileId: string): boolean {
    return this.inFlightFiles.has(fileId);
  }

  getPendingKey(fileId: string): string | undefined {
    return this.retryKeys.get(fileId);
  }

  reset(): void {
    this.inFlightFiles.clear();
    this.retryKeys.clear();
  }

  async authorize<T>(
    fileId: string,
    authorizeFn: (idempotencyKey: string) => Promise<T>
  ): Promise<DownloadAttemptOutcome<T>> {
    if (this.inFlightFiles.has(fileId)) {
      return { status: 'ignored' };
    }

    this.inFlightFiles.add(fileId);
    const idempotencyKey = this.retryKeys.get(fileId) ?? this.generateKey();
    this.retryKeys.set(fileId, idempotencyKey);

    try {
      let result: T;
      try {
        result = await authorizeFn(idempotencyKey);
      } catch (err) {
        if (isTransientDownloadError(err)) {
          result = await authorizeFn(idempotencyKey);
        } else {
          throw err;
        }
      }

      // Completed attempt: clear key so a genuinely new download gets a fresh key.
      this.retryKeys.delete(fileId);
      return { status: 'authorized', result };
    } catch (err) {
      if (isKeyConsumableTerminalError(err)) {
        this.retryKeys.delete(fileId);
      }
      throw err;
    } finally {
      this.inFlightFiles.delete(fileId);
    }
  }
}
