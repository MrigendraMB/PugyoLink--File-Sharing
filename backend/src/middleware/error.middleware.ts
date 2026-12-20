import type { NextFunction, Request, Response } from 'express';
import { isAppError } from '../utils/errors.ts';
import { logger } from '../utils/logger.ts';

export function errorMiddleware(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  if (isAppError(err)) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
    return;
  }

  const message = err instanceof Error ? err.message : 'Unexpected server error';
  const errorName = err instanceof Error ? err.name : 'UnknownError';
  logger.error('Unhandled API error', {
    method: req.method,
    path: req.path,
    errorName,
    message,
  });

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred.',
    },
  });
}
