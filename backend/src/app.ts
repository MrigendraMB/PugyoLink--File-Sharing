import crypto from 'crypto';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import type { AppConfig } from './config/env.ts';
import { authMiddleware, type JwtVerifier } from './middleware/auth.middleware.ts';
import { csrfAndOriginMiddleware } from './middleware/csrf.middleware.ts';
import { errorMiddleware } from './middleware/error.middleware.ts';
import { createRateLimiter, type RateLimiter } from './middleware/rate-limit.middleware.ts';
import { securityHeadersMiddleware } from './middleware/security.middleware.ts';
import { createAuthRoutes } from './routes/auth.routes.ts';
import { createDownloadRoutes } from './routes/download.routes.ts';
import { createFileRoutes } from './routes/file.routes.ts';
import { createInternalRoutes } from './routes/internal.routes.ts';
import { createShareRoutes } from './routes/share.routes.ts';
import { createUploadRoutes } from './routes/upload.routes.ts';
import { AuthService } from './services/auth.service.ts';
import { CleanupService } from './services/cleanup.service.ts';
import { DownloadService } from './services/download.service.ts';
import { FileService } from './services/file.service.ts';
import type { PreviewLocalAdapter } from './services/preview-store.ts';
import { ShareService } from './services/share.service.ts';
import { UploadService } from './services/upload.service.ts';
import type { DatabaseAdapter, StorageAdapter } from './types/index.ts';
import { signHmacEnvelope, verifyHmacEnvelope } from './utils/crypto.ts';

export interface BackendDependencies {
  config: AppConfig;
  db: DatabaseAdapter;
  storage: StorageAdapter;
  verifyJwt: JwtVerifier;
  rateLimiter?: RateLimiter;
  previewStorage?: PreviewLocalAdapter;
}

export function signPreviewBearerJwt(
  secret: string,
  user: { userId: string; email: string; displayName: string }
): string {
  const payload = Buffer.from(
    JSON.stringify({
      ...user,
      exp: Math.floor(Date.now() / 1000) + 7 * 24 * 3600,
    }),
    'utf8'
  ).toString('base64url');
  return `pv.${signHmacEnvelope(payload, secret)}`;
}

export function verifyPreviewBearerJwt(
  secret: string,
  token: string
): { userId: string; email: string; displayName?: string } | null {
  if (!token.startsWith('pv.')) return null;
  const payload = verifyHmacEnvelope(token.slice(3), secret);
  if (!payload) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      userId?: string;
      email?: string;
      displayName?: string;
      exp?: number;
    };
    if (!parsed.userId || !parsed.email || !parsed.exp) return null;
    if (Math.floor(Date.now() / 1000) > parsed.exp) return null;
    return {
      userId: parsed.userId,
      email: parsed.email,
      displayName: parsed.displayName,
    };
  } catch {
    return null;
  }
}

