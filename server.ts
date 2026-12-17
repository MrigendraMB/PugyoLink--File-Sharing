import path from 'path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createBackendApp, verifyPreviewBearerJwt } from './backend/src/app.ts';
import { loadConfig } from './backend/src/config/env.ts';
import { createB2S3Client } from './backend/src/config/storage.ts';
import { createSupabaseClients } from './backend/src/config/supabase.ts';
import type { JwtVerifier } from './backend/src/middleware/auth.middleware.ts';
import { B2StorageService } from './backend/src/services/b2-storage.service.ts';
import { PreviewLocalAdapter } from './backend/src/services/preview-store.ts';
import { SupabaseStore } from './backend/src/services/supabase-store.ts';
import type { DatabaseAdapter, StorageAdapter } from './backend/src/types/index.ts';
import { logger } from './backend/src/utils/logger.ts';

async function startServer() {
  const config = loadConfig();

  let db: DatabaseAdapter;
  let storage: StorageAdapter;
  let previewAdapter: PreviewLocalAdapter | undefined;

  const supabaseClients = createSupabaseClients(config);
  const b2Client = createB2S3Client(config);

  if (config.appMode === 'production') {
    if (!supabaseClients || !b2Client) {
      throw new Error(
        '[PugyoLink] APP_MODE=production requires configured Supabase and Backblaze B2 clients.'
      );
    }
    db = new SupabaseStore(supabaseClients.admin);
    storage = new B2StorageService(b2Client, config.b2.bucketName, {
      signContentLength: config.b2.signContentLength,
    });
  } else {
    if (supabaseClients && b2Client) {
      db = new SupabaseStore(supabaseClients.admin);
      storage = new B2StorageService(b2Client, config.b2.bucketName, {
        signContentLength: config.b2.signContentLength,
      });
    } else {
      previewAdapter = new PreviewLocalAdapter(
        path.resolve(process.cwd(), '.pugyolink_data', 'preview'),
        config.sessionSigningSecret,
        config.apiUrl
      );
      db = supabaseClients ? new SupabaseStore(supabaseClients.admin) : previewAdapter;
      storage = b2Client
        ? new B2StorageService(b2Client, config.b2.bucketName, {
            signContentLength: config.b2.signContentLength,
          })
        : previewAdapter;
      if (!b2Client) {
        logger.warn(
          '[PugyoLink] Starting in APP_MODE=preview with isolated local preview storage/DB because Supabase or Backblaze B2 secrets are not configured.'
        );
      }
    }
  }

  const verifyJwt: JwtVerifier = async (jwt: string) => {
    if (supabaseClients) {
      const { data, error } = await supabaseClients.admin.auth.getUser(jwt);
      if (error || !data.user) return null;
      return {
        userId: data.user.id,
        email: data.user.email || '',
        displayName:
          (data.user.user_metadata?.full_name as string | undefined) ||
          (data.user.user_metadata?.name as string | undefined),
      };
    }
    if (config.appMode === 'preview') {
      return verifyPreviewBearerJwt(config.sessionSigningSecret, jwt);
    }
    return null;
  };

  const { app, cleanupService } = createBackendApp({
    config,
    db,
    storage,
    verifyJwt,
    previewStorage: previewAdapter,
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  let cleanupTimer: NodeJS.Timeout | null = null;
  if (config.enableInProcessCleanup) {
    cleanupTimer = setInterval(() => {
      cleanupService.runCleanupCycle(config.cleanupBatchSize).catch((err) => {
        logger.error('In-process cleanup cycle failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      });
    }, config.cleanupIntervalMs);
    cleanupTimer.unref();
    logger.info('In-process cleanup interval enabled', {
      intervalMs: config.cleanupIntervalMs,
      batchSize: config.cleanupBatchSize,
    });
  }

  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info(`PugyoLink server listening on http://localhost:${config.port}`, {
      appMode: config.appMode,
    });
  });

  const shutdown = () => {
    if (cleanupTimer) clearInterval(cleanupTimer);
    server.close(() => process.exit(0));
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
