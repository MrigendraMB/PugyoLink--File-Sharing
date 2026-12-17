import { z } from 'zod';

export const updateFileSchema = z.object({
  originalFilename: z.string().trim().min(1).max(255).optional(),
  expirationWindow: z.enum(['24h', '48h', '7d']).optional(),
});
