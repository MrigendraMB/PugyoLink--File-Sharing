import type {
  AuthSessionSummary,
  ExpirationOption,
  OwnerFileRecord,
  PublicShareView,
  ShareRecord,
  WorkspaceSettings,
} from '../types.ts';
import { getSupabaseAccessToken, supabase } from './supabaseClient.ts';

const PREVIEW_JWT_KEY = 'pugyolink_preview_jwt';
const SHARE_TOKENS_CACHE_KEY = 'pugyolink_share_tokens_v1';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function getPreviewJwt(): string | null {
  try {
    return sessionStorage.getItem(PREVIEW_JWT_KEY);
  } catch {
    return null;
  }
}

export function setPreviewJwt(token: string | null) {
  try {
    if (token) {
      sessionStorage.setItem(PREVIEW_JWT_KEY, token);
    } else {
      sessionStorage.removeItem(PREVIEW_JWT_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getCachedShareToken(shareId: string): string | null {
  try {
    const raw = sessionStorage.getItem(SHARE_TOKENS_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    return map[shareId] || null;
  } catch {
    return null;
  }
}

export function cacheShareToken(shareId: string, token: string) {
  try {
    const raw = sessionStorage.getItem(SHARE_TOKENS_CACHE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    map[shareId] = token;
    sessionStorage.setItem(SHARE_TOKENS_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

async function resolveAuthToken(): Promise<string | null> {
  const cached = getSupabaseAccessToken();
  if (cached) {
    return cached;
  }
  if (supabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      return data.session.access_token;
    }
  }
  return getPreviewJwt();
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});

  if (!headers.has('Content-Type') && init.body && typeof init.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    headers.set('X-Pugyo-CSRF', '1');
  }

  const token = await resolveAuthToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = {};
    }
  }

  if (!res.ok) {
    const errObj = json.error as { code?: string; message?: string } | undefined;
    throw new ApiError(
      res.status,
      errObj?.code || 'HTTP_ERROR',
      errObj?.message || `Request failed with status ${res.status}`
    );
  }

  return json as T;
}

export async function fetchSessionMe(): Promise<AuthSessionSummary> {
  return apiFetch<AuthSessionSummary>('/api/auth/me');
}

export async function ensureGuestSession(): Promise<{ guestId: string }> {
  return apiFetch<{ guestId: string }>('/api/auth/guest', { method: 'POST' });
}

export async function revokeGuestSession(): Promise<void> {
  await apiFetch('/api/auth/guest', { method: 'DELETE' });
}

export async function previewSignIn(email: string, displayName?: string) {
  const res = await apiFetch<{ token: string }>('/api/auth/preview-signin', {
    method: 'POST',
    body: JSON.stringify({ email, displayName }),
  });
  setPreviewJwt(res.token);
  return res;
}

export async function claimGuestOwnership(): Promise<{ transferredFiles: number; transferredShares: number }> {
  return apiFetch('/api/auth/claim-guest', { method: 'POST' });
}

export async function updateUserProfile(
  patch: Partial<Pick<WorkspaceSettings, 'displayName' | 'email' | 'defaultExpiration' | 'defaultDownloadLimit'>>
) {
  return apiFetch<{ profile: WorkspaceSettings }>('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteUserAccount() {
  return apiFetch<{ deleted: true }>('/api/auth/account', { method: 'DELETE' });
}

export async function listOwnerFiles(): Promise<OwnerFileRecord[]> {
  const data = await apiFetch<{ files: OwnerFileRecord[] }>('/api/files');
  return data.files;
}

export async function deleteOwnerFile(fileId: string): Promise<void> {
  await apiFetch(`/api/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
}

export async function listOwnerShares(): Promise<ShareRecord[]> {
  const data = await apiFetch<{ shares: ShareRecord[] }>('/api/shares');
  return data.shares.map((s) => ({
    ...s,
    shareToken: s.shareToken || getCachedShareToken(s.id) || undefined,
  }));
}

export async function createShareBundle(params: {
  fileIds: string[];
  expirationWindow: ExpirationOption;
  password?: string;
  maxDownloads?: number | null;
}): Promise<{ share: ShareRecord; shareToken: string; shareUrl: string }> {
  const data = await apiFetch<{ share: ShareRecord; shareToken: string; shareUrl: string }>('/api/shares', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  cacheShareToken(data.share.id, data.shareToken);
  return {
    ...data,
    share: { ...data.share, shareToken: data.shareToken },
  };
}

export async function updateShare(
  shareId: string,
  patch: {
    expirationWindow?: ExpirationOption;
    password?: string | null;
    maxDownloads?: number | null;
    regenerateToken?: boolean;
  }
): Promise<{ share: ShareRecord; shareToken?: string; shareUrl?: string }> {
  const data = await apiFetch<{ share: ShareRecord; shareToken?: string; shareUrl?: string }>(
    `/api/shares/${encodeURIComponent(shareId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }
  );
  if (data.shareToken) {
    cacheShareToken(data.share.id, data.shareToken);
  }
  return {
    ...data,
    share: {
      ...data.share,
      shareToken: data.shareToken || getCachedShareToken(data.share.id) || undefined,
    },
  };
}

export async function revokeOrRestoreShare(shareId: string, restore = false): Promise<ShareRecord> {
  const data = await apiFetch<{ share: ShareRecord }>(`/api/shares/${encodeURIComponent(shareId)}/revoke`, {
    method: 'POST',
    body: JSON.stringify({ restore }),
  });
  return {
    ...data.share,
    shareToken: getCachedShareToken(data.share.id) || undefined,
  };
}

export async function getPublicShare(token: string): Promise<PublicShareView> {
  const data = await apiFetch<{ share: PublicShareView }>(`/api/shares/${encodeURIComponent(token)}`);
  return data.share;
}

export async function verifySharePassword(token: string, password: string): Promise<{ unlockToken: string }> {
  return apiFetch<{ unlockToken: string }>(`/api/shares/${encodeURIComponent(token)}/verify-password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function authorizeDownload(params: {
  token: string;
  fileId: string;
  idempotencyKey: string;
  unlockToken?: string | null;
}): Promise<{
  downloadUrl: string;
  expiresAt: string;
  downloadCount: number;
  maxDownloads: number | null;
  reused: boolean;
}> {
  const headers: Record<string, string> = {
    'Idempotency-Key': params.idempotencyKey,
  };
  if (params.unlockToken) {
    headers['X-Share-Unlock-Token'] = params.unlockToken;
  }
  return apiFetch(`/api/downloads/${encodeURIComponent(params.token)}/authorize`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ fileId: params.fileId }),
  });
}

function xhrPutBlob(
  url: string,
  body: Blob,
  contentType: string | null,
  onProgress: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.open('PUT', url);
    if (contentType) {
      xhr.setRequestHeader('Content-Type', contentType);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(ev.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
      } else {
        reject(new Error(`Storage upload failed with HTTP ${xhr.status}`));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Network error during direct storage upload.'));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new DOMException('Upload aborted', 'AbortError'));
    };

    xhr.send(body);
  });
}

export async function uploadFileDirect(params: {
  file: File;
  expirationWindow: ExpirationOption;
  onProgress: (uploadedBytes: number) => void;
  signal?: AbortSignal;
}): Promise<OwnerFileRecord> {
  const init = await apiFetch<
    | {
        fileId: string;
        strategy: 'single';
        putUrl: string;
        contentType: string;
      }
    | {
        fileId: string;
        strategy: 'multipart';
        partSizeBytes: number;
        totalParts: number;
        presignedUrls: Array<{ partNumber: number; url: string }>;
      }
  >('/api/uploads', {
    method: 'POST',
    body: JSON.stringify({
      filename: params.file.name,
      sizeBytes: params.file.size,
      mimeType: params.file.type || 'application/octet-stream',
      expirationWindow: params.expirationWindow,
    }),
  });

  try {
    if (init.strategy === 'single') {
      await xhrPutBlob(
        init.putUrl,
        params.file,
        init.contentType,
        (loaded) => params.onProgress(Math.min(params.file.size, loaded)),
        params.signal
      );
    } else {
      const urlMap = new Map<number, string>(init.presignedUrls.map((p) => [p.partNumber, p.url]));
      let completedBytes = 0;

      for (let partNumber = 1; partNumber <= init.totalParts; partNumber += 1) {
        if (params.signal?.aborted) {
          throw new DOMException('Upload aborted', 'AbortError');
        }

        if (!urlMap.has(partNumber)) {
          const batchEnd = Math.min(init.totalParts, partNumber + 9);
          const needed = Array.from({ length: batchEnd - partNumber + 1 }, (_, i) => partNumber + i);
          const signed = await apiFetch<{ presignedUrls: Array<{ partNumber: number; url: string }> }>(
            `/api/uploads/${encodeURIComponent(init.fileId)}/parts`,
            {
              method: 'POST',
              body: JSON.stringify({ partNumbers: needed }),
            }
          );
          for (const item of signed.presignedUrls) {
            urlMap.set(item.partNumber, item.url);
          }
        }

        const start = (partNumber - 1) * init.partSizeBytes;
        const end = Math.min(params.file.size, start + init.partSizeBytes);
        const chunk = params.file.slice(start, end);
        const partUrl = urlMap.get(partNumber)!;

        await xhrPutBlob(
          partUrl,
          chunk,
          null,
          (loaded) => params.onProgress(Math.min(params.file.size, completedBytes + loaded)),
          params.signal
        );
        completedBytes += chunk.size;
        params.onProgress(completedBytes);
      }
    }

    const done = await apiFetch<{ file: OwnerFileRecord }>(
      `/api/uploads/${encodeURIComponent(init.fileId)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
    return done.file;
  } catch (err) {
    // Retry-safe backend cancellation so reserved quota & multipart state are released
    try {
      await apiFetch(`/api/uploads/${encodeURIComponent(init.fileId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } catch {
      // Ignore secondary cleanup error
    }
    throw err;
  }
}
