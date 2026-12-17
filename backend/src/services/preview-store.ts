import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  DatabaseAdapter,
  DeletionOutboxRecord,
  DownloadAuthorizationResult,
  ExpirationWindow,
  FileRecord,
  GuestSessionResolution,
  HeadObjectResult,
  OwnerIdentity,
  ProfileRecord,
  ShareLinkRecord,
  ShareWithFiles,
  StorageAdapter,
  StoragePartInfo,
} from '../types/index.ts';
import { signHmacEnvelope, verifyHmacEnvelope } from '../utils/crypto.ts';
import { buildAttachmentContentDisposition } from '../utils/filename.ts';

interface PreviewGuestRow {
  id: string;
  tokenHash: string;
  prevTokenHash: string | null;
  prevTokenGraceUntil: string | null;
  lastRotatedAt: string;
  revokedAt: string | null;
  expiresAt: string;
  createdAt: string;
  lastSeenAt: string;
}

interface PreviewAuthRow {
  id: string;
  shareId: string;
  fileId: string;
  idempotencyKey: string;
  encryptedPresignedUrl: string | null;
  authorizedAt: string;
  urlExpiresAt: string;
}

interface PreviewEventRow {
  id: string;
  shareId: string;
  fileId: string | null;
  status: string;
  createdAt: string;
}

interface PreviewDbState {
  profiles: ProfileRecord[];
  guestSessions: PreviewGuestRow[];
  files: FileRecord[];
  shareLinks: ShareLinkRecord[];
  shareLinkFiles: Array<{ shareId: string; fileId: string; position: number }>;
  downloadAuthorizations: PreviewAuthRow[];
  downloadEvents: PreviewEventRow[];
  deletionOutbox: DeletionOutboxRecord[];
}

/**
 * Isolated local store used ONLY when APP_MODE=preview and external Supabase/B2
 * credentials are not configured. Never used in APP_MODE=production.
 */
export class PreviewLocalAdapter implements DatabaseAdapter, StorageAdapter {
  private readonly baseDir: string;
  private readonly objectsDir: string;
  private readonly partsDir: string;
  private readonly dbFile: string;
  private readonly signingSecret: string;
  private readonly apiBaseUrl: string;
  private state: PreviewDbState;

