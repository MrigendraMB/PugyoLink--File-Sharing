import type { AppConfig } from '../config/env.ts';
import type { DatabaseAdapter, StorageAdapter } from '../types/index.ts';
import {
  decryptPresignedUrl,
  encryptPresignedUrl,
  sha256Hex,
  verifyShareUnlockToken,
} from '../utils/crypto.ts';
import { AppError } from '../utils/errors.ts';
import { resolveSafeDownloadContentType } from '../utils/filename.ts';

const PRESIGNED_GET_TTL_SECONDS = 60;

export class DownloadService {
  private readonly config: AppConfig;
  private readonly db: DatabaseAdapter;
  private readonly storage: StorageAdapter;

  constructor(config: AppConfig, db: DatabaseAdapter, storage: StorageAdapter) {
    this.config = config;
    this.db = db;
    this.storage = storage;
  }

  async authorizeDownload(params: {
    rawToken: string;
    fileId: string;
    idempotencyKey: string | undefined;
    unlockToken: string | undefined;
  }) {
    if (!params.idempotencyKey || params.idempotencyKey.trim().length < 8 || params.idempotencyKey.length > 128) {
      throw new AppError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'A valid Idempotency-Key header (8-128 chars) is required.'
      );
    }

    const tokenHash = sha256Hex(params.rawToken);
    const shareBundle = await this.db.getShareByTokenHash(tokenHash);
    if (!shareBundle) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }

    const passwordVerified =
      !shareBundle.share.passwordHash ||
      verifyShareUnlockToken(
        params.unlockToken,
        shareBundle.share.id,
        tokenHash,
        this.config.sessionSigningSecret
      );

    const authResult = await this.db.authorizeShareDownload({
      tokenHash,
      fileId: params.fileId,
      idempotencyKey: params.idempotencyKey.trim(),
      passwordVerified,
      urlTtlSeconds: PRESIGNED_GET_TTL_SECONDS,
    });

    switch (authResult.outcome) {
      case 'not_found':
        throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
      case 'revoked':
        throw new AppError(410, 'SHARE_REVOKED', 'This share link has been revoked.');
      case 'expired':
        throw new AppError(410, 'SHARE_EXPIRED', 'This share link has expired.');
      case 'password_required':
        throw new AppError(403, 'PASSWORD_REQUIRED', 'Password verification is required for this share.');
      case 'file_unavailable':
        throw new AppError(404, 'FILE_UNAVAILABLE', 'Requested file is no longer available.');
      case 'limit_reached':
        throw new AppError(410, 'DOWNLOAD_LIMIT_REACHED', 'Maximum download limit for this share has been reached.');
      case 'authorization_expired':
        throw new AppError(
          409,
          'AUTHORIZATION_EXPIRED',
          'The previous download authorization URL has expired. Generate a new Idempotency-Key to try again.'
        );
      case 'reused': {
        if (!authResult.encryptedPresignedUrl) {
          throw new AppError(
            409,
            'AUTHORIZATION_INCOMPLETE',
            'Previous authorization did not finish generating a URL. Retry with a new Idempotency-Key.'
          );
        }
        const plaintextUrl = decryptPresignedUrl(
          authResult.encryptedPresignedUrl,
          this.config.sessionSigningSecret
        );
        if (!plaintextUrl) {
          throw new AppError(500, 'INTERNAL_ERROR', 'Cached authorization URL could not be decrypted.');
        }
        return {
          downloadUrl: plaintextUrl,
          expiresAt: authResult.urlExpiresAt,
          downloadCount: authResult.downloadCount,
          maxDownloads: authResult.maxDownloads,
          reused: true,
          authorizationSemantics: 'server_authorization' as const,
        };
      }
      case 'authorized': {
        const remainingTtl = authResult.urlExpiresAt
          ? Math.max(5, Math.min(PRESIGNED_GET_TTL_SECONDS, Math.ceil((new Date(authResult.urlExpiresAt).getTime() - Date.now()) / 1000)))
          : PRESIGNED_GET_TTL_SECONDS;

        const safeContentType = resolveSafeDownloadContentType(
          authResult.originalFilename || 'file',
          authResult.mimeType || 'application/octet-stream'
        );

        const signedUrl = await this.storage.signGetObjectUrl(
          authResult.storageKey!,
          authResult.originalFilename || 'file',
          safeContentType,
          remainingTtl
        );

        if (authResult.authorizationId) {
          const encrypted = encryptPresignedUrl(signedUrl, this.config.sessionSigningSecret);
          await this.db.saveAuthorizationEncryptedUrl(authResult.authorizationId, encrypted);
        }

        return {
          downloadUrl: signedUrl,
          expiresAt: authResult.urlExpiresAt,
          downloadCount: authResult.downloadCount,
          maxDownloads: authResult.maxDownloads,
          reused: false,
          authorizationSemantics: 'server_authorization' as const,
        };
      }
    }
  }
}
