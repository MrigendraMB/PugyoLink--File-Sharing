import crypto from 'crypto';
import dotenv from 'dotenv';
import type { AppMode } from '../types/index.ts';

dotenv.config();

export interface AppConfig {
  appMode: AppMode;
  port: number;
  appUrl: string;
  apiUrl: string;
  sessionSigningSecret: string;
  csrfSecret: string;
  cronSecret: string;
  guestCookieCrossSite: boolean;
  isProduction: boolean;
  enableInProcessCleanup: boolean;
  cleanupIntervalMs: number;
  cleanupBatchSize: number;
  quotas: {
    maxFileSizeBytes: number;
    maxFilesPerShare: number;
    maxActiveStorageBytesGuest: number;
    maxActiveStorageBytesUser: number;
    maxConcurrentUploads: number;
  };
  supabase: {
    url: string;
    anonKey: string;
    serviceRoleKey: string;
    isConfigured: boolean;
  };
  b2: {
    endpoint: string;
    region: string;
    bucketName: string;
    accessKeyId: string;
    secretAccessKey: string;
    signContentLength: boolean;
    isConfigured: boolean;
  };
  rateLimit: {
    redisRestUrl: string;
    redisRestToken: string;
    isDistributedConfigured: boolean;
  };
  frontend: {
    viteSupabaseUrl: string;
    viteSupabaseAnonKey: string;
    isConfigured: boolean;
  };
  missingEnvVars: string[];
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  return raw.trim().toLowerCase() === 'true';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawMode = env.APP_MODE?.trim().toLowerCase();
  const appMode: AppMode =
    rawMode === 'production'
      ? 'production'
      : rawMode === 'preview'
        ? 'preview'
        : env.NODE_ENV === 'production'
          ? 'production'
          : 'preview';

  const isProduction = appMode === 'production';

  const requiredProductionVars = [
    'APP_URL',
    'API_URL',
    'SESSION_SIGNING_SECRET',
    'CSRF_SECRET',
    'CRON_SECRET',
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY',
    'B2_ENDPOINT',
    'B2_REGION',
    'B2_BUCKET_NAME',
    'B2_ACCESS_KEY_ID',
    'B2_SECRET_ACCESS_KEY',
  ];

  const missingEnvVars = requiredProductionVars.filter((name) => !env[name] || env[name]!.trim() === '');

  if (isProduction && missingEnvVars.length > 0) {
    throw new Error(
      `[PugyoLink] APP_MODE=production startup aborted. Missing required environment variables: ${missingEnvVars.join(', ')}`
    );
  }

  const supabaseUrl = env.SUPABASE_URL?.trim() || '';
  const supabaseAnonKey = env.SUPABASE_ANON_KEY?.trim() || '';
  const supabaseServiceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';

  const viteSupabaseUrl = env.VITE_SUPABASE_URL?.trim() || '';
  const viteSupabaseAnonKey = env.VITE_SUPABASE_ANON_KEY?.trim() || '';

  const b2Endpoint = env.B2_ENDPOINT?.trim() || '';
  const b2Region = env.B2_REGION?.trim() || '';
  const b2BucketName = env.B2_BUCKET_NAME?.trim() || '';
  const b2AccessKeyId = env.B2_ACCESS_KEY_ID?.trim() || '';
  const b2SecretAccessKey = env.B2_SECRET_ACCESS_KEY?.trim() || '';

  const redisRestUrl = env.UPSTASH_REDIS_REST_URL?.trim() || '';
  const redisRestToken = env.UPSTASH_REDIS_REST_TOKEN?.trim() || '';

  const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey && supabaseServiceRoleKey);
  const frontendSupabaseConfigured = Boolean(viteSupabaseUrl && viteSupabaseAnonKey);
  const b2Configured = Boolean(b2Endpoint && b2Region && b2BucketName && b2AccessKeyId && b2SecretAccessKey);

  // Ephemeral fallback secrets are ONLY generated in preview mode; production fails closed above.
  const sessionSigningSecret =
    env.SESSION_SIGNING_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
  const csrfSecret = env.CSRF_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
  const cronSecret = env.CRON_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

  return {
    appMode,
    port: parsePositiveInt(env.PORT, 3000),
    appUrl: env.APP_URL?.trim() || 'http://localhost:3000',
    apiUrl: env.API_URL?.trim() || env.APP_URL?.trim() || 'http://localhost:3000',
    sessionSigningSecret,
    csrfSecret,
    cronSecret,
    guestCookieCrossSite: parseBoolean(env.GUEST_COOKIE_CROSS_SITE, false),
    isProduction,
    enableInProcessCleanup: parseBoolean(env.ENABLE_IN_PROCESS_CLEANUP, false),
    cleanupIntervalMs: parsePositiveInt(env.CLEANUP_INTERVAL_MS, 5 * 60 * 1000),
    cleanupBatchSize: parsePositiveInt(env.CLEANUP_BATCH_SIZE, 50),
    quotas: {
      maxFileSizeBytes: parsePositiveInt(env.MAX_FILE_SIZE_BYTES, 2 * 1024 * 1024 * 1024),
      maxFilesPerShare: parsePositiveInt(env.MAX_FILES_PER_SHARE, 25),
      maxActiveStorageBytesGuest: parsePositiveInt(env.MAX_ACTIVE_STORAGE_BYTES_GUEST, 2 * 1024 * 1024 * 1024),
      maxActiveStorageBytesUser: parsePositiveInt(env.MAX_ACTIVE_STORAGE_BYTES_USER, 10 * 1024 * 1024 * 1024),
      maxConcurrentUploads: parsePositiveInt(env.MAX_CONCURRENT_UPLOADS, 5),
    },
    supabase: {
      url: supabaseUrl,
      anonKey: supabaseAnonKey,
      serviceRoleKey: supabaseServiceRoleKey,
      isConfigured: supabaseConfigured,
    },
    b2: {
      endpoint: b2Endpoint,
      region: b2Region,
      bucketName: b2BucketName,
      accessKeyId: b2AccessKeyId,
      secretAccessKey: b2SecretAccessKey,
      signContentLength: parseBoolean(env.B2_SIGN_CONTENT_LENGTH, true),
      isConfigured: b2Configured,
    },
    rateLimit: {
      redisRestUrl,
      redisRestToken,
      isDistributedConfigured: Boolean(redisRestUrl && redisRestToken),
    },
    frontend: {
      viteSupabaseUrl,
      viteSupabaseAnonKey,
      isConfigured: frontendSupabaseConfigured,
    },
    missingEnvVars,
  };
}