  constructor(baseDir: string, signingSecret: string, apiBaseUrl: string) {
    this.baseDir = baseDir;
    this.objectsDir = path.join(baseDir, 'objects');
    this.partsDir = path.join(baseDir, 'parts');
    this.dbFile = path.join(baseDir, 'preview-db.json');
    this.signingSecret = signingSecret;
    this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, '');
    this.ensureDirs();
    this.state = this.loadState();
  }

  private ensureDirs() {
    fs.mkdirSync(this.objectsDir, { recursive: true });
    fs.mkdirSync(this.partsDir, { recursive: true });
  }

  private loadState(): PreviewDbState {
    if (!fs.existsSync(this.dbFile)) {
      const initial: PreviewDbState = {
        profiles: [
          {
            id: 'preview-user-alex',
            displayName: 'Alex Mercer',
            email: 'alex@studio.io',
            avatarUrl: null,
            defaultExpiration: '24h',
            defaultDownloadLimit: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        guestSessions: [],
        files: [],
        shareLinks: [],
        shareLinkFiles: [],
        downloadAuthorizations: [],
        downloadEvents: [],
        deletionOutbox: [],
      };
      fs.writeFileSync(this.dbFile, JSON.stringify(initial, null, 2));
      return initial;
    }
    try {
      return JSON.parse(fs.readFileSync(this.dbFile, 'utf8')) as PreviewDbState;
    } catch {
      return {
        profiles: [],
        guestSessions: [],
        files: [],
        shareLinks: [],
        shareLinkFiles: [],
        downloadAuthorizations: [],
        downloadEvents: [],
        deletionOutbox: [],
      };
    }
  }

  private saveState() {
    this.ensureDirs();
    fs.writeFileSync(this.dbFile, JSON.stringify(this.state, null, 2));
  }

  private resolveSafeObjectPath(storageKey: string): string {
    const safeKey = storageKey.replace(/[^a-zA-Z0-9/_-]/g, '_');
    const resolved = path.resolve(this.objectsDir, safeKey);
    if (!resolved.startsWith(this.objectsDir + path.sep)) {
      throw new Error('Invalid storage key path');
    }
    return resolved;
  }

  private resolveSafePartDir(uploadId: string): string {
    const safeId = uploadId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const resolved = path.resolve(this.partsDir, safeId);
    if (!resolved.startsWith(this.partsDir + path.sep)) {
      throw new Error('Invalid multipart upload id');
    }
    return resolved;
  }

  // ---- StorageAdapter (Local isolated simulation of B2 presigned HTTP endpoints) ----
  signStorageToken(payload: Record<string, unknown>, expiresInSec: number): string {
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const encoded = Buffer.from(JSON.stringify({ ...payload, exp }), 'utf8').toString('base64url');
    return signHmacEnvelope(encoded, this.signingSecret);
  }

  verifyStorageToken(token: string): Record<string, unknown> | null {
    const payload = verifyHmacEnvelope(token, this.signingSecret);
    if (!payload) return null;
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (!parsed.exp || Math.floor(Date.now() / 1000) > Number(parsed.exp)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async createMultipartUpload(storageKey: string): Promise<string> {
    const uploadId = `mpu_${crypto.randomUUID()}`;
    const partDir = this.resolveSafePartDir(uploadId);
    fs.mkdirSync(partDir, { recursive: true });
    fs.writeFileSync(path.join(partDir, '_meta.json'), JSON.stringify({ storageKey }));
    return uploadId;
  }

  async signPutObjectUrl(
    storageKey: string,
    mimeType: string,
    sizeBytes: number,
    expiresInSec = 900
  ): Promise<string> {
    const token = this.signStorageToken(
      { op: 'put', storageKey, mimeType, expectedSizeBytes: sizeBytes },
      expiresInSec
    );
    return `${this.apiBaseUrl}/api/preview-storage/object?token=${encodeURIComponent(token)}`;
  }

  async signUploadPartUrl(
    storageKey: string,
    uploadId: string,
    partNumber: number,
    expectedPartSizeBytes?: number,
    expiresInSec = 900
  ): Promise<string> {
    const token = this.signStorageToken(
      {
        op: 'part',
        storageKey,
        uploadId,
        partNumber,
        ...(expectedPartSizeBytes && expectedPartSizeBytes > 0
          ? { expectedSizeBytes: expectedPartSizeBytes }
          : {}),
      },
      expiresInSec
    );
    return `${this.apiBaseUrl}/api/preview-storage/part?token=${encodeURIComponent(token)}`;
  }

  writePreviewObject(storageKey: string, data: Buffer) {
    const fp = this.resolveSafeObjectPath(storageKey);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, data);
  }

  writePreviewPart(uploadId: string, partNumber: number, data: Buffer): string {
    const partDir = this.resolveSafePartDir(uploadId);
    fs.mkdirSync(partDir, { recursive: true });
    const partFile = path.join(partDir, `part_${String(partNumber).padStart(5, '0')}`);
    fs.writeFileSync(partFile, data);
    const etag = `"${crypto.createHash('md5').update(data).digest('hex')}"`;
    fs.writeFileSync(`${partFile}.etag`, etag);
    return etag;
  }

  readPreviewObject(storageKey: string): Buffer | null {
    const fp = this.resolveSafeObjectPath(storageKey);
    if (!fs.existsSync(fp)) return null;
    return fs.readFileSync(fp);
  }

  async listParts(_storageKey: string, uploadId: string): Promise<StoragePartInfo[]> {
    const partDir = this.resolveSafePartDir(uploadId);
    if (!fs.existsSync(partDir)) return [];
    const entries = fs.readdirSync(partDir).filter((f) => /^part_\d+$/.test(f)).sort();
    return entries.map((name) => {
      const partNumber = Number(name.replace('part_', ''));
      const full = path.join(partDir, name);
      const stat = fs.statSync(full);
      const etagFile = `${full}.etag`;
      const etag = fs.existsSync(etagFile)
        ? fs.readFileSync(etagFile, 'utf8')
        : `"${crypto.createHash('md5').update(fs.readFileSync(full)).digest('hex')}"`;
      return { partNumber, etag, sizeBytes: stat.size };
    });
  }

  async completeMultipartUpload(
    storageKey: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>
  ): Promise<void> {
    const partDir = this.resolveSafePartDir(uploadId);
    if (!fs.existsSync(partDir)) {
      throw new Error('NoSuchUpload');
    }
    const objPath = this.resolveSafeObjectPath(storageKey);
    fs.mkdirSync(path.dirname(objPath), { recursive: true });

    const buffers: Buffer[] = [];
    for (const part of [...parts].sort((a, b) => a.partNumber - b.partNumber)) {
      const pFile = path.join(partDir, `part_${String(part.partNumber).padStart(5, '0')}`);
      if (!fs.existsSync(pFile)) {
        throw new Error(`Missing part ${part.partNumber}`);
      }
      buffers.push(fs.readFileSync(pFile));
    }
    fs.writeFileSync(objPath, Buffer.concat(buffers));
    fs.rmSync(partDir, { recursive: true, force: true });
  }

  async abortMultipartUpload(_storageKey: string, uploadId: string): Promise<void> {
    const partDir = this.resolveSafePartDir(uploadId);
    if (fs.existsSync(partDir)) {
      fs.rmSync(partDir, { recursive: true, force: true });
    }
  }

  async headObject(storageKey: string): Promise<HeadObjectResult> {
    const fp = this.resolveSafeObjectPath(storageKey);
    if (!fs.existsSync(fp)) {
      return { exists: false, sizeBytes: 0, contentType: 'application/octet-stream', etag: null };
    }
    const buf = fs.readFileSync(fp);
    return {
      exists: true,
      sizeBytes: buf.length,
      contentType: 'application/octet-stream',
      etag: `"${crypto.createHash('md5').update(buf).digest('hex')}"`,
    };
  }

  async signGetObjectUrl(
    storageKey: string,
    filename: string,
    safeContentType: string,
    expiresInSec = 60
  ): Promise<string> {
    const token = this.signStorageToken(
      {
        op: 'get',
        storageKey,
        disposition: buildAttachmentContentDisposition(filename),
        safeContentType,
      },
      expiresInSec
    );
    return `${this.apiBaseUrl}/api/preview-storage/object?token=${encodeURIComponent(token)}`;
  }

  async deleteObject(storageKey: string): Promise<void> {
    const fp = this.resolveSafeObjectPath(storageKey);
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp);
    }
  }

  // ---- DatabaseAdapter ----
  async getProfile(userId: string): Promise<ProfileRecord | null> {
    return this.state.profiles.find((p) => p.id === userId) || null;
  }

  async upsertProfile(userId: string, email: string, displayName?: string): Promise<ProfileRecord> {
    const existing = await this.getProfile(userId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const created: ProfileRecord = {
      id: userId,
      displayName: displayName || email.split('@')[0] || 'Alex Mercer',
      email,
      avatarUrl: null,
      defaultExpiration: '24h',
      defaultDownloadLimit: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.profiles.push(created);
    this.saveState();
    return created;
  }

  async updateProfile(
    userId: string,
    patch: Partial<Pick<ProfileRecord, 'displayName' | 'email' | 'defaultExpiration' | 'defaultDownloadLimit'>>
  ): Promise<ProfileRecord> {
    const idx = this.state.profiles.findIndex((p) => p.id === userId);
    if (idx === -1) throw new Error('Profile not found');
    const updated = {
      ...this.state.profiles[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.state.profiles[idx] = updated;
    this.saveState();
    return updated;
  }

  async createGuestSession(tokenHash: string, expiresAtIso: string): Promise<{ id: string; expiresAt: string }> {
    const now = new Date().toISOString();
    const row: PreviewGuestRow = {
      id: crypto.randomUUID(),
      tokenHash,
      prevTokenHash: null,
      prevTokenGraceUntil: null,
      lastRotatedAt: now,
      revokedAt: null,
      expiresAt: expiresAtIso,
      createdAt: now,
      lastSeenAt: now,
    };
    this.state.guestSessions.push(row);
    this.saveState();
    return { id: row.id, expiresAt: row.expiresAt };
  }

  async resolveOrRotateGuestSession(
    presentedHash: string,
    newHash: string,
    graceSeconds: number,
    cooldownSeconds: number,
    ttlSeconds: number
  ): Promise<GuestSessionResolution> {
    const row = this.state.guestSessions.find(
      (g) => g.tokenHash === presentedHash || g.prevTokenHash === presentedHash
    );
    if (!row) return { outcome: 'not_found', guestId: null, rotated: false, expiresAt: null };
    if (row.revokedAt) return { outcome: 'revoked', guestId: null, rotated: false, expiresAt: null };
    if (new Date(row.expiresAt).getTime() <= Date.now()) {
      return { outcome: 'expired', guestId: null, rotated: false, expiresAt: null };
    }

    if (row.prevTokenHash === presentedHash && row.tokenHash !== presentedHash) {
      if (row.prevTokenGraceUntil && new Date(row.prevTokenGraceUntil).getTime() > Date.now()) {
        row.lastSeenAt = new Date().toISOString();
        this.saveState();
        return { outcome: 'grace_valid', guestId: row.id, rotated: false, expiresAt: row.expiresAt };
      }
      row.revokedAt = new Date().toISOString();
      this.saveState();
      return { outcome: 'compromised', guestId: null, rotated: false, expiresAt: null };
    }

    if (new Date(row.lastRotatedAt).getTime() + cooldownSeconds * 1000 <= Date.now()) {
      row.prevTokenHash = row.tokenHash;
      row.prevTokenGraceUntil = new Date(Date.now() + graceSeconds * 1000).toISOString();
      row.tokenHash = newHash;
      row.lastRotatedAt = new Date().toISOString();
      row.lastSeenAt = new Date().toISOString();
      const nextExp = new Date(Date.now() + ttlSeconds * 1000).toISOString();
      if (nextExp > row.expiresAt) row.expiresAt = nextExp;
      this.saveState();
      return { outcome: 'rotated', guestId: row.id, rotated: true, expiresAt: row.expiresAt };
    }

    row.lastSeenAt = new Date().toISOString();
    this.saveState();
    return { outcome: 'valid', guestId: row.id, rotated: false, expiresAt: row.expiresAt };
  }

  async revokeGuestSession(guestId: string): Promise<void> {
    const row = this.state.guestSessions.find((g) => g.id === guestId);
    if (row) {
      row.revokedAt = new Date().toISOString();
      this.saveState();
    }
  }

  async transferGuestOwnership(
    guestId: string,
    userId: string
  ): Promise<{ transferredFiles: number; transferredShares: number }> {
    const guest = this.state.guestSessions.find((g) => g.id === guestId);
    if (!guest || guest.revokedAt || new Date(guest.expiresAt).getTime() <= Date.now()) {
      return { transferredFiles: 0, transferredShares: 0 };
    }
    let transferredFiles = 0;
    for (const f of this.state.files) {
      if (f.ownerGuestId === guestId && f.uploadStatus !== 'deleted') {
        f.ownerUserId = userId;
        f.ownerGuestId = null;
        transferredFiles += 1;
      }
    }
    let transferredShares = 0;
    for (const s of this.state.shareLinks) {
      if (s.ownerGuestId === guestId) {
        s.ownerUserId = userId;
        s.ownerGuestId = null;
        transferredShares += 1;
      }
    }
    guest.revokedAt = new Date().toISOString();
    this.saveState();
    return { transferredFiles, transferredShares };
  }

  async deleteUserAccount(userId: string): Promise<void> {
    for (const f of this.state.files) {
      if (f.ownerUserId === userId && f.uploadStatus !== 'deleted') {
        await this.queueFileDeletion(f.id);
      }
    }
    this.state.files = this.state.files.filter((f) => f.ownerUserId !== userId);
    this.state.shareLinks = this.state.shareLinks.filter((s) => s.ownerUserId !== userId);
    this.state.profiles = this.state.profiles.filter((p) => p.id !== userId);
    this.saveState();
  }

  async reserveUploadQuota(params: {
    ownerUserId: string | null;
    ownerGuestId: string | null;
    originalFilename: string;
    storageKey: string;
    sizeBytes: number;
    mimeType: string;
    maxStorageBytes: number;
    maxConcurrentUploads: number;
    fileExpiresAt: string;
    reservationTtlSeconds: number;
  }): Promise<{ outcome: 'reserved' | 'concurrency_limit' | 'storage_quota_exceeded'; fileId: string | null }> {
    const owned = this.state.files.filter(
      (f) =>
        (params.ownerUserId ? f.ownerUserId === params.ownerUserId : f.ownerGuestId === params.ownerGuestId) &&
        ['pending', 'uploading', 'available'].includes(f.uploadStatus)
    );
    const activeUploads = owned.filter((f) => f.uploadStatus === 'pending' || f.uploadStatus === 'uploading').length;
    if (activeUploads >= params.maxConcurrentUploads) {
      return { outcome: 'concurrency_limit', fileId: null };
    }
    const usedBytes = owned.reduce((acc, f) => acc + f.sizeBytes, 0);
    if (usedBytes + params.sizeBytes > params.maxStorageBytes) {
      return { outcome: 'storage_quota_exceeded', fileId: null };
    }

    const fileId = crypto.randomUUID();
    this.state.files.unshift({
      id: fileId,
      ownerUserId: params.ownerUserId,
      ownerGuestId: params.ownerGuestId,
      originalFilename: params.originalFilename,
      storageKey: params.storageKey,
      sizeBytes: params.sizeBytes,
      mimeType: params.mimeType,
      uploadStatus: 'pending',
      b2UploadId: null,
      reservedExpiresAt: new Date(Date.now() + params.reservationTtlSeconds * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      expiresAt: params.fileExpiresAt,
      deletedAt: null,
    });
    this.saveState();
    return { outcome: 'reserved', fileId };
  }

  async getFileById(fileId: string): Promise<FileRecord | null> {
    return this.state.files.find((f) => f.id === fileId) || null;
  }

  async setFileUploading(fileId: string, b2UploadId: string | null): Promise<void> {
    const f = this.state.files.find((item) => item.id === fileId);
    if (f) {
      f.uploadStatus = 'uploading';
      f.b2UploadId = b2UploadId;
      this.saveState();
    }
  }

  async markFileAvailable(fileId: string, actualSizeBytes: number): Promise<boolean> {
    const f = this.state.files.find((item) => item.id === fileId);
    if (!f || (f.uploadStatus !== 'pending' && f.uploadStatus !== 'uploading')) {
      return false;
    }
    f.uploadStatus = 'available';
    f.sizeBytes = actualSizeBytes;
    f.b2UploadId = null;
    f.reservedExpiresAt = null;
    this.saveState();
    return true;
  }

  async markFileFailed(fileId: string): Promise<void> {
    const f = this.state.files.find((item) => item.id === fileId);
    if (f) {
      f.uploadStatus = 'failed';
      f.b2UploadId = null;
      f.reservedExpiresAt = null;
      this.saveState();
    }
  }

  async listOwnerFiles(owner: OwnerIdentity): Promise<FileRecord[]> {
    return this.state.files.filter((f) => {
      if (f.uploadStatus === 'deleted' || f.uploadStatus === 'deletion_pending') return false;
      return owner.type === 'user' ? f.ownerUserId === owner.userId : f.ownerGuestId === owner.guestId;
    });
  }

  async updateFileMetadata(
    fileId: string,
    patch: { originalFilename?: string; expiresAt?: string }
  ): Promise<FileRecord | null> {
    const f = this.state.files.find((item) => item.id === fileId);
    if (!f) return null;
    if (patch.originalFilename !== undefined) f.originalFilename = patch.originalFilename;
    if (patch.expiresAt !== undefined) f.expiresAt = patch.expiresAt;
    this.saveState();
    return f;
  }

  async queueFileDeletion(fileId: string, overrideB2UploadId?: string | null): Promise<boolean> {
    const f = this.state.files.find((item) => item.id === fileId);
    if (!f || f.uploadStatus === 'deleted') return false;

    const effectiveUploadId = f.b2UploadId || (overrideB2UploadId ? overrideB2UploadId : null);
    if (effectiveUploadId && !f.b2UploadId) {
      f.b2UploadId = effectiveUploadId;
    }

    const addOutbox = (targetType: 'object' | 'multipart', b2UploadId: string | null) => {
      const dup = this.state.deletionOutbox.find(
        (o) =>
          o.targetType === targetType &&
          o.storageKey === f.storageKey &&
          (o.b2UploadId || '') === (b2UploadId || '') &&
          (o.status === 'pending' || o.status === 'processing')
      );
      if (!dup) {
        this.state.deletionOutbox.push({
          id: crypto.randomUUID(),
          targetType,
          fileId: f.id,
          storageKey: f.storageKey,
          b2UploadId,
          status: 'pending',
          attempts: 0,
          maxAttempts: 10,
          nextRetryAt: new Date().toISOString(),
          lockedUntil: null,
          lastError: null,
          createdAt: new Date().toISOString(),
          processedAt: null,
        });
      }
    };

    if (effectiveUploadId) {
      addOutbox('multipart', effectiveUploadId);
    }
    addOutbox('object', null);

    f.uploadStatus = 'deletion_pending';
    f.reservedExpiresAt = null;
    f.deletedAt = f.deletedAt || new Date().toISOString();

    const linkedShareIds = new Set(
      this.state.shareLinkFiles.filter((l) => l.fileId === f.id).map((l) => l.shareId)
    );
    for (const s of this.state.shareLinks) {
      if (linkedShareIds.has(s.id) && !s.revokedAt) {
        s.revokedAt = new Date().toISOString();
      }
    }

    this.saveState();
    return true;
  }

  async createShareBundle(params: {
    ownerUserId: string | null;
    ownerGuestId: string | null;
    fileIds: string[];
    tokenHash: string;
    tokenPrefix: string;
    expirationWindow: ExpirationWindow;
    expiresAt: string;
    passwordHash: string | null;
    maxDownloads: number | null;
  }): Promise<string> {
    const uniqueIds = Array.from(new Set(params.fileIds));
    const files = uniqueIds.map((id) => this.state.files.find((f) => f.id === id)).filter(Boolean) as FileRecord[];
    if (files.length !== uniqueIds.length) {
      throw new Error('OWNERSHIP_OR_AVAILABILITY_ERROR');
    }
    for (const f of files) {
      const owned = params.ownerUserId
        ? f.ownerUserId === params.ownerUserId
        : f.ownerGuestId === params.ownerGuestId;
      if (!owned || f.uploadStatus !== 'available' || new Date(f.expiresAt).getTime() <= Date.now()) {
        throw new Error('OWNERSHIP_OR_AVAILABILITY_ERROR');
      }
    }

    const shareId = crypto.randomUUID();
    this.state.shareLinks.unshift({
      id: shareId,
      fileId: uniqueIds[0],
      ownerUserId: params.ownerUserId,
      ownerGuestId: params.ownerGuestId,
      tokenHash: params.tokenHash,
      tokenPrefix: params.tokenPrefix,
      expirationWindow: params.expirationWindow,
      expiresAt: params.expiresAt,
      passwordHash: params.passwordHash,
      maxDownloads: params.maxDownloads,
      downloadCount: 0,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });
    uniqueIds.forEach((fid, idx) => {
      this.state.shareLinkFiles.push({ shareId, fileId: fid, position: idx });
    });
    this.saveState();
    return shareId;
  }

  async listOwnerShares(owner: OwnerIdentity): Promise<ShareWithFiles[]> {
    return this.state.shareLinks
      .filter((s) => (owner.type === 'user' ? s.ownerUserId === owner.userId : s.ownerGuestId === owner.guestId))
      .map((share) => ({
        share,
        files: this.state.shareLinkFiles
          .filter((l) => l.shareId === share.id)
          .sort((a, b) => a.position - b.position)
          .map((l) => this.state.files.find((f) => f.id === l.fileId))
          .filter((f): f is FileRecord => Boolean(f)),
      }));
  }

  async getShareByTokenHash(tokenHash: string): Promise<ShareWithFiles | null> {
    const share = this.state.shareLinks.find((s) => s.tokenHash === tokenHash);
    if (!share) return null;
    const files = this.state.shareLinkFiles
      .filter((l) => l.shareId === share.id)
      .sort((a, b) => a.position - b.position)
      .map((l) => this.state.files.find((f) => f.id === l.fileId))
      .filter((f): f is FileRecord => Boolean(f));
    return { share, files };
  }

  async updateShareById(
    shareId: string,
    patch: {
      expirationWindow?: ExpirationWindow;
      expiresAt?: string;
      passwordHash?: string | null;
      maxDownloads?: number | null;
      revokedAt?: string | null;
      tokenHash?: string;
      tokenPrefix?: string;
    }
  ): Promise<ShareLinkRecord | null> {
    const s = this.state.shareLinks.find((item) => item.id === shareId);
    if (!s) return null;
    if (patch.expirationWindow !== undefined) s.expirationWindow = patch.expirationWindow;
    if (patch.expiresAt !== undefined) s.expiresAt = patch.expiresAt;
    if (patch.passwordHash !== undefined) s.passwordHash = patch.passwordHash;
    if (patch.maxDownloads !== undefined) s.maxDownloads = patch.maxDownloads;
    if (patch.revokedAt !== undefined) s.revokedAt = patch.revokedAt;
    if (patch.tokenHash !== undefined) s.tokenHash = patch.tokenHash;
    if (patch.tokenPrefix !== undefined) s.tokenPrefix = patch.tokenPrefix;
    this.saveState();
    return s;
  }

  async getShareStats(shareId: string): Promise<{
    downloadCount: number;
    maxDownloads: number | null;
    events: Array<{ id: string; status: string; fileId: string | null; createdAt: string }>;
  }> {
    const s = this.state.shareLinks.find((item) => item.id === shareId);
    if (!s) throw new Error('Share not found');
    const events = this.state.downloadEvents
      .filter((e) => e.shareId === shareId)
      .slice(-50)
      .reverse();
    return { downloadCount: s.downloadCount, maxDownloads: s.maxDownloads, events };
  }

  async authorizeShareDownload(params: {
    tokenHash: string;
    fileId: string;
    idempotencyKey: string;
    passwordVerified: boolean;
    urlTtlSeconds: number;
  }): Promise<DownloadAuthorizationResult> {
    const share = this.state.shareLinks.find((s) => s.tokenHash === params.tokenHash);
    if (!share) {
      return {
        outcome: 'not_found',
        shareId: null,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: null,
        maxDownloads: null,
      };
    }

    const logEvent = (status: string) => {
      this.state.downloadEvents.push({
        id: crypto.randomUUID(),
        shareId: share.id,
        fileId: params.fileId,
        status,
        createdAt: new Date().toISOString(),
      });
    };

    if (share.revokedAt) {
      logEvent('denied_revoked');
      this.saveState();
      return {
        outcome: 'revoked',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    if (new Date(share.expiresAt).getTime() <= Date.now()) {
      logEvent('denied_expired');
      this.saveState();
      return {
        outcome: 'expired',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    if (share.passwordHash && !params.passwordVerified) {
      logEvent('denied_password');
      this.saveState();
      return {
        outcome: 'password_required',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    const linked = this.state.shareLinkFiles.some(
      (l) => l.shareId === share.id && l.fileId === params.fileId
    );
    const file = linked ? this.state.files.find((f) => f.id === params.fileId) : undefined;
    if (!file || file.uploadStatus !== 'available' || new Date(file.expiresAt).getTime() <= Date.now()) {
      logEvent('denied_expired');
      this.saveState();
      return {
        outcome: 'file_unavailable',
        shareId: share.id,
        fileId: null,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    const existingAuth = this.state.downloadAuthorizations.find(
      (a) =>
        a.shareId === share.id &&
        a.fileId === file.id &&
        a.idempotencyKey === params.idempotencyKey
    );

    if (existingAuth) {
      if (new Date(existingAuth.urlExpiresAt).getTime() > Date.now()) {
        logEvent('idempotent_replay');
        this.saveState();
        return {
          outcome: 'reused',
          shareId: share.id,
          fileId: file.id,
          storageKey: file.storageKey,
          originalFilename: file.originalFilename,
          mimeType: file.mimeType,
          authorizationId: existingAuth.id,
          encryptedPresignedUrl: existingAuth.encryptedPresignedUrl,
          urlExpiresAt: existingAuth.urlExpiresAt,
          downloadCount: share.downloadCount,
          maxDownloads: share.maxDownloads,
        };
      }
      return {
        outcome: 'authorization_expired',
        shareId: share.id,
        fileId: file.id,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: existingAuth.id,
        encryptedPresignedUrl: null,
        urlExpiresAt: existingAuth.urlExpiresAt,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    if (share.maxDownloads !== null && share.downloadCount >= share.maxDownloads) {
      logEvent('denied_limit');
      this.saveState();
      return {
        outcome: 'limit_reached',
        shareId: share.id,
        fileId: file.id,
        storageKey: null,
        originalFilename: null,
        mimeType: null,
        authorizationId: null,
        encryptedPresignedUrl: null,
        urlExpiresAt: null,
        downloadCount: share.downloadCount,
        maxDownloads: share.maxDownloads,
      };
    }

    share.downloadCount += 1;
    const nowIso = new Date().toISOString();
    const urlExpiresAt = new Date(Date.now() + params.urlTtlSeconds * 1000).toISOString();
    const authId = crypto.randomUUID();
    this.state.downloadAuthorizations.push({
      id: authId,
      shareId: share.id,
      fileId: file.id,
      idempotencyKey: params.idempotencyKey,
      encryptedPresignedUrl: null,
      authorizedAt: nowIso,
      urlExpiresAt,
    });
    logEvent('authorized');
    this.saveState();

    return {
      outcome: 'authorized',
      shareId: share.id,
      fileId: file.id,
      storageKey: file.storageKey,
      originalFilename: file.originalFilename,
      mimeType: file.mimeType,
      authorizationId: authId,
      encryptedPresignedUrl: null,
      urlExpiresAt,
      downloadCount: share.downloadCount,
      maxDownloads: share.maxDownloads,
    };
  }

  async saveAuthorizationEncryptedUrl(authorizationId: string, encryptedUrl: string): Promise<void> {
    const auth = this.state.downloadAuthorizations.find((a) => a.id === authorizationId);
    if (auth) {
      auth.encryptedPresignedUrl = encryptedUrl;
      this.saveState();
    }
  }

  async reapExpiredResources(batchSize: number): Promise<number> {
    const now = Date.now();
    const candidates = this.state.files
      .filter(
        (f) =>
          ((f.uploadStatus === 'pending' || f.uploadStatus === 'uploading') &&
            f.reservedExpiresAt &&
            new Date(f.reservedExpiresAt).getTime() <= now) ||
          (f.uploadStatus === 'available' && new Date(f.expiresAt).getTime() <= now)
      )
      .slice(0, batchSize);

    let count = 0;
    for (const f of candidates) {
      if (await this.queueFileDeletion(f.id)) {
        count += 1;
      }
    }
    return count;
  }

  async claimDeletionOutboxBatch(batchSize: number, leaseSeconds: number): Promise<DeletionOutboxRecord[]> {
    const now = Date.now();
    const claimed = this.state.deletionOutbox
      .filter(
        (o) =>
          (o.status === 'pending' && new Date(o.nextRetryAt).getTime() <= now) ||
          (o.status === 'processing' && o.lockedUntil && new Date(o.lockedUntil).getTime() <= now)
      )
      .slice(0, batchSize);

    const leaseIso = new Date(now + leaseSeconds * 1000).toISOString();
    for (const item of claimed) {
      item.status = 'processing';
      item.lockedUntil = leaseIso;
    }
    this.saveState();
    return claimed.map((c) => ({ ...c }));
  }

  async markOutboxCompleted(
    outboxId: string,
    fileId: string | null,
    _targetType: 'object' | 'multipart'
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const item = this.state.deletionOutbox.find((o) => o.id === outboxId);
    if (item) {
      item.status = 'completed';
      item.processedAt = nowIso;
      item.lockedUntil = null;
      item.lastError = null;
    }
    if (fileId) {
      const hasRemaining = this.state.deletionOutbox.some(
        (o) =>
          o.fileId === fileId &&
          (o.status === 'pending' || o.status === 'processing' || o.status === 'dead_letter')
      );
      if (!hasRemaining) {
        const f = this.state.files.find((file) => file.id === fileId);
        if (f) {
          f.uploadStatus = 'deleted';
          f.b2UploadId = null;
          f.deletedAt = f.deletedAt || nowIso;
        }
      }
    }
    this.saveState();
  }

  async markOutboxRetryOrDeadLetter(
    outboxId: string,
    errorMessage: string,
    backoffSeconds: number
  ): Promise<void> {
    const item = this.state.deletionOutbox.find((o) => o.id === outboxId);
    if (!item) return;
    item.attempts += 1;
    item.status = item.attempts >= item.maxAttempts ? 'dead_letter' : 'pending';
    item.nextRetryAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();
    item.lockedUntil = null;
    item.lastError = errorMessage.slice(0, 500);
    this.saveState();
  }
}
