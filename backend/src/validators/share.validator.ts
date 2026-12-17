import { z } from 'zod';

export const createShareSchema = z.object({
  fileIds: z.array(z.string().uuid()).min(1).max(25),
  expirationWindow: z.enum(['24h', '48h', '7d']).default('24h'),
  password: z.string().min(1).max(128).optional(),
  maxDownloads: z.number().int().positive().max(1_000_000).nullable().optional(),
});

export const updateShareSchema = z.object({
  expirationWindow: z.enum(['24h', '48h', '7d']).optional(),
  password: z.string().min(1).max(128).nullable().optional(),
  maxDownloads: z.number().int().positive().max(1_000_000).nullable().optional(),
  regenerateToken: z.boolean().optional(),
});

export const verifySharePasswordSchema = z.object({
  password: z.string().min(1).max(128),
});

export const authorizeDownloadSchema = z.object({
  fileId: z.string().uuid(),
});
