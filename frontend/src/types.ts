export type ExpirationOption = '24h' | '48h' | '7d';

export type ShareStatus = 'Active' | 'Protected' | 'Expiring' | 'Expired' | 'Revoked';

export interface ShareFileItem {
  id: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  extension: string;
  expiresAt?: string;
}

export interface OwnerFileRecord {
  id: string;
  originalFilename: string;
  sizeBytes: number;
  mimeType: string;
  uploadStatus: 'pending' | 'uploading' | 'available' | 'failed' | 'deletion_pending' | 'deleted';
  createdAt: string;
  expiresAt: string;
}

export interface ShareRecord {
  id: string;
  tokenPrefix: string;
  shareToken?: string;
  files: ShareFileItem[];
  totalSizeBytes: number;
  createdAt: string;
  expiresAt: string;
  expirationWindow: ExpirationOption;
  downloads: number;
  downloadLimit: number | null;
  hasPassword: boolean;
  revoked: boolean;
  status: ShareStatus;
}

export interface PublicShareView {
  id: string;
  tokenPrefix: string;
  status: ShareStatus;
  revoked: boolean;
  hasPassword: boolean;
  expiresAt: string;
  expirationWindow: ExpirationOption;
  downloads: number;
  downloadLimit: number | null;
  totalSizeBytes: number;
  files: ShareFileItem[];
}

export interface WorkspaceSettings {
  displayName: string;
  email: string;
  defaultExpiration: ExpirationOption;
  defaultDownloadLimit: number | null;
  requirePasswordByDefault: boolean;
}

export interface AuthSessionSummary {
  appMode: 'preview' | 'production';
  googleOAuthEnabled: boolean;
  authenticated: boolean;
  identityType: 'user' | 'guest' | null;
  profile: {
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
    defaultExpiration: ExpirationOption;
    defaultDownloadLimit: number | null;
  } | null;
  guestId: string | null;
  quotas: {
    maxFileSizeBytes: number;
    maxFilesPerShare: number;
    maxActiveStorageBytes: number;
    maxConcurrentUploads: number;
  };
}

export type AppRoute =
  | { page: 'landing' }
  | { page: 'upload' }
  | { page: 'dashboard'; tab: 'overview' | 'my-files' | 'shared-files' | 'settings' }
  | { page: 'download'; token: string };
