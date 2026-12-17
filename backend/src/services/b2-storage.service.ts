import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  UploadPartCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { HeadObjectResult, StorageAdapter, StoragePartInfo } from '../types/index.ts';
import { buildAttachmentContentDisposition } from '../utils/filename.ts';

function isNotFoundS3Error(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  const code = anyErr.name || anyErr.Code || '';
  return (
    code === 'NotFound' ||
    code === 'NoSuchKey' ||
    code === 'NoSuchUpload' ||
    anyErr.$metadata?.httpStatusCode === 404
  );
}

export class B2StorageService implements StorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly signContentLength: boolean;

  constructor(client: S3Client, bucket: string, options: { signContentLength?: boolean } = {}) {
    this.client = client;
    this.bucket = bucket;
    this.signContentLength = options.signContentLength ?? true;
  }

  async createMultipartUpload(storageKey: string, mimeType: string): Promise<string> {
    const res = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: storageKey,
        ContentType: mimeType,
      })
    );
    if (!res.UploadId) {
      throw new Error('Backblaze B2 did not return a multipart UploadId.');
    }
    return res.UploadId;
  }

  async signPutObjectUrl(
    storageKey: string,
    mimeType: string,
    sizeBytes: number,
    expiresInSec = 900
  ): Promise<string> {
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: storageKey,
      ContentType: mimeType,
      ...(this.signContentLength && sizeBytes > 0 ? { ContentLength: sizeBytes } : {}),
    });
    return getSignedUrl(this.client, cmd, { expiresIn: expiresInSec });
  }

  async signUploadPartUrl(
    storageKey: string,
    uploadId: string,
    partNumber: number,
    expectedPartSizeBytes?: number,
    expiresInSec = 900
  ): Promise<string> {
    const cmd = new UploadPartCommand({
      Bucket: this.bucket,
      Key: storageKey,
      UploadId: uploadId,
      PartNumber: partNumber,
      ...(this.signContentLength && expectedPartSizeBytes && expectedPartSizeBytes > 0
        ? { ContentLength: expectedPartSizeBytes }
        : {}),
    });
    return getSignedUrl(this.client, cmd, { expiresIn: expiresInSec });
  }

  async listParts(storageKey: string, uploadId: string): Promise<StoragePartInfo[]> {
    const parts: StoragePartInfo[] = [];
    let partNumberMarker: string | undefined;

    do {
      const res = await this.client.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: storageKey,
          UploadId: uploadId,
          PartNumberMarker: partNumberMarker,
        })
      );

      for (const part of res.Parts || []) {
        if (part.PartNumber && part.ETag) {
          parts.push({
            partNumber: part.PartNumber,
            etag: part.ETag,
            sizeBytes: Number(part.Size || 0),
          });
        }
      }

      partNumberMarker = res.IsTruncated ? res.NextPartNumberMarker : undefined;
    } while (partNumberMarker);

    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(
    storageKey: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>
  ): Promise<void> {
    const sorted = [...parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => ({
        PartNumber: p.partNumber,
        ETag: p.etag,
      }));

    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: storageKey,
        UploadId: uploadId,
        MultipartUpload: { Parts: sorted },
      })
    );
  }

  async abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: storageKey,
          UploadId: uploadId,
        })
      );
    } catch (err) {
      if (isNotFoundS3Error(err)) {
        return; // Retry-safe: already aborted or expired
      }
      throw err;
    }
  }

  async headObject(storageKey: string): Promise<HeadObjectResult> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        })
      );
      return {
        exists: true,
        sizeBytes: Number(res.ContentLength || 0),
        contentType: res.ContentType || 'application/octet-stream',
        etag: res.ETag || null,
      };
    } catch (err) {
      if (isNotFoundS3Error(err)) {
        return { exists: false, sizeBytes: 0, contentType: 'application/octet-stream', etag: null };
      }
      throw err;
    }
  }

  async signGetObjectUrl(
    storageKey: string,
    filename: string,
    safeContentType: string,
    expiresInSec = 60
  ): Promise<string> {
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: storageKey,
      ResponseContentDisposition: buildAttachmentContentDisposition(filename),
      ResponseContentType: safeContentType,
    });
    return getSignedUrl(this.client, cmd, { expiresIn: expiresInSec });
  }

  async deleteObject(storageKey: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: storageKey,
        })
      );
    } catch (err) {
      if (isNotFoundS3Error(err)) {
        return; // Retry-safe: object already removed
      }
      throw err;
    }
  }
}
