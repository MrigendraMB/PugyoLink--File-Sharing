import path from 'path';
import type { AppConfig } from '../config/env.ts';
import type { InMemoryRateLimiter } from '../middleware/rate-limit.middleware.ts';
import type {
  DatabaseAdapter,
  ExpirationWindow,
  FileRecord,
  OwnerIdentity,
  ShareLinkRecord,
  ShareStatus,
  ShareWithFiles,
} from '../types/index.ts';
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  signShareUnlockToken,
  verifyPassword,
} from '../utils/crypto.ts';
import { AppError } from '../utils/errors.ts';
import { computeExpirationDate } from './upload.service.ts';

function computeShareStatus(share: ShareLinkRecord, files: FileRecord[]): ShareStatus {
  if (share.revokedAt) return 'Revoked';
  const now = Date.now();
  const expMs = new Date(share.expiresAt).getTime();
  const anyFileUnavailable =
    files.length === 0 ||
    files.some((f) => f.uploadStatus !== 'available' || new Date(f.expiresAt).getTime() <= now);

  if (expMs <= now || anyFileUnavailable) return 'Expired';
  if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) return 'Expired';
  if (expMs - now <= 6 * 3600 * 1000) return 'Expiring';
  if (share.passwordHash) return 'Protected';
  return 'Active';
}

function toSafeFileDto(f: FileRecord) {
  const ext = path.extname(f.originalFilename).replace(/^\./, '').toUpperCase() || 'FILE';
  return {
    id: f.id,
    name: f.originalFilename,
    sizeBytes: f.sizeBytes,
    mimeType: f.mimeType,
    extension: ext,
    expiresAt: f.expiresAt,
  };
}

export function toOwnerShareDto(entry: ShareWithFiles, rawToken?: string) {
  const { share, files } = entry;
  const activeFiles = files.filter((f) => f.uploadStatus !== 'deleted' && f.uploadStatus !== 'deletion_pending');
  return {
    id: share.id,
    tokenPrefix: share.tokenPrefix,
    ...(rawToken ? { shareToken: rawToken } : {}),
    files: activeFiles.map(toSafeFileDto),
    totalSizeBytes: activeFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
    createdAt: share.createdAt,
    expiresAt: share.expiresAt,
    expirationWindow: share.expirationWindow,
    downloads: share.downloadCount,
    downloadLimit: share.maxDownloads,
    hasPassword: Boolean(share.passwordHash),
    revoked: Boolean(share.revokedAt),
    status: computeShareStatus(share, activeFiles),
  };
}

function assertShareOwnership(share: ShareLinkRecord, owner: OwnerIdentity) {
  const matches =
    owner.type === 'user'
      ? Boolean(owner.userId && share.ownerUserId === owner.userId)
      : Boolean(owner.guestId && share.ownerGuestId === owner.guestId);
  if (!matches) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to modify this share link.');
  }
}

export class ShareService {
  private readonly config: AppConfig;
  private readonly db: DatabaseAdapter;
  private readonly rateLimiter: InMemoryRateLimiter;

  constructor(config: AppConfig, db: DatabaseAdapter, rateLimiter: InMemoryRateLimiter) {
    this.config = config;
    this.db = db;
    this.rateLimiter = rateLimiter;
  }

  async createShare(
    owner: OwnerIdentity,
    input: {
      fileIds: string[];
      expirationWindow: ExpirationWindow;
      password?: string;
      maxDownloads?: number | null;
    }
  ) {
    const uniqueFileIds = Array.from(new Set(input.fileIds));
    if (uniqueFileIds.length === 0 || uniqueFileIds.length > this.config.quotas.maxFilesPerShare) {
      throw new AppError(
        400,
        'INVALID_FILE_COUNT',
        `A share link must contain between 1 and ${this.config.quotas.maxFilesPerShare} files.`
      );
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = sha256Hex(rawToken);
    const tokenPrefix = rawToken.slice(0, 8);
    const expiresAt = computeExpirationDate(input.expirationWindow);
    const passwordHash = input.password ? hashPassword(input.password) : null;

    let shareId: string;
    try {
      shareId = await this.db.createShareBundle({
        ownerUserId: owner.type === 'user' ? owner.userId : null,
        ownerGuestId: owner.type === 'guest' ? owner.guestId : null,
        fileIds: uniqueFileIds,
        tokenHash,
        tokenPrefix,
        expirationWindow: input.expirationWindow,
        expiresAt,
        passwordHash,
        maxDownloads: input.maxDownloads ?? null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('OWNERSHIP_OR_AVAILABILITY_ERROR')) {
        throw new AppError(
          403,
          'FORBIDDEN_OR_UNAVAILABLE',
          'One or more selected files are unavailable, expired, or not owned by your session.'
        );
      }
      throw err;
    }

    const created = await this.db.getShareByTokenHash(tokenHash);
    if (!created || created.share.id !== shareId) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Created share link could not be loaded.');
    }

    return {
      share: toOwnerShareDto(created, rawToken),
      shareToken: rawToken,
      shareUrl: `${this.config.appUrl.replace(/\/+$/, '')}/s/${rawToken}`,
    };
  }

  async listOwnerShares(owner: OwnerIdentity) {
    const entries = await this.db.listOwnerShares(owner);
    return entries.map((entry) => toOwnerShareDto(entry));
  }

  async getPublicShare(rawToken: string) {
    const tokenHash = sha256Hex(rawToken);
    const found = await this.db.getShareByTokenHash(tokenHash);
    if (!found) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }

    const { share, files } = found;
    const availableFiles = files.filter((f) => f.uploadStatus === 'available');
    const status = computeShareStatus(share, availableFiles);
    const isUnavailable = status === 'Expired' || status === 'Revoked';

    return {
      id: share.id,
      tokenPrefix: share.tokenPrefix,
      status,
      revoked: Boolean(share.revokedAt),
      hasPassword: Boolean(share.passwordHash),
      expiresAt: share.expiresAt,
      expirationWindow: share.expirationWindow,
      downloads: share.downloadCount,
      downloadLimit: share.maxDownloads,
      totalSizeBytes: isUnavailable ? 0 : availableFiles.reduce((acc, f) => acc + f.sizeBytes, 0),
      // Never expose file listings on revoked/expired shares
      files: isUnavailable ? [] : availableFiles.map(toSafeFileDto),
    };
  }

