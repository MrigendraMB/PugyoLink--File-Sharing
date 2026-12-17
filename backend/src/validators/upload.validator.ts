import { z } from 'zod';

export const createUploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
  mimeType: z.string().trim().max(150).optional().default('application/octet-stream'),
  expirationWindow: z.enum(['24h', '48h', '7d']).optional().default('24h'),
});

export const signPartsSchema = z.object({
  partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(50),
});

export const completeUploadSchema = z.object({
  // Client may send claimed parts/size for sanity logging, but server reconciles against B2 ListParts + HeadObject
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().min(1).max(10_000),
        etag: z.string().trim().min(1).max(256),
      })
    )
    .max(10_000)
    .optional(),
});