export function createBackendApp(deps: BackendDependencies): {
  app: Express;
  cleanupService: CleanupService;
  rateLimiter: RateLimiter;
} {
  const { config, db, storage, verifyJwt, previewStorage } = deps;
  const rateLimiter = deps.rateLimiter || createRateLimiter(config);

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(cookieParser());
  app.use(securityHeadersMiddleware(config));
  app.use(csrfAndOriginMiddleware(config));

  // Isolated preview storage simulator (ONLY mounted when APP_MODE=preview and B2 is unconfigured)
  if (config.appMode === 'preview' && previewStorage) {
    const rawBody = express.raw({ type: () => true, limit: '256mb' });

    app.put('/api/preview-storage/object', rawBody, (req, res) => {
      const token = String(req.query.token || '');
      const verified = previewStorage.verifyStorageToken(token);
      if (!verified || verified.op !== 'put' || typeof verified.storageKey !== 'string') {
        res.status(403).json({ error: { code: 'INVALID_STORAGE_TOKEN', message: 'Invalid or expired upload URL.' } });
        return;
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (typeof verified.expectedSizeBytes === 'number' && buf.length !== verified.expectedSizeBytes) {
        res.status(400).json({
          error: {
            code: 'SIZE_MISMATCH',
            message: `Uploaded object size (${buf.length}) does not match signed size (${verified.expectedSizeBytes}).`,
          },
        });
        return;
      }
      previewStorage.writePreviewObject(verified.storageKey, buf);
      const etag = `"${crypto.createHash('md5').update(buf).digest('hex')}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Access-Control-Expose-Headers', 'ETag');
      res.status(200).end();
    });

    app.put('/api/preview-storage/part', rawBody, (req, res) => {
      const token = String(req.query.token || '');
      const verified = previewStorage.verifyStorageToken(token);
      if (
        !verified ||
        verified.op !== 'part' ||
        typeof verified.uploadId !== 'string' ||
        typeof verified.partNumber !== 'number'
      ) {
        res.status(403).json({ error: { code: 'INVALID_STORAGE_TOKEN', message: 'Invalid or expired part URL.' } });
        return;
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (typeof verified.expectedSizeBytes === 'number' && buf.length !== verified.expectedSizeBytes) {
        res.status(400).json({
          error: {
            code: 'SIZE_MISMATCH',
            message: `Uploaded part size (${buf.length}) does not match signed part size (${verified.expectedSizeBytes}).`,
          },
        });
        return;
      }
      const etag = previewStorage.writePreviewPart(verified.uploadId, verified.partNumber, buf);
      res.setHeader('ETag', etag);
      res.setHeader('Access-Control-Expose-Headers', 'ETag');
      res.status(200).end();
    });

    app.get('/api/preview-storage/object', (req, res) => {
      const token = String(req.query.token || '');
      const verified = previewStorage.verifyStorageToken(token);
      if (!verified || verified.op !== 'get' || typeof verified.storageKey !== 'string') {
        res.status(403).json({ error: { code: 'INVALID_STORAGE_TOKEN', message: 'Download URL expired or invalid.' } });
        return;
      }
      const buf = previewStorage.readPreviewObject(verified.storageKey);
      if (!buf) {
        res.status(404).json({ error: { code: 'OBJECT_NOT_FOUND', message: 'File missing from preview storage.' } });
        return;
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader(
        'Content-Disposition',
        typeof verified.disposition === 'string' ? verified.disposition : 'attachment'
      );
      res.setHeader(
        'Content-Type',
        typeof verified.safeContentType === 'string' ? verified.safeContentType : 'application/octet-stream'
      );
      res.status(200).send(buf);
    });
  }

  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      appMode: config.appMode,
      supabaseConfigured: config.supabase.isConfigured,
      frontendSupabaseConfigured: config.frontend.isConfigured,
      b2Configured: config.b2.isConfigured,
      b2SignContentLength: config.b2.signContentLength,
      rateLimiterBackend: rateLimiter.backend,
    });
  });

  // Preview-only account sign-in helper when Supabase OAuth is not configured
  if (config.appMode === 'preview' && !config.supabase.isConfigured) {
    app.post(
      '/api/auth/preview-signin',
      rateLimiter.middleware({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'auth-preview-signin' }),
      async (req, res, next) => {
      try {
        const email =
          typeof req.body?.email === 'string' && req.body.email.includes('@')
            ? req.body.email.trim()
            : 'alex@studio.io';
        const displayName =
          typeof req.body?.displayName === 'string' && req.body.displayName.trim()
            ? req.body.displayName.trim()
            : email === 'alex@studio.io'
              ? 'Alex Mercer'
              : email.split('@')[0];
        const userId = `preview-user-${crypto.createHash('sha256').update(email.toLowerCase()).digest('hex').slice(0, 12)}`;
        const profile = await db.upsertProfile(userId, email, displayName);
        const token = signPreviewBearerJwt(config.sessionSigningSecret, {
          userId: profile.id,
          email: profile.email,
          displayName: profile.displayName,
        });
        res.json({ token, profile });
      } catch (err) {
        next(err);
      }
    });
  }

  const cleanupService = new CleanupService(config, db, storage);
  const authService = new AuthService(config, db, cleanupService);
  const uploadService = new UploadService(config, db, storage, cleanupService);
  const fileService = new FileService(db, cleanupService);
  const shareService = new ShareService(config, db, rateLimiter);
  const downloadService = new DownloadService(config, db, storage);

  // Resolve user JWT & guest cookie on all /api routes
  app.use('/api', authMiddleware(config, db, verifyJwt));

  app.use('/api/auth', createAuthRoutes(config, authService, rateLimiter));
  app.use('/api/uploads', createUploadRoutes(uploadService, rateLimiter));
  app.use('/api/files', createFileRoutes(fileService, rateLimiter));
  app.use('/api/shares', createShareRoutes(shareService, rateLimiter));
  app.use('/api/downloads', createDownloadRoutes(downloadService, rateLimiter));
  app.use('/api/internal', createInternalRoutes(config, cleanupService, rateLimiter));

  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'API endpoint not found.',
      },
    });
  });

  app.use('/api', errorMiddleware);

  return { app, cleanupService, rateLimiter };
}
