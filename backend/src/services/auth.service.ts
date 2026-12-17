import type { AppConfig } from '../config/env.ts';
import { GUEST_TTL_SECONDS } from '../middleware/auth.middleware.ts';
import type { DatabaseAdapter, ExpirationWindow, OwnerIdentity, ProfileRecord } from '../types/index.ts';
import { generateOpaqueToken, sha256Hex } from '../utils/crypto.ts';
import { AppError } from '../utils/errors.ts';
import type { CleanupService } from './cleanup.service.ts';

export class AuthService {
  private readonly config: AppConfig;
  private readonly db: DatabaseAdapter;
  private readonly cleanupService?: CleanupService;

  constructor(config: AppConfig, db: DatabaseAdapter, cleanupService?: CleanupService) {
    this.config = config;
    this.db = db;
    this.cleanupService = cleanupService;
  }

  async ensureGuestSession(): Promise<{ guestId: string; rawToken: string; expiresAt: string }> {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + GUEST_TTL_SECONDS * 1000).toISOString();
    const created = await this.db.createGuestSession(tokenHash, expiresAt);
    return {
      guestId: created.id,
      rawToken,
      expiresAt: created.expiresAt,
    };
  }

  async revokeGuestSession(guestId: string): Promise<void> {
    await this.db.revokeGuestSession(guestId);
  }

  async getSessionSummary(auth: OwnerIdentity | null | undefined) {
    const googleOAuthEnabled = this.config.supabase.isConfigured && this.config.frontend.isConfigured;
    const quotas = {
      maxFileSizeBytes: this.config.quotas.maxFileSizeBytes,
      maxFilesPerShare: this.config.quotas.maxFilesPerShare,
      maxActiveStorageBytes:
        auth?.type === 'user'
          ? this.config.quotas.maxActiveStorageBytesUser
          : this.config.quotas.maxActiveStorageBytesGuest,
      maxConcurrentUploads: this.config.quotas.maxConcurrentUploads,
    };

    if (!auth) {
      return {
        appMode: this.config.appMode,
        googleOAuthEnabled,
        frontendSupabaseConfigured: this.config.frontend.isConfigured,
        authenticated: false,
        identityType: null,
        profile: null,
        guestId: null,
        quotas,
      };
    }

    if (auth.type === 'user' && auth.userId) {
      const profile = await this.db.getProfile(auth.userId);
      return {
        appMode: this.config.appMode,
        googleOAuthEnabled,
        frontendSupabaseConfigured: this.config.frontend.isConfigured,
        authenticated: true,
        identityType: 'user' as const,
        profile,
        guestId: null,
        quotas,
      };
    }

    return {
      appMode: this.config.appMode,
      googleOAuthEnabled,
      frontendSupabaseConfigured: this.config.frontend.isConfigured,
      authenticated: true,
      identityType: 'guest' as const,
      profile: null,
      guestId: auth.guestId,
      quotas,
    };
  }

  async updateProfile(
    userId: string,
    patch: {
      displayName?: string;
      email?: string;
      defaultExpiration?: ExpirationWindow;
      defaultDownloadLimit?: number | null;
    }
  ): Promise<ProfileRecord> {
    return this.db.updateProfile(userId, patch);
  }

  async claimGuestOwnership(
    userId: string,
    guestId: string | null | undefined
  ): Promise<{ transferredFiles: number; transferredShares: number }> {
    if (!guestId) {
      return { transferredFiles: 0, transferredShares: 0 };
    }
    return this.db.transferGuestOwnership(guestId, userId);
  }

  async deleteUserAccount(userId: string): Promise<void> {
    const profile = await this.db.getProfile(userId);
    if (!profile) {
      throw new AppError(404, 'PROFILE_NOT_FOUND', 'User account not found.');
    }
    await this.db.deleteUserAccount(userId);
    if (this.cleanupService) {
      try {
        await this.cleanupService.runCleanupCycle(this.config.cleanupBatchSize);
      } catch {
        // Outbox retains pending deletions if storage is temporarily unavailable
      }
    }
  }
}
