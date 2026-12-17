import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { FileService } from '../services/file.service.ts';
import type { FileRecord } from '../types/index.ts';
import { AppError } from '../utils/errors.ts';

const uuidSchema = z.string().uuid();

function parseFileId(rawId: string): string {
  const res = uuidSchema.safeParse(rawId);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid file identifier.');
  }
  return res.data;
}

function toSafeOwnerFile(file: FileRecord) {
  return {
    id: file.id,
    originalFilename: file.originalFilename,
    sizeBytes: file.sizeBytes,
    mimeType: file.mimeType,
    uploadStatus: file.uploadStatus,
    createdAt: file.createdAt,
    expiresAt: file.expiresAt,
  };
}

export function createFileController(fileService: FileService) {
  return {
    list: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const files = await fileService.listOwnerFiles(req.auth!);
        res.json({ files: files.map(toSafeOwnerFile) });
      } catch (err) {
        next(err);
      }
    },

    get: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const file = await fileService.getFile(req.auth!, fileId);
        res.json({ file: toSafeOwnerFile(file) });
      } catch (err) {
        next(err);
      }
    },

    update: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const file = await fileService.updateFile(req.auth!, fileId, req.body);
        res.json({ file: toSafeOwnerFile(file) });
      } catch (err) {
        next(err);
      }
    },

    remove: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const result = await fileService.deleteFile(req.auth!, fileId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  };
}
