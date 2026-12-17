import { S3Client } from '@aws-sdk/client-s3';
import type { AppConfig } from './env.ts';

export function createB2S3Client(config: AppConfig): S3Client | null {
  if (!config.b2.isConfigured) {
    return null;
  }

  return new S3Client({
    region: config.b2.region,
    endpoint: config.b2.endpoint,
    forcePathStyle: true,
    // CRITICAL for Backblaze B2 compatibility with AWS SDK v3 >= 3.729.0:
    // prevents default CRC32 checksum headers from breaking browser presigned PUT/UploadPart.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: config.b2.accessKeyId,
      secretAccessKey: config.b2.secretAccessKey,
    },
  });
}