  async verifySharePassword(rawToken: string, password: string, clientIp: string) {
    const tokenHash = sha256Hex(rawToken);
    const found = await this.db.getShareByTokenHash(tokenHash);
    if (!found) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }

    const { share, files } = found;
    if (share.revokedAt) {
      throw new AppError(410, 'SHARE_REVOKED', 'This share link has been revoked.');
    }
    const status = computeShareStatus(share, files);
    if (status === 'Expired') {
      throw new AppError(410, 'SHARE_EXPIRED', 'This share link has expired or reached its download limit.');
    }
    if (!share.passwordHash) {
      return {
        unlockToken: signShareUnlockToken(share.id, tokenHash, this.config.sessionSigningSecret, 300),
      };
    }

    const rateKey = `${tokenHash.slice(0, 16)}:${clientIp}`;
    const valid = verifyPassword(password, share.passwordHash);
    if (!valid) {
      this.rateLimiter.recordFailure('share-pw', rateKey);
      throw new AppError(401, 'INVALID_PASSWORD', 'Incorrect password.');
    }

    this.rateLimiter.clearFailure('share-pw', rateKey);
    return {
      unlockToken: signShareUnlockToken(share.id, tokenHash, this.config.sessionSigningSecret, 300),
    };
  }

  async updateShare(
    owner: OwnerIdentity,
    shareId: string,
    patch: {
      expirationWindow?: ExpirationWindow;
      password?: string | null;
      maxDownloads?: number | null;
      regenerateToken?: boolean;
    }
  ) {
    const all = await this.db.listOwnerShares(owner);
    const found = all.find((item) => item.share.id === shareId);
    if (!found) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }
    assertShareOwnership(found.share, owner);

    const dbPatch: {
      expirationWindow?: ExpirationWindow;
      expiresAt?: string;
      passwordHash?: string | null;
      maxDownloads?: number | null;
      tokenHash?: string;
      tokenPrefix?: string;
    } = {};

    if (patch.expirationWindow !== undefined) {
      dbPatch.expirationWindow = patch.expirationWindow;
      dbPatch.expiresAt = computeExpirationDate(patch.expirationWindow);
    }
    if (patch.password !== undefined) {
      dbPatch.passwordHash = patch.password === null ? null : hashPassword(patch.password);
    }
    if (patch.maxDownloads !== undefined) {
      dbPatch.maxDownloads = patch.maxDownloads;
    }

    let regeneratedRawToken: string | undefined;
    if (patch.regenerateToken) {
      regeneratedRawToken = generateOpaqueToken(32);
      dbPatch.tokenHash = sha256Hex(regeneratedRawToken);
      dbPatch.tokenPrefix = regeneratedRawToken.slice(0, 8);
    }

    const updatedShare = await this.db.updateShareById(shareId, dbPatch);
    if (!updatedShare) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }

    return {
      share: toOwnerShareDto({ share: updatedShare, files: found.files }, regeneratedRawToken),
      ...(regeneratedRawToken
        ? {
            shareToken: regeneratedRawToken,
            shareUrl: `${this.config.appUrl.replace(/\/+$/, '')}/s/${regeneratedRawToken}`,
          }
        : {}),
    };
  }

  async revokeShare(owner: OwnerIdentity, shareId: string, restore = false) {
    const all = await this.db.listOwnerShares(owner);
    const found = all.find((item) => item.share.id === shareId);
    if (!found) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }
    assertShareOwnership(found.share, owner);

    const updated = await this.db.updateShareById(shareId, {
      revokedAt: restore ? null : new Date().toISOString(),
    });
    if (!updated) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }

    return toOwnerShareDto({ share: updated, files: found.files });
  }

  async getShareStats(owner: OwnerIdentity, shareId: string) {
    const all = await this.db.listOwnerShares(owner);
    const found = all.find((item) => item.share.id === shareId);
    if (!found) {
      throw new AppError(404, 'SHARE_NOT_FOUND', 'Share link not found.');
    }
    assertShareOwnership(found.share, owner);
    return this.db.getShareStats(shareId);
  }
}
