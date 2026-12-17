import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { UploadService } from '../services/upload.service.ts';
import { AppError } from '../utils/errors.ts';

const uuidSchema = z.string().uuid();

function parseFileId(rawId: string): string {
  const res = uuidSchema.safeParse(rawId);
  if (!res.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid file identifier.');
  }
  return res.data;
}

export function createUploadController(uploadService: UploadService) {
  return {
    initiate: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await uploadService.initiateUpload(req.auth!, req.body);
        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    },

    signParts: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const result = await uploadService.signUploadParts(req.auth!, fileId, req.body.partNumbers);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },

    complete: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const file = await uploadService.completeUpload(req.auth!, fileId);
        res.json({
          file: {
            id: file.id,
            originalFilename: file.originalFilename,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType,
            uploadStatus: file.uploadStatus,
            expiresAt: file.expiresAt,
            createdAt: file.createdAt,
          },
        });
      } catch (err) {
        next(err);
      }
    },

    cancel: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const result = await uploadService.cancelUpload(req.auth!, fileId);
        res.json(result);
      } catch (err) {
        next(err);
      }
    },

    status: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const fileId = parseFileId(req.params.id);
        const status = await uploadService.getUploadStatus(req.auth!, fileId);
        res.json(status);
      } catch (err) {
        next(err);
      }
    },
  };
}
